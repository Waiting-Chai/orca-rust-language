import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { readdir, lstat, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

const limit = 4 * 1024 * 1024
const skipped = new Set(['target', 'node_modules', 'vendor'])
const normalize = text => text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
const inside = (root, file) => file.startsWith(root.endsWith(path.sep) ? root : root + path.sep)

async function snapshot(root, file) {
  if (!inside(root, file) || await realpath(file) !== file) throw new Error('Outside Rust workspace')
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid Rust file')
  return normalize(await readFile(file, 'utf8'))
}

// Orca gives the frame text, not a path. Never guess a file by name or scan another project.
async function candidates(root, text) {
  const matches = []
  const queue = [root]
  const size = Buffer.byteLength(text)
  const max = size + text.split('\n').length + 3
  let count = 0
  while (queue.length) {
    const dir = queue.pop()
    if (await realpath(dir) !== dir) continue
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (++count > 100000) throw new Error('Workspace too large to identify a unique Rust file')
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const file = path.join(dir, entry.name)
      if (entry.isDirectory() && !skipped.has(entry.name)) queue.push(file)
      if (!entry.isFile() || !entry.name.endsWith('.rs')) continue
      const info = await lstat(file)
      if (info.size < size || info.size > max || info.size > limit) continue
      if (await snapshot(root, file) === text) matches.push(path.relative(root, file))
      if (matches.length > 200) throw new Error('Too many identical Rust files')
    }
  }
  return matches.sort()
}

async function cargoDirectory(root, file) {
  let selected
  for (let dir = path.dirname(file); dir === root || inside(root, dir); dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'Cargo.toml')
    if ((await lstat(manifest).catch(() => null))?.isFile()) {
      selected ??= dir
      if (/^\s*\[workspace\]/m.test(await readFile(manifest, 'utf8'))) selected = dir
    }
    if (dir === root) break
  }
  return selected
}

export function registerEditor(orca, service, status) {
  const documents = new Map()
  const uploads = new Map()
  let pendingJump
  async function close(id) {
    const doc = documents.get(id)
    if (!doc) return
    documents.delete(id)
    clearTimeout(doc.timer)
    if ([...documents.values()].some(other => other.args.filePath === doc.args.filePath &&
        other.args.workspaceId === doc.args.workspaceId && other.args.readOnly === doc.args.readOnly)) return
    await (await service()).query({ ...doc.args, method: 'close' }).catch(() => {})
  }
  function touch(doc) {
    clearTimeout(doc.timer)
    doc.timer = setTimeout(() => { void close(doc.id) }, 120000)
    doc.timer.unref()
  }
  async function open({ text, readOnly, choice }) {
    const context = await orca.host.call('workspace.readContext')
    const { workspaces } = await orca.host.call('workspace.list')
    const workspace = workspaces.find(w => w.id === context?.workspaceId) ??
      workspaces.find(w => w.id.startsWith('identity:') && context?.workspaceId?.endsWith('::' + w.path))
    if (!workspace || !['local', null].includes(workspace.hostId)) return { state: 'offline' }
    const root = await realpath(workspace.path)
    if (root === path.parse(root).root) return { state: 'offline' }
    const matches = await candidates(root, normalize(text))
    if (choice !== undefined && !matches.includes(choice)) throw new Error('Invalid file selection')
    if (!choice && matches.length !== 1) return { state: 'unmatched', choices: matches }
    const filePath = path.join(root, choice ?? matches[0])
    const workspaceRoot = await cargoDirectory(root, filePath)
    if (!workspaceRoot) return { state: 'no-cargo' }
    const id = randomUUID()
    const args = { workspaceId: workspace.id, workspaceRoot, filePath, windowId: 'stock-editor',
      readOnly: readOnly !== false, text }
    const doc = { id, root, args, revision: 0, saved: null }
    documents.set(id, doc)
    touch(doc)
    const noLock = !await lstat(path.join(workspaceRoot, 'Cargo.lock')).catch(() => null)
    return { id, file: path.relative(root, filePath), noLock }
  }
  // The frame request limit is 64 KiB including the JSON envelope.
  orca.panels.handle('rust.editor', async (input, { signal } = {}) => {
    let { method, id, revision, text, upload } = input
    if (method === 'chunk') {
      if (typeof text !== 'string' || !text || (!upload && uploads.size >= 16)) throw new Error('Invalid upload')
      const key = upload ?? randomUUID()
      const previous = upload ? uploads.get(key)?.text : ''
      if (previous == null || previous.length + text.length > limit) throw new Error('Invalid chunk')
      clearTimeout(uploads.get(key)?.timer)
      const timer = setTimeout(() => uploads.delete(key), 30000)
      timer.unref()
      uploads.set(key, { text: previous + text, timer })
      return { upload: key }
    }
    if (upload) {
      const part = uploads.get(upload)
      clearTimeout(part?.timer)
      uploads.delete(upload)
      text = part?.text
    }
    if (['open', 'sync'].includes(method) && (typeof text !== 'string' || Buffer.byteLength(text) > limit)) {
      throw new Error('Invalid Rust text')
    }
    if (method === 'open') return open({ ...input, text })
    if (method === 'close') { await close(id); return { closed: true } }
    const doc = documents.get(id)
    if (!doc) throw new Error('Rust editor expired')
    touch(doc)
    if (method === 'sync' && Number.isSafeInteger(revision) && revision > doc.revision) {
      doc.args.text = text
      doc.revision = revision
    }
    if (doc.revision !== revision) return { stale: true }
    const args = { ...doc.args }
    if (method === 'navigation') {
      if (pendingJump?.workspaceId !== args.workspaceId || pendingJump.file !== args.filePath) return {}
      const { range, expires } = pendingJump
      pendingJump = undefined
      return Date.now() < expires ? { range } : {}
    }
    if (method === 'definition') doc.jump = Symbol()
    const jump = doc.jump
    const current = await service()
    if (method === 'sync') return { synced: true }
    if (method === 'poll') {
      // Only tell RA about saves after Orca actually wrote this exact draft.
      if (doc.saved !== args.text && !args.readOnly &&
          await snapshot(args.workspaceRoot, args.filePath) === normalize(args.text)) {
        await current.query({ ...args, method: 'save' }, signal)
        doc.saved = args.text
      }
      const result = await current.query({ ...args, method: 'diagnostics' }, signal)
      if (doc.revision !== revision) return { stale: true }
      if (doc.connected !== current) { doc.connected = current; await status('Rust · 已连接', 'success') }
      return { items: result.items.slice(0, 400).map(({ severity, code, message, range, source }) =>
        ({ severity: severity ?? 3, code: code ?? '', message: message.slice(0, 500), range, source: source ?? 'rust-analyzer' })) }
    }
    if (!['hover', 'completion', 'definition'].includes(method)) throw new Error('Unknown editor request')
    const result = await current.query({ ...args, method, position: input.position }, signal)
    if (result?.pending) return { pending: true }
    if (method === 'definition') {
      const stale = () => signal?.aborted || documents.get(id) !== doc || doc.revision !== revision || jump !== doc.jump
      if (stale()) return { stale: true }
      const location = Array.isArray(result) ? result[0] : result
      const uri = location?.targetUri ?? location?.uri
      const range = location?.targetSelectionRange ?? location?.range ?? location?.targetRange
      if (!uri?.startsWith('file:') || !range) return { missing: true }
      const file = await realpath(fileURLToPath(uri))
      if (file === args.filePath) return { range }
      if (!inside(doc.root, file) || !file.endsWith('.rs') || !(await lstat(file)).isFile()) return { external: true }
      const relative = path.relative(doc.root, file).split(path.sep).join('/')
      if (relative.includes('\\')) return { external: true }
      if (stale()) return { stale: true }
      const { workspaceId } = args
      await orca.host.call('editor.open', { workspaceId, path: relative })
      // Orca opens a tab without a cursor position. New frames claim the range
      // on bind, existing ones get a notification after the tab becomes active.
      pendingJump = { workspaceId, file, range, expires: Date.now() + 15000 }
      orca.panels.post('rust.navigate', { file: path.relative(doc.root, file) })
      return { opened: true }
    }
    if (method === 'hover') return { contents: result?.contents ?? null }
    return { items: (result.items ?? result).slice(0, 150).map(({ label, detail, insertText, insertTextFormat, textEdit }) =>
      ({ label, detail: detail?.slice(0, 250) ?? '', insertText: textEdit?.newText ?? insertText ?? label, insertTextFormat: insertTextFormat ?? 1 })) }
  })
  return () => {
    for (const doc of documents.values()) clearTimeout(doc.timer)
    for (const part of uploads.values()) clearTimeout(part.timer)
    documents.clear()
    uploads.clear()
  }
}

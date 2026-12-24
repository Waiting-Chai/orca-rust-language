import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import activate, { deactivate } from '../plugin/src/worker.mjs'

test('stock Orca discovers both Rust views from the Git install root', async () => {
  const manifest = await readFile('orca-plugin.json', 'utf8').then(JSON.parse, () => ({}))
  const editor = manifest.contributes?.customEditors?.find(e => e.extensions.includes('.rs'))
  assert.equal(editor?.priority, 'default')
  const syntax = manifest.contributes.syntaxes.find(s => s.extensions.includes('.rs'))
  assert.equal(JSON.parse(await readFile(syntax.path)).scopeName, 'source.rust')
})

test('official editor requests bind only to a unique local file and track drafts and saves', { timeout: 90000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'rust-editor-'))
  const file = path.join(root, 'demo/src/main.rs')
  const text = 'fn main() {}\n'
  const handlers = new Map()
  const workspace = { id: 'local-id', path: root, hostId: 'local' }
  activate({
    host: { call: async name => name === 'workspace.list' ? { workspaces: [workspace] }
      : name === 'workspace.readContext' ? { workspaceId: workspace.id } : {} },
    settings: { get: async () => undefined, onDidChange: () => ({ dispose() {} }) },
    commands: { register() {} }, panels: { handle: (id, fn) => handlers.set(id, fn) }, log() {}
  })
  t.after(async () => { await deactivate(); await rm(root, { recursive: true, force: true }) })
  const request = (method, args = {}) => handlers.get('rust.editor')?.({ method, ...args })
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(path.join(root, 'demo/Cargo.toml'), '[package]\nname="example"\nversion="0.1.0"\nedition="2021"\n')
  await writeFile(path.join(root, 'demo/Cargo.lock'), 'version = 4\n\n[[package]]\nname="example"\nversion="0.1.0"\n')
  await writeFile(file, text)
  const copy = path.join(root, 'demo/src/copy.rs')
  await writeFile(copy, text)
  await symlink(file, path.join(root, 'bad.rs'))
  const open = () => request('open', { text, readOnly: false })
  assert.deepEqual((await open())?.choices, ['demo/src/copy.rs', 'demo/src/main.rs'])
  await assert.rejects(request('open', { text, choice: '../main.rs', readOnly: false }))
  await rm(copy)
  workspace.hostId = 'ssh:remote'
  assert.equal((await open()).state, 'offline')
  workspace.hostId = 'local'
  let { id } = await open()
  assert.ok(id)
  const poll = async (revision, match) => {
    const deadline = Date.now() + 20000
    do {
      const result = await request('poll', { id, revision })
      if (result.items.some(match)) return
      await wait(200)
    } while (Date.now() < deadline)
    assert.fail('No matching diagnostic')
  }
  const draft = 'fn main() { let unused_value = 42; }\n'
  await request('sync', { id, revision: 1, text: draft })
  await poll(1, d => d.severity === 2 && d.source === 'rust-analyzer')
  assert.equal(await readFile(file, 'utf8'), text)
  const old = id
  await writeFile(file, draft)
  id = (await request('open', { text: draft, readOnly: false })).id
  await request('close', { id: old })
  await request('sync', { id, revision: 1, text: draft })
  await poll(1, d => d.code === 'unused_variables' && d.source === 'rustc')
  await request('sync', { id, revision: 2, text: 'fn main() { fff }\n' })
  await poll(2, d => d.severity === 1 && d.code === 'E0425')
  await request('sync', { id, revision: 3, text })
  assert.deepEqual((await request('poll', { id, revision: 3 })).items, [])
  const partial = 'fn calculate() {} fn main() { cal }'
  await request('sync', { id, revision: 4, text: partial })
  const completion = await request('completion', { id, revision: 4, position: { line: 0, character: 33 } })
  assert.ok(completion.items.some(item => item.label.startsWith('calculate')))
  assert.deepEqual(completion, JSON.parse(JSON.stringify(completion)))
  await request('close', { id })
  await assert.rejects(request('poll', { id, revision: 3 }))
})

test('large Unicode drafts fit the Orca frame budget and preserve UTF-16 positions', async () => {
  const { sendSnapshot, diagnostic } = await import('../plugin/src/editor-model.mjs').catch(() => ({}))
  assert.equal(typeof sendSnapshot, 'function')
  const chunks = []
  const text = '🐳"\n'.repeat(19000)
  const result = await sendSnapshot(async payload => {
    assert.ok(Buffer.byteLength(JSON.stringify(payload)) < 62000)
    if (payload.method === 'chunk') { chunks.push(payload.text); return { upload: 'key' } }
    return payload
  }, { method: 'sync', id: 'a', revision: 1, text })
  assert.equal(result.upload, 'key')
  assert.equal(chunks.join(''), text)
  const { Text } = await import('@codemirror/state')
  const message = diagnostic(Text.of(['fn main() {', '  "🐳";fff', '}']), {
    range: { start: { line: 1, character: 7 }, end: { line: 1, character: 10 } },
    message: 'unknown value', severity: 1, source: 'rust-analyzer', code: 'E0425'
  })
  assert.deepEqual([message.from, message.to, message.severity], [19, 22, 'error'])
  assert.match(message.source, /E0425/)
})

test('automatic line height keeps rows visible', async () => {
  const { lineHeight } = await import('../plugin/src/editor-model.mjs')
  assert.equal(lineHeight?.(0), '1.55')
  assert.equal(lineHeight?.(22), '22px')
  assert.equal(lineHeight?.(1.5), '1.5')
})

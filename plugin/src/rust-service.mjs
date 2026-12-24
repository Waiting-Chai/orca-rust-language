import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { access, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { watch } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createMessageConnection, StreamMessageReader, StreamMessageWriter, CancellationTokenSource } from 'vscode-jsonrpc/node.js'

const exec = promisify(execFile)
const methods = { codeLens: 'textDocument/codeLens', codeLensResolve: 'codeLens/resolve', onTypeFormatting: 'textDocument/onTypeFormatting',  completion: 'textDocument/completion', completionResolve: 'completionItem/resolve', signatureHelp: 'textDocument/signatureHelp', prepareRename: 'textDocument/prepareRename', rename: 'textDocument/rename', codeActions: 'textDocument/codeAction', codeActionResolve: 'codeAction/resolve', formatting: 'textDocument/formatting', rangeFormatting: 'textDocument/rangeFormatting', typeDefinition: 'textDocument/typeDefinition', declaration: 'textDocument/declaration', highlights: 'textDocument/documentHighlight', foldingRanges: 'textDocument/foldingRange', selectionRanges: 'textDocument/selectionRange', inlayHints: 'textDocument/inlayHint', semanticTokens: 'textDocument/semanticTokens/full', workspaceSymbols: 'workspace/symbol',  definition: 'textDocument/definition', references: 'textDocument/references', hover: 'textDocument/hover', implementation: 'textDocument/implementation', symbols: 'textDocument/documentSymbol', prepareCallHierarchy: 'textDocument/prepareCallHierarchy', incomingCalls: 'callHierarchy/incomingCalls', outgoingCalls: 'callHierarchy/outgoingCalls' }
const inside = (root, file) => { const rel = path.relative(root, file); return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)) }
const deadline = (promise, ms, onTimeout) => {
  let timer
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => { onTimeout?.(); reject(new Error('Rust language service timed out')) }, ms) })]).finally(() => clearTimeout(timer))
}

export class RustService {
  #sessions = new Map()
  #disposed = false
  constructor({ serverPath = '', cacheDir = path.join(os.homedir(), '.cache/orca-rust-language'), configuration = {}, log = () => {} } = {}) {
    this.configuration = configuration
    this.serverPath = serverPath
    this.cacheDir = cacheDir
    this.log = log
  }

  async query(input, signal) {
    if (this.#disposed) throw new Error('Rust service disposed')
    const { method, text, position } = input
    if (!Object.hasOwn(methods, method) && method !== 'close' && method !== 'sync' && method !== 'diagnostics' && method !== 'capabilities' && method !== 'save') throw new Error('Unsupported Rust query')
    if (typeof text !== 'string' || Buffer.byteLength(text) > 4 * 1024 * 1024) throw new Error('Invalid document text')
    const root = await realpath(input.workspaceRoot)
    const file = await realpath(input.filePath).catch(error => {
      if (method === 'close' && error.code === 'ENOENT') return path.resolve(input.filePath)
      throw error
    })
    if (this.#disposed) throw new Error('Rust service disposed')
    const sessionKey = readOnly => JSON.stringify([input.windowId, input.workspaceId, root, readOnly])
    const external = !inside(root, file)
    let key = sessionKey(input.readOnly !== false)
    // A read-only dependency may belong to an editable workspace. Only reuse a
    // running server that already returned this file as a navigation target.
    if (external && input.readOnly && !(await this.#sessions.get(key))?.allowed.has(file)) {
      key = sessionKey(false)
    }
    let pending = this.#sessions.get(key)
    if (!pending && method === 'close') return { closed: true }
    if (external && !pending) throw new Error('Document outside allowed workspace')
    if (!pending) {
      pending = this.#start(root, input.readOnly !== false)
      this.#sessions.set(key, pending)
      pending.catch(() => { if (this.#sessions.get(key) === pending) this.#sessions.delete(key) })
    }
    const session = await pending
    if (external && !session.allowed.has(file)) throw new Error('Document outside allowed analysis paths')
    if (session.exited) {
      this.#sessions.delete(key)
      throw new Error('rust-analyzer exited; retry to restart')
    }
    const operation = session.queue.then(async () => {
      clearTimeout(session.idle)
      if (signal?.aborted) throw new Error('Rust query cancelled')
      const uri = pathToFileURL(file).href
      const old = session.documents.get(uri)
      if (method === 'close') {
        if (old) await session.connection.sendNotification('textDocument/didClose', { textDocument: { uri } })
        session.documents.delete(uri)
        session.diagnostics.delete(uri)
        return { closed: true }
      }
      if (!old) {
        // The first request can already contain an unsaved editor draft.
        const info = await stat(file)
        const savedText = info.isFile() && info.size <= 4 * 1024 * 1024
          ? await readFile(file, 'utf8').catch(() => null)
          : null
        session.documents.set(uri, { text, savedText, version: 1 })
        session.diagnostics.delete(uri)
        await session.connection.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: 'rust', version: 1, text } })
      } else if (old.text !== text) {
        const version = old.version + 1
        session.documents.set(uri, { text, savedText: old.savedText, version })
        session.diagnostics.delete(uri)
        // 全文替换是 LSP 的有效增量，避免重复维护 UTF-16 编辑区间。
        await session.connection.sendNotification('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] })
      }
      if (method === 'sync') return { synced: true }
      if (method === 'save') {
        session.documents.get(uri).savedText = text
        await session.connection.sendNotification('textDocument/didSave', { textDocument: { uri } })
        return { saved: true }
      }
      if (method === 'capabilities') return session.capabilities
      if (method === 'diagnostics') return session.diagnostics.get(uri) ?? { items: [], version: session.documents.get(uri).version }
      if (!session.isIndexed) return { pending: true, message: 'Rust 正在建立索引，请稍后重试' }
      const positional = ['definition', 'typeDefinition', 'declaration', 'implementation', 'references', 'hover', 'prepareCallHierarchy', 'completion', 'signatureHelp', 'prepareRename', 'rename', 'highlights', 'onTypeFormatting']
      if (positional.includes(method) && (!Number.isInteger(position?.line) || !Number.isInteger(position?.character) || position.line < 0 || position.character < 0)) throw new Error('Invalid query position')
      let params = { textDocument: { uri }, ...(position ? { position } : {}) }
      if (method === 'incomingCalls' || method === 'outgoingCalls') {
        if (!session.callItems.has(JSON.stringify(input.item))) throw new Error('Unknown call hierarchy item')
        params = { item: input.item }
      }
      if (['completionResolve', 'codeActionResolve', 'codeLensResolve'].includes(method)) {
        const issued = session.resolvable.get(JSON.stringify(input.item))
        if (!issued || issued.uri !== uri || issued.text !== text || issued.method !== method) throw new Error('Unknown or stale Rust resolve item')
        params = input.item
      }
      if (method === 'references') params.context = { includeDeclaration: false }
      if (method === 'rename') {
        if (typeof input.newName !== 'string' || !input.newName || input.newName.length > 256) throw new Error('Invalid rename')
        params.newName = input.newName
      }
      if (['codeActions', 'inlayHints', 'rangeFormatting'].includes(method)) {
        if (!input.range?.start || !input.range?.end) throw new Error('Invalid Rust query range')
        params.range = input.range
      }
      if (method === 'codeActions') params.context = { diagnostics: input.context?.diagnostics ?? [], ...(input.context?.only ? { only: input.context.only } : {}) }
      if (method === 'completion' && input.context) params.context = input.context
      if (method === 'signatureHelp' && input.context) params.context = input.context
      if (['formatting', 'rangeFormatting'].includes(method)) params.options = input.options ?? { tabSize: 4, insertSpaces: true }
      if (method === 'onTypeFormatting') { params.ch = input.ch; params.options = input.options ?? { tabSize: 4, insertSpaces: true } }
      if (method === 'rangeFormatting' && !session.capabilities.documentRangeFormattingProvider) return []
      if (method === 'selectionRanges') params.positions = input.positions
      if (method === 'workspaceSymbols') params = { query: typeof input.search === 'string' ? input.search : '' }
      const cancellation = new CancellationTokenSource()
      const cancel = () => cancellation.cancel()
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        const answer = await deadline(session.connection.sendRequest(methods[method], params, cancellation.token), 30000, cancel)
        const edits = method === 'rename' ? [answer] : method === 'codeActionResolve' ? [answer?.edit] : method === 'codeActions' ? (answer ?? []).map(item => item.edit) : []
        for (const edit of edits.filter(Boolean)) {
          const targets = [...Object.keys(edit.changes ?? {}), ...(edit.documentChanges ?? []).map(change => {
            if (!change.textDocument || !change.edits) throw new Error('Rust file create/delete/rename operations are not supported')
            return change.textDocument.uri
          })]
          for (const target of targets) {
            if (!target.startsWith('file:') || !inside(root, await realpath(fileURLToPath(target)))) throw new Error('Rust edit outside allowed workspace')
          }
        }
        this.#remember(session, answer)
        if (['completion', 'codeActions', 'codeLens'].includes(method)) {
          for (const item of Array.isArray(answer) ? answer : answer?.items ?? []) {
            session.resolvable.set(JSON.stringify(item), { uri, text, method: method === 'completion' ? 'completionResolve' : method === 'codeLens' ? 'codeLensResolve' : 'codeActionResolve' })
          }
          while (session.resolvable.size > 8192) session.resolvable.delete(session.resolvable.keys().next().value)
        }
        return answer ?? (['hover', 'prepareRename', 'signatureHelp'].includes(method) ? null : [])
      } finally {
        signal?.removeEventListener('abort', cancel)
        cancellation.dispose()
      }
    })
    session.queue = operation.catch(() => {})
    return operation.finally(() => {
      if (session.documents.size === 0) {
        session.idle = setTimeout(() => { if (this.#sessions.get(key) === pending && session.documents.size === 0) { this.#sessions.delete(key); void this.#stop(session) } }, 60000)
        session.idle.unref()
      }
    })
  }

  #remember(session, value) {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) { value.forEach(x => this.#remember(session, x)); return }
    for (const key of ['uri', 'targetUri']) {
      if (typeof value[key] === 'string' && value[key].startsWith('file:')) session.allowed.add(fileURLToPath(value[key]))
    }
    if (value.uri && value.selectionRange && value.name) session.callItems.add(JSON.stringify(value))
    for (const key of ['from', 'to', 'command', 'arguments']) this.#remember(session, value[key])
  }

  async #start(root, readOnly) {
    const env = { ...process.env, CARGO_NET_OFFLINE: 'true' }
    env.PATH = [...new Set([path.join(os.homedir(), '.cargo/bin'), env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean))].join(path.delimiter)
    const cache = path.join(this.cacheDir, createHash('sha256').update(root).digest('hex').slice(0, 16))
    await mkdir(cache, { recursive: true })
    env.CARGO_TARGET_DIR = path.join(cache, 'target')
    const protect = (command, args) => process.platform === 'darwin'
      ? { command: '/usr/bin/sandbox-exec', args: ['-p', `(version 1)(allow default)(deny file-write* (subpath ${JSON.stringify(root)}))`, command, ...args] }
      : { command, args }
    const cargo = protect(path.join(os.homedir(), '.cargo/bin/cargo'), ['metadata', '--no-deps', '--format-version', '1', '--locked', '--offline'])
    const metadata = JSON.parse((await exec(cargo.command, cargo.args, { cwd: root, env, timeout: 30000, maxBuffer: 8 * 1024 * 1024 })).stdout)
    const cargoRoot = await realpath(metadata.workspace_root)
    if (!inside(root, cargoRoot)) throw new Error('Cargo workspace root is outside allowed workspace')
    const config = {
      cargo: { buildScripts: { enable: !readOnly && this.configuration.buildScripts !== false }, extraArgs: ['--locked', '--offline'], targetDir: env.CARGO_TARGET_DIR },
      procMacro: { enable: !readOnly && this.configuration.procMacro !== false }, checkOnSave: !readOnly && this.configuration.checkOnSave !== false, diagnostics: { enable: true, experimental: { enable: true } },
      files: { watcher: 'client' }, cachePriming: { enable: false }
    }
    const launch = protect(this.serverPath || path.join(os.homedir(), '.cargo/bin/rust-analyzer'), [])
    await access(launch.command)
    const child = spawn(launch.command, launch.args, { cwd: cargoRoot, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const connection = createMessageConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin))
    const session = { child, connection, isIndexed: false, documents: new Map(), diagnostics: new Map(), resolvable: new Map(), allowed: new Set(), callItems: new Set(), queue: Promise.resolve(), exited: false, idle: undefined }
    child.stderr.on('data', data => this.log(data.toString().slice(0, 2000)))
    child.on('error', error => { session.watchers?.forEach(watcher => watcher.close()); session.exited = true; this.log(error.message); connection.dispose() })
    child.on('exit', () => { session.watchers?.forEach(watcher => watcher.close()); session.exited = true; connection.dispose() })
    connection.onRequest('workspace/configuration', params => params.items.map(item => item.section === 'rust-analyzer' ? config : item.section?.startsWith('rust-analyzer.') ? item.section.slice(14).split('.').reduce((v, k) => v?.[k], config) ?? null : config))
    connection.onRequest('client/registerCapability', () => null)
    connection.onRequest('window/workDoneProgress/create', () => null)
    connection.onRequest('workspace/applyEdit', () => ({ applied: false, failureReason: 'Analysis is read-only' }))
    connection.onRequest('window/showMessageRequest', () => null)
    connection.onNotification('window/logMessage', params => this.log(params.message))
    connection.onNotification('experimental/serverStatus', params => { this.log(`Rust index: ${JSON.stringify(params)}`); if (params.quiescent) session.isIndexed = true })
    connection.onNotification('textDocument/publishDiagnostics', params => {
      const document = session.documents.get(params.uri)
      if (!document || (params.version != null && params.version !== document.version)) return
      // rust-analyzer can republish the last Cargo check under the new editor version.
      // Drop disk-only results before deduplication so live lints still show on drafts.
      const diagnostics = document.text === document.savedText
        ? params.diagnostics
        : params.diagnostics.filter(d => d.source !== 'rustc')
      const key = item => JSON.stringify([item.code, item.severity, item.range])
      const compiled = new Set(diagnostics.filter(d => d.source === 'rustc' && d.code).map(key))
      const items = diagnostics.filter(d => d.source !== 'rust-analyzer' || !compiled.has(key(d)))
      session.diagnostics.set(params.uri, { items, version: document.version })
    })
    connection.onNotification(() => {})
    connection.listen()
    try {
      session.watchers = []
      const sourceDirs = new Set(metadata.packages.flatMap(pkg => pkg.targets.map(target => path.dirname(target.src_path))))
      const manifestDirs = new Set([root, ...metadata.packages.map(pkg => path.dirname(pkg.manifest_path))])
      for (const directory of new Set([...sourceDirs, ...manifestDirs])) {
      const watcher = watch(directory, { recursive: sourceDirs.has(directory) }, async (_event, filename) => {
        if (!filename || filename.split(path.sep).some(part => ['target', '.git', 'node_modules'].includes(part))) return
        if (!filename.endsWith('.rs') && !['Cargo.toml', 'Cargo.lock', 'rust-project.json', 'config.toml'].includes(path.basename(filename))) return
        const file = path.join(directory, filename)
        const exists = await access(file).then(() => true, () => false)
        if (!session.exited) void connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: pathToFileURL(file).href, type: exists ? 2 : 3 }] }).catch(() => {})
      })
      watcher.on('error', error => this.log(`Rust file watcher: ${error.message}`))
      session.watchers.push(watcher)
      }
    } catch (error) { this.log(`Rust file watcher: ${error.message}`) }
    try {
      const initialized = await deadline(connection.sendRequest('initialize', {
        processId: process.pid, rootUri: pathToFileURL(cargoRoot).href,
        workspaceFolders: [{ uri: pathToFileURL(cargoRoot).href, name: path.basename(cargoRoot) }],
        capabilities: { experimental: { serverStatusNotification: true, commands: { commands: ['rust-analyzer.showReferences'] } }, general: { positionEncodings: ['utf-16'] }, workspace: { configuration: true, workspaceFolders: true, didChangeWatchedFiles: { dynamicRegistration: true, relativePatternSupport: true } }, textDocument: { definition: { linkSupport: true }, hover: { contentFormat: ['markdown', 'plaintext'] }, references: {}, callHierarchy: {},
          completion: { completionItem: { snippetSupport: true, documentationFormat: ['markdown', 'plaintext'], insertReplaceSupport: true, resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] }, labelDetailsSupport: true }, contextSupport: true },
          signatureHelp: { signatureInformation: { documentationFormat: ['markdown', 'plaintext'], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true } },
          publishDiagnostics: { relatedInformation: true, versionSupport: true, tagSupport: { valueSet: [1, 2] }, codeDescriptionSupport: true },
          rename: { prepareSupport: true }, codeAction: { dataSupport: true, resolveSupport: { properties: ['edit'] }, codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix', 'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'source', 'source.organizeImports'] } } },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true }, foldingRange: { lineFoldingOnly: true }, inlayHint: {},
          semanticTokens: { requests: { full: true }, tokenTypes: ['namespace', 'type', 'class', 'enum', 'interface', 'struct', 'typeParameter', 'parameter', 'variable', 'property', 'enumMember', 'event', 'function', 'method', 'macro', 'keyword', 'modifier', 'comment', 'string', 'number', 'regexp', 'operator', 'decorator'], tokenModifiers: ['declaration', 'definition', 'readonly', 'static', 'deprecated', 'abstract', 'async', 'modification', 'documentation', 'defaultLibrary'], formats: ['relative'], multilineTokenSupport: true } } },
        initializationOptions: config, clientInfo: { name: 'Orca Rust Language', version: '0.4.1' }
      }), 30000, () => child.kill())
      session.capabilities = initialized.capabilities
      await connection.sendNotification('initialized', {})
      this.log(`Rust analysis ready: ${cargoRoot}`)
      return session
    } catch (error) { await this.#stop(session); throw error }
  }

  async #stop(session) {
    clearTimeout(session.idle)
    session.watchers?.forEach(watcher => watcher.close())
    if (!session.exited) {
      try { await deadline(session.connection.sendRequest('shutdown'), 700); await session.connection.sendNotification('exit') } catch {}
      session.child.kill()
    }
    session.connection.dispose()
  }

  async dispose() {
    this.#disposed = true
    const pending = [...this.#sessions.values()]
    this.#sessions.clear()
    await Promise.allSettled(pending.map(async p => this.#stop(await p)))
  }
}

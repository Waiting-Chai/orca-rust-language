import { registerEditor } from './editor-worker.mjs'
import { commandId, rustProvider } from './language-provider.mjs'
import { RustService } from './rust-service.mjs'

let disposeEditor
let settingsSubscription
let ready

export default function activate(orca) {
  const status = (text, tone = 'neutral') => orca.host.call('statusBar.update', { id: 'rust', text, tone }).catch(error => orca.log(error.message))
  const create = async () => new RustService({ serverPath: await orca.settings.get('serverPath'), configuration: { checkOnSave: await orca.settings.get('checkOnSave'), buildScripts: await orca.settings.get('buildScripts'), procMacro: await orca.settings.get('procMacro') }, log: message => orca.log(message) })
  ready = create()
  const restart = async () => {
    ready = ready.then(async previous => {
      await previous.dispose()
      const value = await create()
      return value
    })
    await ready
    await status('Rust · 待查询')
    return 'Rust 语言服务将在下次查询时重新启动'
  }
  settingsSubscription = orca.settings.onDidChange(() => { void restart().catch(error => orca.log(error.message)) })
  orca.commands.register('rust.language.restart', restart)
  const query = async (input, { signal } = {}) => {
    if (!input || typeof input.workspaceId !== 'string' || !input.workspaceId || typeof input.windowId !== 'string' || !input.windowId || input.windowId.length > 120) throw new Error('Invalid Rust workspace request')
    const { workspaces } = await orca.host.call('workspace.list')
    // Orca can expose a stable identity to workers while the renderer uses repo::path.
    const exact = workspaces.find(x => x.id === input.workspaceId)
    const aliases = workspaces.filter(x => x.id.startsWith('identity:') &&
      input.workspaceId.endsWith('::' + x.path) && x.path === input.workspaceRoot &&
      (x.hostId === 'local' || x.hostId === null))
    const workspace = exact ?? (aliases.length === 1 ? aliases[0] : undefined)
    if (!workspace || workspace.path !== input.workspaceRoot || (workspace.hostId !== 'local' && workspace.hostId !== null)) throw new Error('Rust analysis currently requires a local Orca workspace')
    try {
      const current = await ready
      if (input.documents) {
        if (!Array.isArray(input.documents) || input.documents.length > 100) throw new Error('Too many Rust buffers')
        for (const document of input.documents) {
          try { await current.query({ ...input, filePath: document.filePath, text: document.text, workspaceRoot: workspace.path, method: 'sync' }, signal) }
          catch (error) { if (error.code !== 'ENOENT') throw error }
        }
      }
      const answer = await current.query({ ...input, workspaceRoot: workspace.path }, signal)
      if (answer?.pending) await status('Rust · 索引中')
      else if (!['close', 'sync'].includes(input.method)) await status('Rust · 已连接', 'success')
      return answer
    } catch (error) {
      await status('Rust · 查询失败', 'warning')
      orca.log(`Rust query failed: ${error.message}`)
      throw error
    }
  }
  orca.commands.register(commandId, rustProvider(query))
  orca.commands.register('rust.language.query', (input, context) => {
    // Older renderers did not include the mode on close.
    if (input?.method === 'close' && input.readOnly === undefined) {
      return Promise.all([true, false].map(readOnly => query({ ...input, readOnly }, context)))
        .then(() => ({ closed: true }))
    }
    return query(input, context)
  })
  disposeEditor = registerEditor(orca, () => ready, status)
  orca.panels.handle('rust.status', () => ({ available: true, hostBridge: commandId, legacyBridge: 'rust.language.query', edits: 'editor-managed', version: '0.4.0' }))
  void status('Rust · 待查询')
}

export async function deactivate() {
  disposeEditor?.()
  settingsSubscription?.dispose()
  await (await ready)?.dispose()
}

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { rustProvider } from '../plugin/src/language-provider.mjs'
import activate, { deactivate } from '../plugin/src/worker.mjs'

const protocol = { protocol: 1, languageId: 'rust' }
const request = { ...protocol, readOnly: true, filePath: 'main.rs', text: '' }

test('v1 rejects incompatible snapshots and read-only edits before dispatch', async () => {
  const handle = rustProvider(() => assert.fail('invalid request reached Rust'))
  const description = await handle({ ...protocol, method: 'describe' })
  assert.equal(description.languageId, 'rust')
  assert.equal(description.protocol, 1)
  assert.ok(description.completion.includes('.'))
  for (const invalid of [
    { languageId: 'go' }, { protocol: 2 }, { filePath: 42 }, { filePath: 'file.go' },
    { text: null }, { readOnly: undefined }, { documents: [{ filePath: 'file.py', text: '' }] },
    { method: 'rename' }, { method: 'save' }, { method: 'formatting' }
  ]) {
    await assert.rejects(handle({ ...request, method: 'sync', ...invalid }), /Expected|Read-only/)
  }
})

test('reference lenses use a language-neutral action', async () => {
  const lens = { command: { command: 'rust-analyzer.showReferences', arguments: [1, 2, []] } }
  const handle = rustProvider(input => input.method === 'codeLens' ? [lens] : lens)
  const [result] = await handle({ ...request, method: 'codeLens' })
  assert.equal(result.command.command, 'orca.language.showReferences')
  assert.deepEqual(await handle({ ...request, method: 'codeLensResolve' }), result)
  assert.deepEqual(result.command.arguments, lens.command.arguments)
})

test('live diagnostics distinguish unsaved syntax errors, lint warnings and saved checks', { timeout: 90000 }, async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'rust-syntax-')))
  const filePath = path.join(root, 'src/main.rs')
  const original = 'fn main() {}\n'
  const commands = new Map()
  const workspaces = [
    { id: 'identity:example', path: root, hostId: 'local' },
    { id: 'remote', path: root, hostId: 'ssh' }
  ]
  try {
    await mkdir(path.join(root, 'src'))
    await writeFile(path.join(root, 'Cargo.toml'), '[package]\nname = "example"\nversion = "0.1.0"\nedition = "2021"\n')
    await writeFile(path.join(root, 'Cargo.lock'), 'version = 4\n\n[[package]]\nname = "example"\nversion = "0.1.0"\n')
    await writeFile(filePath, original)
    activate({
      commands: { register: (id, handler) => commands.set(id, handler) },
      settings: { get: async () => undefined, onDidChange: () => ({ dispose() {} }) },
      host: { call: async name => name === 'workspace.list' ? { workspaces } : {} },
      panels: { handle() {} }, log() {}
    })
    const args = { ...protocol, workspaceId: 'repo::' + root, workspaceRoot: root,
      windowId: 'example', filePath, readOnly: false, text: original }
    const query = (method, fields = {}) => commands.get('orca.language.v1.rust')({ ...args, method, ...fields })
    await assert.rejects(query('sync', { workspaceId: 'remote' }), /local Orca/)
    await assert.rejects(query('sync', { workspaceId: 'unknown' }), /local Orca/)
    await assert.rejects(query('sync', { workspaceId: 'identity:example', workspaceRoot: root + '/src' }), /local Orca/)
    const until = async (text, predicate) => {
      const timeout = Date.now() + 25000
      let items
      do {
        items = (await query('diagnostics', { text })).items
        if (items.some(predicate)) return items
        await wait(150)
      } while (Date.now() < timeout)
      assert.fail(JSON.stringify(items))
    }
    const invalid = '\n'.repeat(32) + 'pub dd() -> Result<(), _> {\n}\n'
    await until(invalid, d => d.severity === 1 && d.code === 'syntax-error' && d.range.start.line === 32)
    const warning = 'fn main() { let UnusedThing = 7; }\n'
    const unused = d => d.severity === 2 && d.code === 'unused_variables'
    const live = await until(warning, d => unused(d) && d.source === 'rust-analyzer')
    assert.ok(!live.some(d => d.code === 'syntax-error'))
    assert.equal(await readFile(filePath, 'utf8'), original)
    await writeFile(filePath, warning)
    await query('save', { text: warning })
    const saved = await until(warning, d => unused(d) && d.source === 'rustc')
    assert.equal(saved.filter(unused).length, 1)
    const bad = 'fn main() { let _: i32 = "bad"; }\n'
    await writeFile(filePath, bad)
    await query('save', { text: bad })
    await until(bad, d => d.source === 'rustc' && d.code === 'E0308')
    // Wait for a fresh analysis so we catch compiler results republished after didChange.
    const draft = original + '\n'.repeat(31) + 'mut mut\n'
    const updated = await until(draft, d => d.code === 'syntax-error' && d.range.start.line === 32)
    assert.ok(!updated.some(d => d.code === 'E0308'), JSON.stringify(updated))
    assert.equal(await readFile(filePath, 'utf8'), bad)
    assert.deepEqual((await query('diagnostics')).items, [])
    assert.deepEqual(await commands.get('rust.language.query')({ ...args, readOnly: undefined, method: 'close' }), { closed: true })
  } finally {
    await deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

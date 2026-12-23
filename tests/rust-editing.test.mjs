import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RustService } from '../plugin/src/rust-service.mjs'

test('RA editing: completion resolve, live diagnostics and standard editor features without disk edits', { timeout: 90000 }, async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-rust-editing-')))
  const source = 'mod engine;\nfn main() { let value = engine::calculate(2); let _ = value; }\n'
  await mkdir(path.join(root, 'src'))
  await writeFile(path.join(root, 'Cargo.toml'), '[package]\nname = "editing_fixture"\nversion = "0.1.0"\nedition = "2021"\n')
  await writeFile(path.join(root, 'Cargo.lock'), 'version = 4\n\n[[package]]\nname = "editing_fixture"\nversion = "0.1.0"\n')
  await writeFile(path.join(root, 'src/main.rs'), source)
  await writeFile(path.join(root, 'src/engine.rs'), '/// Doubles a number.\npub fn calculate(value: i32) -> i32 { value * 2 }\n')
  const service = new RustService({ cacheDir: root + '-cache' })
  const args = { workspaceRoot: root, windowId: 'editing', filePath: path.join(root, 'src/main.rs'), text: source }
  const query = async (method, extra = {}) => {
    const until = Date.now() + 45000
    for (;;) {
      const result = await service.query({ ...args, method, ...extra })
      if (!result?.pending) return result
      assert.ok(Date.now() < until, method + ' timed out')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  try {
    const partial = 'mod engine;\nfn main() { engine::cal }\n'
    const completion = await query('completion', { text: partial, position: { line: 1, character: 22 } })
    const item = (completion.items ?? completion).find(x => x.label.startsWith('calculate'))
    assert.ok(item, JSON.stringify(completion))
    const resolved = await query('completionResolve', { text: partial, item })
    assert.match(JSON.stringify(resolved), /calculate|Doubles/)
    const importText = 'mod engine;\nfn main() { cal }\n'
    const imports = await query('completion', { text: importText, position: { line: 1, character: 15 } })
    const candidate = (imports.items ?? imports).find(x => x.label.startsWith('calculate'))
    assert.ok(candidate, JSON.stringify(imports))
    const imported = await query('completionResolve', { text: importText, item: candidate })
    assert.match(JSON.stringify(imported.additionalTextEdits), /use.*engine::calculate/)
    const broken = 'mod engine;\nfn main() { missing_function(); }\n'
    let diagnostics
    const until = Date.now() + 15000
    do {
      diagnostics = await query('diagnostics', { text: broken })
      if (!diagnostics.items.some(x => /missing_function|unresolved|not found|no such value/i.test(x.message))) await new Promise(resolve => setTimeout(resolve, 100))
    } while (!diagnostics.items.some(x => /missing_function|unresolved|not found|no such value/i.test(x.message)) && Date.now() < until)
    assert.ok(diagnostics.items.some(x => /missing_function|unresolved|not found|no such value/i.test(x.message)), JSON.stringify(diagnostics))
    assert.equal(diagnostics.items.find(x => /missing_function|no such value/.test(x.message)).range.start.line, 1)
    const fixed = await query('diagnostics')
    assert.ok(!fixed.items.some(x => /missing_function|no such value/.test(x.message)), 'stale diagnostics must clear immediately after edit')
    const signature = await query('signatureHelp', { position: { line: 1, character: 42 } })
    assert.match(JSON.stringify(signature), /calculate/)
    const rename = await query('rename', { position: { line: 1, character: 18 }, newName: 'result' })
    assert.match(JSON.stringify(rename), /result/)
    assert.ok((rename.documentChanges?.flatMap(x => x.edits) ?? Object.values(rename.changes ?? {}).flat()).length >= 2)
    const symbols = await query('symbols')
    assert.ok(symbols.some(x => x.name === 'main'))
    const hints = await query('inlayHints', { range: { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } } })
    assert.ok(hints.some(x => JSON.stringify(x.label).includes('i32')))
    const tokens = await query('semanticTokens')
    assert.ok(tokens.data.length > 0)
    const caps = await query('capabilities')
    assert.ok(caps.completionProvider && caps.semanticTokensProvider)
    const formatting = await query('formatting', { text: 'mod engine;\nfn main(){let value=engine::calculate(2);}\n', options: { tabSize: 4, insertSpaces: true } })
    assert.ok(formatting.length > 0, JSON.stringify(formatting))
    const actions = await query('codeActions', { text: broken, range: { start: { line: 1, character: 12 }, end: { line: 1, character: 28 } }, context: { diagnostics: diagnostics.items } })
    assert.ok(actions.some(x => /generate|function/i.test(x.title)), JSON.stringify(actions))
    const action = actions.find(x => /generate|function/i.test(x.title))
    const edit = action.edit ? action : await query('codeActionResolve', { text: broken, item: action })
    assert.ok(edit.edit, JSON.stringify(edit))
    await assert.rejects(query('completionResolve', { item: { label: 'forged', data: { arbitrary: true } } }), /Unknown|unrecognized/i)
    const lenses = await query('codeLens')
    assert.ok(Array.isArray(lenses))
    if (lenses.length) { const lens = lenses[0].command ? lenses[0] : await query('codeLensResolve', { item: lenses[0] }); assert.ok(lens.command?.title) }
    const workspace = await query('workspaceSymbols', { search: 'calculate' })
    assert.ok(workspace.some(symbol => symbol.name === 'calculate'))
    const compiler = new RustService({ cacheDir: root + '-cache-compiler', log: console.error })
    try {
      const errorText = 'mod engine;\nfn main() { let _: i32 = "bad"; }\n'
      await writeFile(args.filePath, errorText)
      const compileArgs = { ...args, windowId: 'compiler', text: errorText, readOnly: false }
      let indexed
      do { indexed = await compiler.query({ ...compileArgs, method: 'hover', position: { line: 1, character: 4 } }); if (indexed?.pending) await new Promise(resolve => setTimeout(resolve, 100)) } while (indexed?.pending)
      await compiler.query({ ...compileArgs, method: 'save' })
      let report
      const timeout = Date.now() + 30000
      do { report = await compiler.query({ ...compileArgs, method: 'diagnostics' }); if (!report.items.some(item => item.source === 'rustc')) await new Promise(resolve => setTimeout(resolve, 200)) } while (!report.items.some(item => item.source === 'rustc') && Date.now() < timeout)
      assert.ok(report.items.some(item => item.source === 'rustc' && String(item.code) === 'E0308'), JSON.stringify(report))
    } finally { await compiler.dispose(); await writeFile(args.filePath, source); await rm(root + '-cache-compiler', { recursive: true, force: true }) }
    assert.equal(await readFile(args.filePath, 'utf8'), source)
  } finally {
    await service.dispose()
    await rm(root, { recursive: true, force: true })
    await rm(root + '-cache', { recursive: true, force: true })
  }
})

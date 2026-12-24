import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'

const options = { bundle: true, minify: true, metafile: true, target: 'es2022' }
await build({
  ...options, entryPoints: ['plugin/src/worker.mjs'], platform: 'node', format: 'esm',
  outfile: 'plugin/runtime/worker.mjs', external: ['orca/*'],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" }
})
const editor = await build({
  ...options, entryPoints: ['plugin/src/editor.mjs'], platform: 'browser',
  outfile: 'plugin/runtime/editor.js'
})
const licenses = new Set()
for (const file of Object.keys(editor.metafile.inputs)) {
  const pkg = file.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]
  if (pkg) licenses.add(pkg)
}
const texts = await Promise.all([...licenses].sort().map(async pkg => {
  const file = await readFile(pkg + '/LICENSE', 'utf8').catch(() => readFile(pkg + '/LICENSE.txt', 'utf8'))
  return pkg.slice('node_modules/'.length) + '\n' + file.trim() + '\n'
}))
await writeFile('plugin/licenses/editor.txt', texts.join('\n'))

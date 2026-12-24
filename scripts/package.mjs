import { copyFile, mkdir, mkdtemp } from 'node:fs/promises'
import path from 'node:path'

await mkdir('artifacts', { recursive: true })
const folder = await mkdtemp('artifacts/rust-syntax-')
for (const file of [
  'orca-plugin.json', 'plugin/runtime/editor.html', 'plugin/runtime/editor.js',
  'plugin/runtime/worker.mjs', 'plugin/syntaxes/rust.tmLanguage.json',
  'plugin/syntaxes/configuration.json', 'plugin/licenses/editor.txt',
  'plugin/licenses/rust-syntax.txt', 'plugin/licenses/vscode-jsonrpc.txt',
  'plugin/licenses/vscode-jsonrpc-thirdpartynotices.txt'
]) {
  const target = path.join(folder, file)
  await mkdir(path.dirname(target), { recursive: true })
  await copyFile(file, target)
}
console.log(folder)

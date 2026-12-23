import { copyFile, mkdir, mkdtemp } from 'node:fs/promises'
import path from 'node:path'

// A new folder prevents local settings or stale assets from entering the package.
await mkdir('artifacts', { recursive: true })
const folder = await mkdtemp('artifacts/rust-syntax-')
for (const file of [
  'orca-plugin.json',
  'dist/worker.mjs',
  'licenses/vscode-jsonrpc.txt',
  'licenses/vscode-jsonrpc-thirdpartynotices.txt'
]) {
  const target = path.join(folder, file)
  await mkdir(path.dirname(target), { recursive: true })
  await copyFile(path.join('plugin', file), target)
}
console.log(folder)

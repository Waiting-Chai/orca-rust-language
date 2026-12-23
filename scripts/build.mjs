import { build } from 'esbuild'

await build({
  entryPoints: ['plugin/src/worker.mjs'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: 'plugin/dist/worker.mjs',
  external: ['orca/*'],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" }
})

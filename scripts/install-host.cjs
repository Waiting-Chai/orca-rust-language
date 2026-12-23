const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { createRequire } = require('node:module')

;(async () => {
  if (process.platform !== 'darwin') throw new Error('This installer targets the validated macOS host only')
  if (!process.env.ORCA_RUST_HOST_SOURCE) throw new Error('Set ORCA_RUST_HOST_SOURCE to the patched Orca source directory')
  const host = path.resolve(process.env.ORCA_RUST_HOST_SOURCE)
  const asar = createRequire(path.join(host, 'package.json'))('@electron/asar')
  const destination = process.env.ORCA_RUST_DESTINATION || path.join(os.homedir(), 'Applications/Orca Rust.app')
  if (await fs.access(destination).then(() => true, () => false)) throw new Error(`Already exists: ${destination}`)
  const source = path.resolve(process.env.ORCA_RUST_BASE_APP || '/Applications/Orca.app')
  const original = path.join(source, 'Contents/Resources/app.asar')
  const manifest = JSON.parse(asar.extractFile(original, 'package.json'))
  if (manifest.version !== '1.4.304') throw new Error('Only the verified Orca 1.4.304 base is supported')
  const renderer = path.join(host, 'out/renderer')
  await fs.access(path.join(renderer, 'index.html'))
  const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-rust-install-'))
  try {
    const app = path.join(stage, 'Orca Rust.app')
    execFileSync('/usr/bin/ditto', [source, app])
    const payload = path.join(stage, 'payload')
    await fs.cp(original + '.unpacked', payload, { recursive: true })
    for (const entry of asar.listPackage(original)) {
      const relative = entry.slice(1)
      const info = asar.statFile(original, relative)
      const target = path.join(payload, relative)
      if (info.files) await fs.mkdir(target, { recursive: true })
      else if (info.link) {
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.rm(target, { force: true })
        await fs.symlink(path.relative(path.dirname(target), path.join(payload, info.link)), target)
      } else if (!info.unpacked) {
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(target, asar.extractFile(original, relative))
        if (info.executable) await fs.chmod(target, 0o755)
      }
    }
    await fs.rm(path.join(payload, 'out/renderer'), { recursive: true })
    await fs.cp(renderer, path.join(payload, 'out/renderer'), { recursive: true })
    manifest.name = 'orca-rust'
    manifest.main = './rust-main.cjs'
    await fs.writeFile(path.join(payload, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
    await fs.writeFile(path.join(payload, 'rust-main.cjs'), `const { app } = require('electron')\nconst path = require('node:path')\napp.setName('Orca Rust Language')\napp.setPath('userData', path.join(app.getPath('appData'), 'Orca Rust'))\nrequire('./out/main/index.js')\n`)
    const resources = path.join(app, 'Contents/Resources')
    const archive = path.join(resources, 'app.asar')
    await fs.rm(archive)
    await fs.rm(archive + '.unpacked', { recursive: true })
    await asar.createPackageWithOptions(payload, archive, { unpack: '{**/out/**,**/resources/**}' })
    const hash = crypto.createHash('sha256').update(asar.getRawHeader(archive).headerString).digest('hex')
    const plist = path.join(app, 'Contents/Info.plist')
    for (const command of [
      'Set :CFBundleIdentifier local.orca.rust-language',
      'Set :CFBundleDisplayName Orca Rust',
      `Set :ElectronAsarIntegrity:Resources/app.asar:hash ${hash}`
    ]) execFileSync('/usr/libexec/PlistBuddy', ['-c', command, plist])
    execFileSync('/usr/bin/xattr', ['-cr', app])
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'pipe' })
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'pipe' })
    await fs.mkdir(path.dirname(destination), { recursive: true })
    await fs.rename(app, destination)
    console.log(JSON.stringify({ app: destination, base: manifest.version, profile: path.join(os.homedir(), 'Library/Application Support/Orca Rust'), headerSha256: hash }, null, 2))
  } finally { await fs.rm(stage, { recursive: true, force: true }) }
})().catch(error => { console.error(error); process.exitCode = 1 })

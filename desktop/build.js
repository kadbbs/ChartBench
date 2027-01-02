import { buildPluginHost } from '../scripts/build-plugin-host.js'
import { build } from 'esbuild'
import { mkdir, copyFile, writeFile, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import path from 'node:path'

const dir = 'dist/desktop'
await mkdir(dir, { recursive: true })
const require = createRequire(import.meta.url)
const version = require('../package.json').version
await Promise.all([
  buildPluginHost(dir),
  build({
    entryPoints: ['desktop/main.js'],
    platform: 'node',
    format: 'cjs',
    bundle: true,
    external: ['electron', './mcp.cjs'],
    outfile: dir + '/main.cjs',
  }),
  build({
    entryPoints: ['interfaces/mcp.js'],
    platform: 'node',
    format: 'cjs',
    bundle: true,
    minify: true,
    outfile: dir + '/mcp.cjs',
  }),
  build({
    entryPoints: ['desktop/renderer.js'],
    platform: 'browser',
    bundle: true,
    minify: true,
    outfile: dir + '/renderer.js',
  }),
  ...['index.html', 'desktop.css', 'preload.cjs'].map((name) =>
    copyFile('desktop/' + name, dir + '/' + name),
  ),
  copyFile('desktop/packaging/icon.png', dir + '/icon.png'),
  copyFile('web/style.css', dir + '/style.css'),
  writeFile(
    dir + '/package.json',
    JSON.stringify({
      name: 'pulse-desktop',
      productName: 'Pulse',
      version,
      main: 'main.cjs',
    }),
  ),
])
const [action, platform = process.platform, arch = process.arch] =
  process.argv.slice(2)
if (action === 'run') {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(require('electron'), [dir], { env, stdio: 'inherit' })
  child.on('exit', (code) => (process.exitCode = code ?? 1))
}
if (action === 'package') {
  const { packager } = await import('@electron/packager')
  const electronVersion = require('electron/package.json').version
  const electronZipDir = process.env.ELECTRON_ZIP_DIR
  if (electronZipDir) {
    const name =
      'electron-v' + electronVersion + '-' + platform + '-' + arch + '.zip'
    const { createHash } = await import('node:crypto')
    const sha = createHash('sha256')
      .update(await readFile(path.join(electronZipDir, name)))
      .digest('hex')
    if (sha !== require('electron/checksums.json')[name])
      throw Error('Electron checksum mismatch: ' + name)
  }
  console.log(
    await packager({
      dir,
      out: 'release',
      name: 'Pulse',
      platform,
      arch,
      electronVersion,
      electronZipDir,
      appBundleId: 'com.pulse.market',
      icon:
        platform === 'linux'
          ? undefined
          : path.resolve('desktop/packaging/icon'),
      ...(platform === 'win32' && {
        win32metadata: {
          CompanyName: 'Pulse',
          FileDescription: 'Pulse Desktop',
        },
      }),
      asar: true,
      overwrite: true,
      prune: false,
    }),
  )
}

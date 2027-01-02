import { build } from 'esbuild'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
export async function buildPluginHost(directory) {
  const result = await build({
    entryPoints: ['web/plugin-host.js'],
    bundle: true,
    write: false,
  })
  const script = result.outputFiles[0].text.replaceAll('</script', '<\\/script')
  const hash = createHash('sha256').update(script).digest('base64')
  const template = await readFile('web/plugin-host.html', 'utf8')
  await mkdir(directory, { recursive: true })
  await writeFile(
    directory + '/plugin-host.html',
    template
      .replace('__SCRIPT_HASH__', hash)
      .replace('__SCRIPT__', () => script),
  )
}

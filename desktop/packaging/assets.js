// Regenerate the native icon containers from the same vector as the title bar.
import { chromium } from 'playwright'
import { readFile, writeFile } from 'node:fs/promises'
const asset = (name) => new URL(name, import.meta.url)
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  async function render(file, width, height = width) {
    await page.setViewportSize({ width, height })
    const svg = await readFile(asset(file + '.svg'), 'utf8')
    await page.setContent('<style>body{margin:0}</style>' + svg)
    return page.screenshot({ omitBackground: true })
  }
  const sizes = [16, 32, 48, 64, 128, 256, 512, 1024]
  const images = new Map()
  for (const size of sizes) images.set(size, await render('icon', size))
  await writeFile(asset('icon.png'), images.get(512))
  await writeFile(asset('background.png'), await render('background', 560, 340))
  const ico = sizes.filter((s) => s <= 256)
  const header = Buffer.alloc(6 + 16 * ico.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(ico.length, 4)
  let offset = header.length
  for (const [i, size] of ico.entries()) {
    const start = 6 + i * 16
    header[start] = header[start + 1] = size % 256
    header.writeUInt16LE(1, start + 4)
    header.writeUInt16LE(32, start + 6)
    header.writeUInt32LE(images.get(size).length, start + 8)
    header.writeUInt32LE(offset, start + 12)
    offset += images.get(size).length
  }
  await writeFile(
    asset('icon.ico'),
    Buffer.concat([header, ...ico.map((s) => images.get(s))]),
  )
  function chunk(type, data) {
    const prefix = Buffer.alloc(8)
    prefix.write(type)
    prefix.writeUInt32BE(data.length + 8, 4)
    return Buffer.concat([prefix, data])
  }
  const types = {
    icp4: 16,
    icp5: 32,
    icp6: 64,
    ic07: 128,
    ic08: 256,
    ic09: 512,
    ic10: 1024,
    ic11: 32,
    ic12: 64,
    ic13: 256,
    ic14: 512,
  }
  await writeFile(
    asset('icon.icns'),
    chunk(
      'icns',
      Buffer.concat(
        Object.entries(types).map(([key, size]) =>
          chunk(key, images.get(size)),
        ),
      ),
    ),
  )
} finally {
  await browser.close()
}

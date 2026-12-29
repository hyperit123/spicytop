// Renders assets/icon.svg to assets/icon.png (1024 px), assets/icon.ico (16-256 px, Windows) and assets/linux/ (one PNG per
// size: Linux desktops ignore a lone 1024 px icon), using Electron's renderer.
// Run: npm run icons   (then `npm run mac-app` to put it in dist/spicytop.app)
const { app, BrowserWindow } = require('electron')
const fs = require('fs')
const path = require('path')

const assets = path.join(__dirname, '..', 'assets')
const SIZE = 1024
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
const LINUX_SIZES = [16, 32, 48, 64, 128, 256, 512]

// ICO file whose entries are PNGs (supported since Windows Vista)
function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length)
  head.writeUInt16LE(0, 0)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(pngs.length, 4)
  let offset = head.length
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i
    head.writeUInt8(size >= 256 ? 0 : size, e)
    head.writeUInt8(size >= 256 ? 0 : size, e + 1)
    head.writeUInt8(0, e + 2)
    head.writeUInt8(0, e + 3)
    head.writeUInt16LE(1, e + 4)
    head.writeUInt16LE(32, e + 6)
    head.writeUInt32LE(data.length, e + 8)
    head.writeUInt32LE(offset, e + 12)
    offset += data.length
  })
  return Buffer.concat([head, ...pngs.map(p => p.data)])
}

app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(assets, 'icon.svg'), 'utf8')
  const win = new BrowserWindow({
    show: false, width: SIZE, height: SIZE, useContentSize: true, frame: false, transparent: true,
    webPreferences: { offscreen: true }
  })
  win.webContents.setZoomFactor(1)
  const html = `<html><body style="margin:0;background:transparent">
    <img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}" width="${SIZE}" height="${SIZE}" style="display:block"></body></html>`
  await win.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'))
  await new Promise(r => setTimeout(r, 300))
  let img = await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE })
  if (img.getSize().width !== SIZE) img = img.resize({ width: SIZE, height: SIZE, quality: 'best' })
  fs.writeFileSync(path.join(assets, 'icon.png'), img.toPNG())
  const png = size => img.resize({ width: size, height: size, quality: 'best' }).toPNG()
  const pngs = ICO_SIZES.map(size => ({ size, data: png(size) }))
  fs.writeFileSync(path.join(assets, 'icon.ico'), ico(pngs))
  fs.mkdirSync(path.join(assets, 'linux'), { recursive: true })
  for (const size of LINUX_SIZES) fs.writeFileSync(path.join(assets, 'linux', `${size}x${size}.png`), png(size))
  console.log('wrote assets/icon.png, assets/icon.ico and assets/linux/')
  app.quit()
})

// Gets uBlock Origin Lite's official release (GPL-3.0) for blocker.js. Not in git: it's 30 MB and changes with every version.
//   node scripts/fetch-ublock.js             the parts Electron needs, into vendor/ublock (`npm install` runs this)
//   node scripts/fetch-ublock.js --all <dir> the complete extension
// A new version: change VERSION and SHA256 (the checksum GitHub shows next to the file), then run `npm run test-blocker`.
// The pinned download is how Rustify does it (app/installer/fetch-ublock.ps1, MIT, see THIRD-PARTY.md).
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const { LISTS, pick } = require('../blocker-rules')

const VERSION = '2026.1124.1811'
const SHA256 = 'b0472c07028ced638cc0ae7c57403dd95ad6cdfc7391a37f9fa7aaf6239dfc55'
const FILE = `uBOLite_${VERSION}.chromium.zip`
const RELEASE = 'https://github.com/uBlockOrigin/uBOL-home/releases'
const SOURCE = `uBlock Origin Lite ${VERSION}, by Raymond Hill and contributors. Licence: GPL-3.0, see LICENSE.txt.
The files here are unmodified copies from ${FILE}, except for spotify.txt:
that has the rules from its rulesets that can apply to Spotify's pages, put together by spicytop.
Release: ${RELEASE}/tag/${VERSION}
Source:  https://github.com/uBlockOrigin/uBOL-home/tree/${VERSION}
SHA-256: ${SHA256}
`

const all = process.argv[2] === '--all'
const out = all ? path.resolve(process.argv[3]) : path.join(__dirname, '..', 'vendor', 'ublock')
const wanted = name => all || ['LICENSE.txt', 'manifest.json'].includes(name) || name.startsWith('web_accessible_resources/') ||
  LISTS.some(l => name === `rulesets/main/${l}.json` || name === `rulesets/regex/${l}.json`)

// The files in a zip, from the list at its end
function* unzip(zip) {
  let at = zip.lastIndexOf(Buffer.from('PK\x05\x06'))
  const count = zip.readUInt16LE(at + 10)
  at = zip.readUInt32LE(at + 16)
  for (let i = 0; i < count; i++) {
    const [method, size] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20)]
    const [nameLength, extra, comment, start] = [zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32), zip.readUInt32LE(at + 42)]
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength)
    at += 46 + nameLength + extra + comment
    if (name.endsWith('/')) continue
    const data = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28)
    const packed = zip.subarray(data, data + size)
    yield [name, () => (method === 0 ? packed : zlib.inflateRawSync(packed))]
  }
}

async function main() {
  const done = path.join(out, 'SOURCE.txt') // written last
  if (fs.existsSync(done) && fs.readFileSync(done, 'utf8') === SOURCE) return
  const res = await fetch(`${RELEASE}/download/${VERSION}/${FILE}`, { signal: AbortSignal.timeout(120000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const zip = Buffer.from(await res.arrayBuffer())
  const hash = crypto.createHash('sha256').update(zip).digest('hex')
  if (hash !== SHA256) throw new Error(`wrong checksum: ${hash}`)
  fs.rmSync(out, { recursive: true, force: true })
  for (const [name, read] of unzip(zip)) {
    const to = path.join(out, name)
    if (!wanted(name) || !to.startsWith(out + path.sep)) continue
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.writeFileSync(to, read())
  }
  if (!all) pick(out)
  fs.writeFileSync(done, SOURCE)
  console.log(`uBlock Origin Lite ${VERSION} -> ${out}`)
}

main().catch(e => {
  // spicytop also starts without it. Building an installer doesn't: electron-builder.cjs checks.
  console.error(`Couldn't get uBlock Origin Lite, so ads and trackers won't be blocked: ${e.message}`)
  if (all) process.exit(1)
})

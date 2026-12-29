// The licences of all Rust libraries inside the app in tauri/, for its "licenses" folder: node scripts/rust-licences.js [target]
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const dir = path.join(__dirname, '..', 'tauri')
const target = process.argv[2] ? ['--filter-platform', process.argv[2]] : []
const { packages } = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', ...target], { cwd: dir, maxBuffer: 1 << 28 }))
const byText = new Map() // many share the same text
const without = []
for (const p of packages.filter(p => p.source)) {
  const from = path.dirname(p.manifest_path)
  const files = fs.readdirSync(from).filter(f => /^(licen[cs]e|copying|copyright|notice|unlicense)/i.test(f) && fs.statSync(path.join(from, f)).isFile())
  const label = `${p.name} ${p.version} (${p.license || 'see below'}) ${p.repository || ''}`.trim()
  if (!files.length) without.push(`${label}${p.authors.length ? ', by ' + p.authors.map(a => a.replace(/\s*<.*?>/, '')).join(', ') : ''}`)
  for (const f of files) {
    const text = fs.readFileSync(path.join(from, f), 'utf8').replace(/\r/g, '').trim()
    byText.set(text, [...(byText.get(text) || []), label])
  }
}
const line = '='.repeat(100)
const parts = [...byText].map(([text, users]) => `${users.join('\n')}\n\n${text}`)
if (without.length) parts.push(`These come without a licence file of their own. The licence is the one named in brackets:\n\n${without.join('\n')}`)
fs.writeFileSync(path.join(dir, 'licenses-rust.txt'), `The Rust libraries in this app and their licences.\n\n${line}\n\n${parts.join(`\n\n${line}\n\n`)}\n`)
console.log(`${packages.length - 1} libraries, ${byText.size} texts, ${without.length} without a file`)

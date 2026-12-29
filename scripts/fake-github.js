// For testing an update before it's published, on a test machine only (it needs admin rights and changes the hosts file):
// answers as api.github.com and github.com, with one release that has the files from a folder.
//   node scripts/fake-github.js <folder> <tag> -- <command …>     runs the command meanwhile, and cleans up after it
const { execFileSync, spawn } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const https = require('https')
const os = require('os')
const path = require('path')

const [folder, tag, , ...command] = process.argv.slice(2)
if (!process.env.CI) throw new Error('Only for the test machines')
const isWindows = process.platform === 'win32'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-github-'))
const at = name => path.join(tmp, name)
const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'inherit'] })
const admin = (cmd, args) => (isWindows ? run(cmd, args) : run('sudo', [cmd, ...args]))

// A certificate authority that this machine trusts, and a certificate from it
fs.writeFileSync(at('ext'), 'subjectAltName=DNS:api.github.com,DNS:github.com\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n')
const conf = '[req]\ndistinguished_name=dn\nx509_extensions=ca\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\nsubjectKeyIdentifier=hash\n'
fs.writeFileSync(at('conf'), conf)
const name = n => (isWindows ? `//CN=${n}`.slice(1) : `/CN=${n}`)
run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-config', at('conf'), '-subj', name('spicytop test'), '-keyout', at('ca.key'), '-out', at('ca.pem')])
run('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-config', at('conf'), '-subj', name('github.com'), '-keyout', at('key'), '-out', at('csr')])
run('openssl', ['x509', '-req', '-in', at('csr'), '-CA', at('ca.pem'), '-CAkey', at('ca.key'), '-CAcreateserial', '-days', '30', '-sha256', '-extfile', at('ext'), '-out', at('cert')])
if (isWindows) run('certutil', ['-addstore', '-f', 'Root', at('ca.pem')])
else if (process.platform === 'linux') { // Chromium's own store; certutil is in the package libnss3-tools
  const store = path.join(os.homedir(), '.pki', 'nssdb')
  fs.mkdirSync(store, { recursive: true })
  run('certutil', ['-d', `sql:${store}`, '-A', '-t', 'C,,', '-n', 'spicytop test', '-i', at('ca.pem')])
} else admin('security', ['add-trusted-cert', '-d', '-r', 'trustRoot', '-k', '/Library/Keychains/System.keychain', at('ca.pem')])

const files = fs.readdirSync(folder).map(f => ({ name: f, bytes: fs.readFileSync(path.join(folder, f)) }))
const page = 'https://github.com/hyperit123/spicytop/releases'
const releases = [{
  tag_name: tag, draft: false, prerelease: true, html_url: `${page}/tag/${tag}`,
  assets: files.map(f => ({
    name: f.name, state: 'uploaded', size: f.bytes.length, browser_download_url: `${page}/download/${tag}/${f.name}`,
    digest: `sha256:${crypto.createHash('sha256').update(f.bytes).digest('hex')}`
  }))
}]
const server = https.createServer({ key: fs.readFileSync(at('key')), cert: fs.readFileSync(at('cert')) }, (req, res) => {
  const file = req.headers.host === 'github.com' && files.find(f => req.url === `/hyperit123/spicytop/releases/download/${tag}/${f.name}`)
  console.log(`     GitHub is asked for ${req.headers.host}${req.url}`)
  if (file) return res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': file.bytes.length }).end(file.bytes)
  if (req.headers.host === 'api.github.com' && req.url.startsWith('/repos/hyperit123/spicytop/releases')) return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(releases))
  res.writeHead(404).end()
})

const hosts = isWindows ? 'C:\\Windows\\System32\\drivers\\etc\\hosts' : '/etc/hosts'
const before = fs.readFileSync(hosts, 'utf8')
const setHosts = text => { fs.writeFileSync(at('hosts'), text); if (isWindows) fs.writeFileSync(hosts, text); else admin('cp', [at('hosts'), hosts]) }
// lets anyone use port 443
if (process.platform === 'darwin') admin('sysctl', ['-w', 'net.inet.ip.portrange.reservedhigh=0'])
if (process.platform === 'linux') admin('sysctl', ['-w', 'net.ipv4.ip_unprivileged_port_start=443'])
server.listen(443, () => {
  setHosts(`${before}\n127.0.0.1 github.com api.github.com\n`)
  const p = spawn(command[0], command.slice(1), { stdio: 'inherit' })
  const done = code => { setHosts(before); process.exit(code) }
  p.on('error', e => { console.error(e.message); done(1) })
  p.on('exit', code => done(code ?? 1))
})

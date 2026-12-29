// VMP-signs an Electron build with castlabs EVS, so Spotify's licence server lets it play songs. macOS and Windows only:
// Widevine on Linux has no VMP. Works from any OS for any OS (a Mac can sign the Windows build).
//   npm run vmp-sign                  signs the Electron that `npm start` uses
//   node scripts/vmp.js <dir> [name]  signs the .app/.exe called <name> in <dir>
// electron-builder.cjs uses sign() for the installers.
const { spawnSync } = require('child_process')
const path = require('path')

// Windows has `py -3` or `python`; its `python3` is often just a stub that opens the Microsoft Store
const candidates = (platform = process.platform) => [
  ...(process.env.PYTHON ? [[process.env.PYTHON]] : []),
  ...(platform === 'win32' ? [['py', '-3'], ['python'], ['python3']] : [['python3'], ['python']])
]

const quiet = ([cmd, ...pre], args) => spawnSync(cmd, [...pre, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000 })

// The first Python 3 that has castlabs-evs, or an error saying what to install
function findPython(run = quiet, platform = process.platform) {
  let python = null
  for (const c of candidates(platform)) {
    const r = run(c, ['-c', 'import sys; print("py" + str(sys.version_info[0]))'])
    if (r.status !== 0 || !String(r.stdout).includes('py3')) continue
    if (run(c, ['-c', 'import castlabs_evs']).status === 0) return c
    python ||= c
  }
  if (!python) throw new Error('Python 3 is needed to sign the app. Get it from https://www.python.org/downloads/ and try again.')
  const py = python.join(' ')
  throw new Error(`castlabs-evs isn't installed. Run these once, then try again:\n  ${py} -m pip install --upgrade castlabs-evs\n  ${py} -m castlabs_evs.account signup    (or "reauth" if you already have an account)`)
}

function sign(dir, name) {
  const [cmd, ...pre] = findPython()
  const hint = name ? ['-H', name] : []
  const evs = (...args) => spawnSync(cmd, [...pre, '-m', 'castlabs_evs.vmp', ...args, ...hint, dir], { stdio: 'inherit' }).status === 0
  // Keeps a signature that is still valid, so running this again costs nothing
  if (!evs('sign-pkg')) throw new Error(`VMP signing failed. If it asked for a login, run: ${[cmd, ...pre].join(' ')} -m castlabs_evs.account reauth`)
  if (!evs('verify-pkg')) throw new Error('The new VMP signature is not valid')
}

module.exports = { sign, findPython }

if (require.main === module) {
  try {
    const [dir, name] = process.argv.slice(2)
    if (!dir && process.platform === 'linux') console.log('Nothing to sign: Widevine on Linux has no VMP.')
    else {
      if (!dir) require('electron') // downloads the binary if it isn't there yet
      sign(dir || path.join(path.dirname(require.resolve('electron/package.json')), 'dist'), name)
    }
  } catch (e) {
    console.error('\n' + e.message)
    process.exit(1)
  }
}

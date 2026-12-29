// Starts a command once this copy of the app is gone (macOS and Linux).
// Not app.relaunch(): on Linux the new copy then runs with "no new privileges", so it can neither ask for the password
// (pkexec, to update the .deb) nor mount an AppImage. After an update, the helper it needs has also been replaced.
const { spawn } = require('child_process')
const fs = require('fs')

const { APPIMAGE, APPDIR = '' } = process.env
// An AppImage normally mounts itself. Where that isn't possible it unpacks to a folder, which it removes when it exits.
const unpacked = APPDIR.includes('/appimage_extracted_')

// What starts this app again. An AppImage unmounts itself on exit, so start the file rather than the program inside it.
const self = args => (APPIMAGE ? [APPIMAGE, ...(unpacked ? ['--appimage-extract-and-run'] : []), ...args] : [process.execPath, ...args])

// $1: our process id, $2: a folder that has to be gone first (at most 20 s), the rest: the command.
// The files and ports that Electron has open would be inherited; only bash can close them all.
const SCRIPT = `
if [ -n "$BASH_VERSION" ]; then for f in /proc/self/fd/*; do n=\${f##*/}; [ "$n" -gt 2 ] && eval "exec $n>&-"; done; fi 2>/dev/null
while kill -0 "$1" 2>/dev/null; do sleep 0.2; done
n=0; while [ -n "$2" ] && [ -d "$2" ] && [ $n -lt 100 ]; do sleep 0.2; n=$((n+1)); done
shift 2; exec "$@"`

function startAfterExit(command) {
  const env = { ...process.env }
  // Electron sets CHROME_DESKTOP for itself. A copy that inherits it crashes on startup when Chromium's sandbox is on.
  for (const k of ['CHROME_DESKTOP', 'APPDIR', 'ARGV0']) delete env[k]
  // The AppImage's own additions, which point into the copy that's about to go
  if (APPDIR) for (const k of ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR']) {
    const rest = (env[k] || '').split(':').filter(p => p && !p.startsWith(APPDIR)).join(':')
    if (rest) env[k] = rest
    else delete env[k]
  }
  const shell = ['/bin/bash', '/usr/bin/bash', '/bin/sh'].find(f => fs.existsSync(f))
  spawn(shell, ['-c', SCRIPT, 'spicytop-restart', String(process.pid), unpacked ? APPDIR : '', ...command],
    { detached: true, stdio: 'ignore', cwd: '/', env }).unref()
}

module.exports = { startAfterExit, self }

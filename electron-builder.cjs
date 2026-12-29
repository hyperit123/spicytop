// Not named .js: Windows would run that file instead of the electron-builder command.
// Installers for every desktop OS: `npm run dist` for this one, `npm run dist:all` for all of them. Output: release/
// Windows and macOS builds must be VMP-signed (scripts/vmp.js), or Spotify refuses to play. The signature covers the
// finished executable, so the order matters: before code signing on macOS, after the icon/name edit on Windows.
const fs = require('fs')
const path = require('path')
const { version } = require('electron/package.json')
const { sign } = require('./scripts/vmp')

const vmp = platform => ctx => {
  if (ctx.electronPlatformName !== platform) return
  if (process.env.SPICYTOP_UNSIGNED) return console.warn('\n*** SPICYTOP_UNSIGNED is set: this build will NOT play songs ***\n')
  sign(ctx.appOutDir, ctx.packager.appInfo.productFilename)
}

if (!fs.existsSync(path.join(__dirname, 'vendor', 'ublock', 'SOURCE.txt'))) throw new Error('uBlock Origin Lite is missing: run "node scripts/fetch-ublock.js" first')

module.exports = {
  appId: 'app.spicytop', // main.js uses the same id for the Windows taskbar and media controls
  productName: 'spicytop',
  copyright: 'MIT licensed. Not affiliated with Spotify.',
  directories: { output: 'release' },
  electronVersion: version,
  electronDownload: { mirror: 'https://github.com/castlabs/electron-releases/releases/download/' },
  npmRebuild: false,
  disableAsarIntegrity: true, // it would put a hash of our code in the .exe: a new VMP signature for every change
  publish: null,
  files: [
    '*.js', '*.css', '*.html',
    'ext/**', 'store/**', 'themes/**', 'vendor/**', '!vendor/ublock/rulesets', 'assets/icon.png', 'assets/icon.ico', 'LICENSE'
  ],
  // Every licence as a readable file next to the app (menu: Licences)
  extraResources: [
    { from: '.', to: 'licenses', filter: ['LICENSE', 'THIRD-PARTY.md'] },
    { from: 'vendor', to: 'licenses', filter: ['LICENSE-*.txt'] },
    { from: 'vendor/ublock', to: 'licenses/ublock', filter: ['LICENSE.txt', 'SOURCE.txt'] }
  ],
  artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
  afterPack: vmp('darwin'),
  afterSign: vmp('win32'),

  win: { target: [{ target: 'nsis', arch: ['x64', 'arm64'] }], icon: 'assets/icon.ico' },
  nsis: { oneClick: true, perMachine: false, buildUniversalInstaller: false }, // no admin rights needed

  mac: {
    target: [{ target: 'dmg', arch: ['arm64', 'x64'] }],
    icon: 'assets/icon.png',
    category: 'public.app-category.music',
    identity: '-', // ad-hoc: there is no Apple developer certificate
    hardenedRuntime: false
  },

  toolsets: { appimage: '1.0.3' }, // the default one needs libfuse2, which current distros don't ship
  linux: {
    target: [{ target: 'AppImage', arch: ['x64', 'arm64'] }, { target: 'deb', arch: ['x64', 'arm64'] }],
    icon: 'assets/linux',
    category: 'AudioVideo',
    syncDesktopName: true, // ties the window to its launcher icon
    synopsis: 'Spotify web player with themes and synced lyrics',
    maintainer: 'hyperit123 <hyperit123@users.noreply.github.com>'
  }
}

// Checks blocker-rules.js against the real filter lists: npm run test-blocker
// Above all: whatever Spotify needs to load and play music has to get through.
const path = require('path')
const { load } = require('../blocker-rules')

const PAGE = 'open.spotify.com'
const start = performance.now()
const decide = load(path.join(__dirname, '..', 'vendor', 'ublock'), [PAGE, 'accounts.spotify.com', 'www.spotify.com'])
const loading = performance.now() - start

const through = [
  ['main_frame', 'https://open.spotify.com/'],
  ['main_frame', 'https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2F'],
  ['script', 'https://open.spotifycdn.com/cdn/build/web-player/web-player.5b3f2b.js'],
  ['stylesheet', 'https://open.spotifycdn.com/cdn/build/web-player/web-player.5b3f2b.css'],
  ['image', 'https://i.scdn.co/image/ab67616d00001e02ff9ca10b55ce82ae553c8228'],
  ['xmlhttprequest', 'https://open.spotify.com/api/token?reason=init&productType=web-player'],
  ['xmlhttprequest', 'https://clienttoken.spotify.com/v1/clienttoken', 'post'],
  ['xmlhttprequest', 'https://api-partner.spotify.com/pathfinder/v2/query', 'post'],
  ['xmlhttprequest', 'https://api.spotify.com/v1/me'],
  ['xmlhttprequest', 'https://apresolve.spotify.com/?type=dealer&type=spclient'],
  ['xmlhttprequest', 'https://gew1-spclient.spotify.com/track-playback/v1/devices', 'post'],
  ['xmlhttprequest', 'https://gew1-spclient.spotify.com/connect-state/v1/devices/hobs_1', 'put'],
  ['xmlhttprequest', 'https://gew1-spclient.spotify.com/widevine-license/v1/audio/license', 'post'],
  ['xmlhttprequest', 'https://gew1-spclient.spotify.com/storage-resolve/v2/files/audio/interactive/10/abc'],
  ['xmlhttprequest', 'https://gew1-spclient.spotify.com/color-lyrics/v2/track/abc'],
  ['websocket', 'wss://gew1-dealer.spotify.com/?access_token=x'],
  ['xmlhttprequest', 'https://audio-fa-tls13.spotifycdn.com/audio/abc?1=2'], // songs: fetched in pieces, not as `media`
  ['xmlhttprequest', 'https://audio-fa-quic.spotifycdn.com/audio/abc'],
  ['xmlhttprequest', 'https://audio-ak-spotify-com.akamaized.net/audio/abc'],
  ['xmlhttprequest', 'https://seektables.scdn.co/seektable/abc.json'],
  ['media', 'https://canvaz.scdn.co/upload/artist/x/video/y.cnvs.mp4'], // the looping video next to a song
  ['script', 'https://www.google.com/recaptcha/enterprise.js?render=x'], // login
  ['script', 'https://challenges.cloudflare.com/turnstile/v0/api.js'],
  // spicytop's own: store, extensions, updates and lyrics
  ['xmlhttprequest', 'https://api.github.com/repos/hyperit123/spicytop/releases?per_page=20'],
  ['xmlhttprequest', 'https://raw.githubusercontent.com/spicetify/marketplace/main/resources/snippets.json'],
  ['xmlhttprequest', 'https://cdn.jsdelivr.net/gh/x/y@main/z.js'],
  ['xmlhttprequest', 'https://lrclib.net/api/get?artist_name=a&track_name=b']
]
const stopped = [
  ['script', 'https://www.google-analytics.com/analytics.js'],
  ['script', 'https://www.googletagmanager.com/gtm.js?id=GTM-1'],
  ['script', 'https://connect.facebook.net/en_US/fbevents.js'],
  ['script', 'https://open.spotifycdn.com/cdn/js/retargeting-pixels.1a2b.js'],
  ['image', 'https://ad.doubleclick.net/ddm/ad/123'],
  ['xmlhttprequest', 'https://gew1-spclient.spotify.com/gabo-receiver-service/v3/events', 'post'], // Spotify's own tracking
  ['xmlhttprequest', 'https://o22381.ingest.sentry.io/api/1/envelope/', 'post'],
  ['media', 'https://adstudio-assets.scdn.co/ad.mp3', 'get', 'redirect'], // audio ads: a second of silence instead
  ['media', 'https://audio-ak-spotify-com.akamaized.net/audio/ad', 'get', 'redirect'],
  ['media', 'https://audio-fa.scdn.co/mp3-ad/abc', 'get', 'redirect']
]

if (require.main !== module) { module.exports = { through, stopped }; return }

let failed = 0
const check = ([type, url, method, want], stop) => {
  const got = decide({ url, from: url.includes('/recaptcha/') ? 'accounts.spotify.com' : PAGE, type, method })
  const ok = stop ? got && (!want || got.type === want) : !got
  if (!ok) failed++
  if (!ok || process.argv.includes('-v')) console.log(ok ? 'ok  ' : 'FAIL', stop ? 'stopped' : 'through', type, url, got ? `-> ${got.type}` : '')
}
through.forEach(t => check(t, false))
stopped.forEach(t => check(t, true))
const all = [...through, ...stopped]
const t = performance.now()
for (let i = 0; i < 20; i++) for (const [type, url, method] of all) decide({ url, from: PAGE, type, method })
console.log(`${all.length - failed} of ${all.length} right; lists loaded in ${loading.toFixed(0)} ms, ${((performance.now() - t) / 20 / all.length).toFixed(3)} ms per request`)
process.exit(failed ? 1 : 0)

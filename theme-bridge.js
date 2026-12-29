// Makes a store theme colour the whole app, not just the parts its own CSS touches.
// The Spicetify CLI rewrites Spotify's stylesheet so its colours read --spice-*; the web player can't be patched
// like that, so this maps Spotify's own colour variables (Encore) onto the active scheme instead.
// No Electron in here: plain functions from a color.ini scheme to colours and CSS.

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i
const norm = v => {
  const m = HEX.exec(String(v ?? '').trim())
  return m ? '#' + (m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1]).toLowerCase() : null
}
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
// amount 0 = a, 1 = b
const mix = (a, b, amount) => {
  const B = rgb(b)
  return '#' + rgb(a).map((v, i) => Math.round(v + (B[i] - v) * amount).toString(16).padStart(2, '0')).join('')
}
const luminance = hex => {
  const [r, g, b] = rgb(hex).map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
// Readable text on a coloured surface: the theme's own colours if they work, else black or white
const textOn = (bg, ...own) =>
  own.find(c => contrast(bg, c) >= 4.5) || (contrast(bg, '#000000') >= contrast(bg, '#ffffff') ? '#000000' : '#ffffff')

// Every colour the app needs, or null when the scheme has no usable main + text
function palette(scheme) {
  const s = {}
  for (const [k, v] of Object.entries(scheme || {})) { const h = norm(v); if (h) s[k] = h }
  const { main, text } = s
  if (!main || !text) return null
  const accent = s.button || s.accent || s['button-active'] || s['accent-active'] || text // some themes ("text") name it accent
  // many schemes repeat main here, which would make buttons and the search box invisible
  const own = s['main-elevated']
  const elevated = own && contrast(own, main) >= 1.08 ? own : mix(main, text, 0.08)
  return {
    main, text, elevated, accent,
    subtext: s.subtext || mix(text, main, 0.3),
    frame: s.sidebar || main, // around the panels, and the top bar
    highlight: mix(main, text, 0.12),
    elevatedHighlight: mix(elevated, text, 0.1),
    press: mix(main, text, 0.05),
    border: mix(main, text, 0.2),
    muted: mix(main, text, 0.5),
    accentHover: mix(accent, text, 0.18),
    accentPress: mix(accent, main, 0.18),
    onAccent: textOn(accent, main, text),
    light: luminance(main) > luminance(text)
  }
}

// Keys a scheme leaves out, derived from the ones it has (the CLI also fills every key)
function fillScheme(scheme) {
  const p = palette(scheme)
  if (!p) return scheme || {}
  return {
    subtext: p.subtext, sidebar: p.main, player: p.main, card: p.elevated, 'main-elevated': p.elevated,
    highlight: p.highlight, 'highlight-elevated': p.elevatedHighlight, shadow: '#000000', 'selected-row': p.text,
    button: p.accent, 'button-active': p.accent, 'button-disabled': p.muted, 'tab-active': p.highlight,
    notification: '#4687d6', 'notification-error': '#e22134', misc: p.muted,
    ...scheme
  }
}

// Injected before the theme, with the same selectors Spotify uses, so the theme's own rules still win
function bridgeCss(p) {
  if (!p) return ''
  const block = (sel, vars) => `${sel}{${Object.entries(vars).map(([k, v]) => `--${k}:${v}`).join(';')}}\n`
  const alpha = (hex, a) => `rgba(${rgb(hex).join(',')},${a})`
  const solid = (bg, hover, press, fg) => ({
    'background-base': bg, 'background-highlight': hover, 'background-press': press,
    'background-elevated-base': bg, 'background-elevated-highlight': hover, 'background-elevated-press': press,
    'background-tinted-base': bg, 'background-tinted-highlight': hover, 'background-tinted-press': press,
    'text-base': fg, 'text-subdued': fg, 'text-bright-accent': fg,
    'essential-base': fg, 'essential-subdued': fg, 'essential-bright-accent': fg,
    'decorative-base': fg, 'decorative-subdued': press
  })
  return '/* spicytop theme bridge */\n' +
    block('.encore-dark-theme,.encore-dark-theme .encore-base-set', {
      'background-base': p.main, 'background-highlight': p.highlight, 'background-press': p.press,
      'background-elevated-base': p.elevated, 'background-elevated-highlight': p.elevatedHighlight, 'background-elevated-press': p.press,
      'background-tinted-base': alpha(p.text, 0.1), 'background-tinted-highlight': alpha(p.text, 0.14), 'background-tinted-press': alpha(p.text, 0.21),
      'text-base': p.text, 'text-subdued': p.subtext, 'text-bright-accent': p.accent, 'text-positive': p.accent,
      'essential-base': p.text, 'essential-subdued': p.muted, 'essential-bright-accent': p.accent, 'essential-positive': p.accent,
      'decorative-base': p.text, 'decorative-subdued': p.border
    }) +
    block('.encore-dark-theme .encore-bright-accent-set', solid(p.accent, p.accentHover, p.accentPress, p.onAccent)) +
    // selected chips and the white play buttons
    block('.encore-dark-theme .encore-inverted-light-set,.encore-dark-theme .encore-inverted-set',
      solid(p.text, mix(p.text, p.main, 0.1), mix(p.text, p.main, 0.2), p.main)) +
    // Add / Mix / Edit pills, which assume a dark page behind them
    block('.contentSpacing .encore-over-media-set[class*="button-primary__inner"]', solid(p.elevated, p.elevatedHighlight, p.press, p.text)) +
    // Playlist, album and artist titles sit on the cover's colour, whatever the theme: keep them white
    block('[data-testid="entity-header"]', { 'text-base': '#fff', 'text-subdued': 'rgba(255,255,255,.8)' }) +
    // Colours Spotify hard-codes instead of using its variables. Matched by structure: its class names change per build.
    // Name each part: the frame also holds invisible full-size layers that would hide the page if painted.
    `html{background-color:${p.main};color-scheme:${p.light ? 'light' : 'dark'}}
[data-testid="root"]>div:has(>#global-nav-bar),#global-nav-bar,#Desktop_LeftSidebar_Id{background-color:${p.frame}}
[data-testid="root"]>div:has(>#global-nav-bar)>:has(>[data-testid="now-playing-bar"]){background-color:${p.frame}}
.footer{background-color:${p.main}}
a:not([data-encore-id], .button-styled-link),#global-nav-bar button:is([data-testid="home-button"],[data-testid="browse-button"],[aria-label="spicytop store"]){color:var(--text-base)}
[data-testid="now-playing-bar"]{--toggle-button-color:${p.subtext}}
body,[data-testid="root"],#main-view,main{color:var(--text-subdued)}
#main-view{--sort-box-text-color:${p.subtext}}
[data-testid="internal-track-link"] .encore-internal-color-text-base,.playlistRecommenderContainer>div{color:var(--text-base)}
:is([data-testid="npv-artist-bio-button"],:has(>[data-testid="npv-artist-bio-button"])):not(:has([data-testid="npv-artist-bio-avatar"])) h2,a>[style*="background-color"]{color:#fff}
#Desktop_PanelContainer_Id>div::after{box-shadow:0 0 0 8px ${p.frame}}
[data-testid="progress-bar"]{--fg-color:${p.text};--is-active-fg-color:${p.accent};--mg-color:${alpha(p.text, 0.45)};--bg-color:${alpha(p.text, 0.25)}}
[style*="background-color"]:has(~[data-testid="home-page"]){background-image:linear-gradient(${alpha(p.main, p.light ? 0.88 : 0.6)},${p.main})}
:has(>div>[data-testid="carousel-previous-button"])::before{background-image:linear-gradient(90deg,${alpha(p.main, 0.7)},${alpha(p.main, 0)})}
:has(>div>[data-testid="carousel-next-button"])::after{background-image:linear-gradient(-90deg,${alpha(p.main, 0.7)},${alpha(p.main, 0)})}
${p.light ? '[data-testid="entity-header"] [data-encore-id="text"]{text-shadow:0 0 16px rgba(0,0,0,.5)}' : '' /* white titles, also where a theme drops the cover behind them */}
`
}

// Spicetify themes read colours from --spice-* vars generated from color.ini
function schemeVars(scheme) {
  let css = ':root{'
  for (const [k, v] of Object.entries(scheme || {})) {
    const hex = v.replace(/^#/, '')
    if (!/^[\w-]+$/.test(k) || !/^([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) continue
    const full = hex.length === 3 ? hex.replace(/./g, '$&$&') : hex
    const rgb = [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16)).join(',')
    css += `--spice-${k}:#${hex};--spice-rgb-${k}:${rgb};`
  }
  return css + '}\n'
}

module.exports = { palette, fillScheme, bridgeCss, schemeVars, contrast }

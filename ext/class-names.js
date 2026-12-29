// Scripts also look for Spicetify's class names, so document.querySelector('.main-nowPlayingBar-container') and the like go
// through the same translation as theme CSS. Selectors without such a name (all of Spotify's own) are passed on untouched.
// Runs in the Spotify page; gets spicetify-css.js, with the names loaded.
module.exports = ({ readable, selector }) => {
  const seen = new Map()
  const tr = s => {
    if (typeof s !== 'string' || !s.includes('-') || !s.includes('.')) return s
    if (!seen.has(s)) {
      if (seen.size > 2000) seen.clear()
      seen.set(s, readable(s) ? selector(s) : s)
    }
    return seen.get(s)
  }
  for (const [proto, methods] of [[Document.prototype, ['querySelector', 'querySelectorAll']], [DocumentFragment.prototype, ['querySelector', 'querySelectorAll']], [Element.prototype, ['querySelector', 'querySelectorAll', 'closest', 'matches']]]) {
    for (const m of methods) {
      const orig = proto[m]
      proto[m] = function (s) { return orig.call(this, tr(s)) }
    }
  }
}

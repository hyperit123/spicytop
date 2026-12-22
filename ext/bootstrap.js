// Runs in the Spotify page right after Spicetify's wrapper (vendor/spicetifyWrapper.js).
// On desktop, the Spicetify CLI patches Spotify's minified code to hand the wrapper its `_platform` and player.
// The web player isn't patched, so find the same objects at runtime instead (React context value).
;(() => {
  if (window.__spictfyBoot) return
  window.__spictfyBoot = true
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  const S = window.Spicetify
  S.Config = { version: '0.0.0-spicytop', check_spicetify_update: false, extensions: [], custom_apps: [] }

  const isPlatform = v => v && typeof v === 'object' && typeof v.version === 'string' && v.operatingSystem && typeof v.getRegistry === 'function'

  function findPlatform() {
    const root = document.getElementById('main') || document.body
    const key = Object.keys(root).find(k => k.startsWith('__reactContainer') || k.startsWith('_reactRootContainer'))
    if (!key) return null
    const top = root[key]
    const stack = [top.current || (top._internalRoot && top._internalRoot.current) || top]
    const seen = new Set()
    let visited = 0
    while (stack.length && visited < 400000) {
      const f = stack.pop()
      visited++
      if (!f || seen.has(f)) continue
      seen.add(f)
      const v = f.memoizedProps && f.memoizedProps.value
      if (isPlatform(v)) return v
      if (f.sibling) stack.push(f.sibling)
      if (f.child) stack.push(f.child)
    }
    return null
  }

  // Pieces the desktop client provides through Spicetify's patches that the web player doesn't have
  function shims() {
    if (!S.showNotification) {
      S.showNotification = (message, isError = false, msTimeout = 3000) => {
        const box = document.createElement('div')
        box.textContent = String(message)
        box.style.cssText = 'position:fixed;left:50%;bottom:110px;transform:translateX(-50%);z-index:2147483647;max-width:60vw;padding:12px 20px;border-radius:8px;font:600 14px/1.3 system-ui,sans-serif;pointer-events:none;color:#fff;background:' + (isError ? '#c0392b' : '#2a2a2a') + ';box-shadow:0 4px 16px rgba(0,0,0,.5)'
        document.body.appendChild(box)
        setTimeout(() => box.remove(), msTimeout)
      }
    }
    if (!S.CosmosAsync) {
      // No sp:// Cosmos on the web: https only, Spotify hosts get the user's token, everything else is a plain fetch
      const request = method => async (url, body, headers) => {
        const u = new URL(url)
        if (u.protocol !== 'https:') throw new Error('CosmosAsync: ' + u.protocol + ' endpoints are not available in spicytop')
        const spotify = /(^|\.)spotify\.com$/.test(u.hostname)
        const opts = { method: method.toUpperCase(), headers: { 'Content-Type': 'application/json', ...(headers || {}) } }
        if (spotify) opts.headers.Authorization = 'Bearer ' + S.Platform.AuthorizationAPI.getState().token.accessToken
        let target = url
        if (body != null) {
          if (method === 'get') target += (u.search ? '&' : '?') + new URLSearchParams(body).toString()
          else opts.body = typeof body === 'object' ? JSON.stringify(body) : body
        }
        const res = await fetch(target, opts)
        if (!res.ok) return { code: res.status, error: res.statusText, message: 'Failed to fetch', stack: undefined }
        const t = await res.text()
        try { return JSON.parse(t) } catch { return t }
      }
      Object.defineProperty(S, 'CosmosAsync', {
        configurable: true,
        value: { get: request('get'), post: request('post'), put: request('put'), patch: request('patch'), del: request('delete'), resolve: (m, url, body) => request(String(m).toLowerCase() === 'delete' ? 'delete' : String(m).toLowerCase())(url, body) }
      })
    }
  }

  ;(async () => {
    let platform = null
    for (let i = 0; i < 240 && !platform; i++) {
      platform = findPlatform()
      if (!platform) await sleep(500)
    }
    if (!platform) { console.error('[spictfy] Spotify platform object not found'); return }
    S._platform = platform
    // wrapper's platform.js copies the getX() results onto Spicetify.Platform (PlayerAPI, Registry, ...)
    for (let i = 0; i < 200 && !(S.Platform && S.Platform.PlayerAPI); i++) await sleep(50)
    if (!S.Player.origin) S.Player.origin = S.Platform.PlayerAPI
    shims()
    window.__spictfyPlatformReady = true
    console.log('[spictfy] Spicetify API ready, Spotify', platform.version)
  })()
})()

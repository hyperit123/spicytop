// Store UI. Everything from the catalog is remote data: only ever set via textContent / attributes, never innerHTML.
const api = window.spictfy
const $ = s => document.querySelector(s)

const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue
    if (k === 'class') n.className = v
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v)
    else n.setAttribute(k, v)
  }
  n.append(...kids.flat().filter(k => k != null && k !== false))
  return n
}

let tab = 'themes'
let st = { theme: null, snippets: [], custom: [], extensions: [] }
const data = { themes: [], snippets: [], extensions: [] }
const loaded = { themes: false, snippets: false, extensions: false }
const next = { themes: 1, extensions: 1 } // next catalog page per tab, null when exhausted
let busy = null // id of the item being installed/removed
let editing = null // id of the custom snippet in the form, null when adding a new one
let armed = null // what was clicked once and needs a second click: a custom snippet's Delete, Trust & install, a theme's scripts

const msg = (text, info = false) => {
  const m = $('#msg')
  m.textContent = text || ''
  m.className = info ? 'info' : ''
}

async function call(p) {
  const r = await p
  if (!r.ok) throw new Error(r.error)
  return r.data
}

// Run a state-changing call; returns whether it worked
async function act(id, fn) {
  busy = id
  msg('')
  render()
  let ok = true
  try {
    st = await call(fn())
  } catch (e) {
    msg(e.message)
    ok = false
  }
  busy = null
  render()
  return ok
}

async function loadMore() {
  msg('')
  $('#more').disabled = true
  try {
    if (tab === 'themes' || tab === 'extensions') {
      const r = await call(tab === 'themes' ? api.themes(next.themes) : api.extensions(next.extensions))
      data[tab].push(...r.items.filter(i => !data[tab].some(t => t.id === i.id)))
      next[tab] = r.next
      loaded[tab] = true
    } else {
      data.snippets = await call(api.snippets())
      loaded.snippets = true
    }
  } catch (e) {
    msg(e.message)
  }
  $('#more').disabled = false
  render()
}

function themeCard(t) {
  const active = st.theme && st.theme.id === t.id
  return el('article', { class: 'card' + (active ? ' active' : '') },
    t.preview ? el('img', { src: t.preview, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : el('div', { class: 'noimg' }, 'No preview'),
    el('div', { class: 'body' },
      el('h3', {}, t.name),
      el('p', { class: 'meta' }, `${t.authors.join(', ')} · ★ ${t.stars}${t.scripts ? ' · has a script' : ''}`),
      el('p', { class: 'desc' }, t.description),
      el('div', { class: 'actions' },
        active
          ? el('button', { class: 'btn danger', onclick: () => act(t.id, () => api.removeTheme()) }, 'Remove')
          : el('button', { class: 'btn primary', disabled: busy ? '' : null, onclick: () => act(t.id, () => api.installTheme(t.id)) }, busy === t.id ? 'Installing…' : 'Install'),
        el('button', { class: 'btn', onclick: () => api.openRepo(t.id) }, 'GitHub'))))
}

function snippetCard(s) {
  const on = st.snippets.includes(s.id)
  return el('article', { class: 'card' + (on ? ' active' : '') },
    s.preview ? el('img', { src: s.preview, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null,
    el('div', { class: 'body' },
      el('h3', {}, s.title),
      el('p', { class: 'desc' }, s.description),
      el('details', {}, el('summary', {}, 'CSS'), el('pre', {}, s.code)),
      el('div', { class: 'actions' },
        el('button', { class: 'btn ' + (on ? 'danger' : 'primary'), disabled: busy ? '' : null, onclick: () => act(s.id, () => api.setSnippet(s.id, !on)) },
          busy === s.id ? 'Working…' : on ? 'Remove' : 'Add'))))
}

function extensionCard(x) {
  const have = st.extensions.find(e => e.id === x.id)
  const armedHere = armed === x.id
  return el('article', { class: 'card' + (have && have.enabled ? ' active' : '') },
    x.preview ? el('img', { src: x.preview, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : el('div', { class: 'noimg' }, 'No preview'),
    el('div', { class: 'body' },
      el('h3', {}, x.name),
      el('p', { class: 'meta' }, `${x.authors.join(', ')} · ★ ${x.stars}${have ? (have.enabled ? ' · On' : ' · Off') : ''}`),
      el('p', { class: 'desc' }, x.description),
      el('div', { class: 'actions' },
        have
          ? [el('button', { class: 'btn' + (have.enabled ? '' : ' primary'), disabled: busy ? '' : null, onclick: () => act(x.id, () => api.setExtension(x.id, !have.enabled)) }, busy === x.id ? 'Working…' : have.enabled ? 'Turn off' : 'Turn on'),
             el('button', { class: 'btn danger', disabled: busy ? '' : null, onclick: () => act(x.id, () => api.removeExtension(x.id)) }, 'Remove')]
          : el('button', {
              class: 'btn primary',
              disabled: busy ? '' : null,
              onclick: async () => {
                if (!armedHere) { armed = x.id; render(); return } // second click = "I trust this author"
                armed = null
                await act(x.id, () => api.installExtension(x.id))
              }
            }, busy === x.id ? 'Installing…' : armedHere ? 'Trust & install' : 'Install'),
        el('button', { class: 'btn', onclick: () => api.openRepo(x.id) }, 'GitHub'))))
}

function customCard(c) {
  const isArmed = armed === c.id
  return el('article', { class: 'card' + (c.enabled ? ' active' : '') },
    el('div', { class: 'body' },
      el('h3', {}, c.title),
      el('p', { class: 'meta' }, c.enabled ? 'On' : 'Off'),
      el('details', {}, el('summary', {}, 'CSS'), el('pre', {}, c.code || '(empty)')),
      el('div', { class: 'actions' },
        el('button', { class: 'btn ' + (c.enabled ? '' : 'primary'), disabled: busy ? '' : null, onclick: () => act(c.id, () => api.setCustom(c.id, !c.enabled)) }, c.enabled ? 'Turn off' : 'Turn on'),
        el('button', { class: 'btn', onclick: () => startEdit(c) }, 'Edit'),
        el('button', {
          class: 'btn danger',
          onclick: async () => {
            if (!isArmed) { armed = c.id; render(); return }
            armed = null
            if (editing === c.id) resetForm()
            await act(c.id, () => api.deleteCustom(c.id))
          }
        }, isArmed ? 'Sure?' : 'Delete'))))
}

function startEdit(c) {
  editing = c.id
  $('#c-title').value = c.title
  $('#c-code').value = c.code
  $('#c-save').textContent = 'Save changes'
  $('#c-cancel').hidden = false
  $('#c-code').focus()
}

function resetForm() {
  editing = null
  $('#c-title').value = ''
  $('#c-code').value = ''
  $('#c-save').textContent = 'Add snippet'
  $('#c-cancel').hidden = true
}

async function saveCustom() {
  const code = $('#c-code').value
  if (!code.trim()) { msg('Write some CSS first.'); return }
  if (await act('save', () => api.saveCustom({ id: editing, title: $('#c-title').value, code }))) resetForm()
}

// What's on: the theme with its colour scheme, its own script and the number of snippets.
// A theme's JavaScript is off until the user says they trust it, like an extension.
function renderActive() {
  const box = $('#active')
  const t = st.theme
  const on = st.snippets.length + st.custom.filter(c => c.enabled).length
  const snippets = on ? `${on} ${on === 1 ? 'snippet' : 'snippets'} on` : null
  if (!t) {
    box.replaceChildren(el('div', { class: 'what' }, el('b', {}, 'No theme'), el('span', {}, snippets || 'Pick one below')))
    return
  }
  const script = (t.scripts || []).length > 0
  const asking = script && !t.scriptsOn && armed === 'theme-scripts'
  const flip = async () => {
    if (!t.scriptsOn && !asking) { armed = 'theme-scripts'; render(); return }
    armed = null
    await act('theme-scripts', () => api.setThemeScripts(!t.scriptsOn))
  }
  const status = [script && (t.scriptsOn ? 'Script on' : 'Script off'), snippets].filter(Boolean).join(' · ')
  box.replaceChildren(...[
    el('div', { class: 'what' }, el('b', { title: t.name }, t.name), el('span', {}, status || 'Active theme')),
    el('div', { class: 'do' },
      t.schemes.length > 1 && el('select', { 'aria-label': 'Colour scheme', title: 'Colour scheme', onchange: e => act(null, () => api.setScheme(e.target.value)) },
        ...t.schemes.map(n => el('option', { value: n, selected: n === t.scheme ? '' : null }, n))),
      script && !asking && el('button', { class: 'btn', disabled: busy ? '' : null, onclick: flip, title: t.scriptsOn ? null : 'If something looks off without it, turn it on' },
        busy === 'theme-scripts' ? 'Working…' : t.scriptsOn ? 'Turn script off' : 'Turn script on'),
      el('button', { class: 'btn danger', onclick: () => act(null, () => api.removeTheme()) }, 'Remove')),
    asking && el('div', { class: 'ask' },
      el('span', {}, "This runs the author's code in your Spotify session, with access to your account. Spotify reloads and playback stops."),
      el('button', { class: 'btn primary', onclick: flip }, 'Trust & run'),
      el('button', { class: 'btn', onclick: () => { armed = null; render() } }, 'Cancel'))
  ].filter(Boolean))
}

// The active theme's colours, or none for the defaults in style.css
function paint() {
  const c = st.colors || {}
  const root = document.documentElement.style
  for (const k of ['main', 'text', 'subtext', 'elevated', 'elevatedHighlight', 'border', 'muted', 'accent', 'accentHover', 'onAccent']) {
    if (c[k]) root.setProperty(`--${k}`, c[k])
    else root.removeProperty(`--${k}`)
  }
  root.colorScheme = c.light ? 'light' : 'dark'
}

function render() {
  paint()
  for (const b of document.querySelectorAll('nav button')) b.classList.toggle('on', b.dataset.tab === tab)
  renderActive()
  $('#custom-form').hidden = tab !== 'custom'
  $('#ext-warn').hidden = tab !== 'extensions'
  const q = $('#q').value.trim().toLowerCase()
  const pool = tab === 'custom' ? st.custom : data[tab]
  const items = pool.filter(i => !q || [i.name || i.title, i.description, i.code, ...(i.authors || [])].join(' ').toLowerCase().includes(q))
  const card = { themes: themeCard, snippets: snippetCard, custom: customCard, extensions: extensionCard }[tab]
  const cards = items.map(card)
  if (tab === 'custom' && !cards.length) cards.push(el('p', { class: 'empty' }, st.custom.length ? 'No match.' : 'No custom snippets yet. Write one above.'))
  $('#grid').replaceChildren(...cards)
  const more = $('#more')
  more.hidden = tab === 'custom' || (tab === 'snippets' ? loaded.snippets : next[tab] == null)
  more.textContent = loaded[tab] ? 'Load more' : `Load ${tab}`
}

// The strip at the top: what the updater is doing. Quiet about background checks that found nothing or failed.
function renderUpdate(u) {
  const busy = ['checking', 'downloading', 'installing'].includes(u.status)
  $('#version').textContent = `spicytop ${u.version}`
  $('#updates').disabled = busy
  $('#auto-update').checked = u.automatic
  $('#auto-update').parentElement.hidden = ['source', 'other'].includes(u.kind) // these can't update themselves

  const button = (label, fn, primary) => el('button', { class: primary ? 'btn primary' : 'btn', onclick: () => fn() }, label)
  const page = primary => button('Open the download page', api.openReleases, primary)
  const ready = u.kind === 'deb' ? ' Your system will ask for your password.' : ''
  const show = {
    checking: () => u.asked && ['Checking for updates…'],
    up_to_date: () => u.asked && [`You have the newest version (${u.version}).`],
    available: () => u.kind === 'source' ? [`spicytop ${u.latest} is out. This copy runs from its source folder, so update it with "git pull".`, page()]
      : u.kind === 'other' ? [`spicytop ${u.latest} is out.`, page(true)]
      : [`spicytop ${u.latest} is out.`, button('Download and restart', api.installUpdate, true), page()],
    downloading: () => [`Downloading spicytop ${u.latest}: ${Math.floor(u.progress * 100)}%`, el('progress', { max: 1, value: u.progress })],
    ready: () => [`spicytop ${u.latest} is ready. Restarting stops the music.${ready}`, button('Restart to update', api.installUpdate, true)],
    installing: () => [`Installing spicytop ${u.latest}…`],
    error: () => u.asked && [u.latest ? `Couldn't update to spicytop ${u.latest}: ${u.error}` : `Couldn't check for updates: ${u.error}`, button('Try again', api.checkUpdates), page()]
  }[u.status]?.()
  const box = $('#update')
  box.hidden = !show
  box.className = u.status === 'error' ? 'bad' : ''
  if (show) box.replaceChildren(el('span', {}, show[0]), ...show.slice(1))
}

function renderBlocker({ on, available }) {
  $('#blocker').checked = on
  $('#blocker').parentElement.hidden = !available
}

for (const b of document.querySelectorAll('nav button')) {
  b.addEventListener('click', () => {
    tab = b.dataset.tab
    armed = null
    msg('')
    render()
    if (tab !== 'custom' && !loaded[tab]) loadMore()
  })
}
$('#q').addEventListener('input', render)
$('#more').addEventListener('click', loadMore)
$('#close').addEventListener('click', () => api.close())
$('#c-save').addEventListener('click', saveCustom)
$('#updates').addEventListener('click', () => { api.checkUpdates(); scrollTo(0, 0) }) // the answer shows at the top
$('#auto-update').addEventListener('change', e => api.setAutoUpdate(e.target.checked))
$('#blocker').addEventListener('change', e => call(api.setBlocker(e.target.checked)).then(renderBlocker, err => msg(err.message)))
api.onUpdate(renderUpdate)
$('#c-cancel').addEventListener('click', resetForm)
$('#c-code').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveCustom() } })

// Esc: first press leaves a text field, next one closes the store
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return
  const t = e.target
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) t.blur()
  else api.close()
})

;(async () => {
  try {
    st = await call(api.state())
    renderUpdate(await call(api.updateState()))
    renderBlocker(await call(api.blocker()))
  } catch (e) { msg(e.message) }
  render()
  loadMore()
})()

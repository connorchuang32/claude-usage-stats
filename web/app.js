'use strict'
// Everything here is drawn from one export of the local database (see engine/report.py).

const $ = s => document.querySelector(s)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const sum = (list, f) => list.reduce((n, x) => n + f(x), 0)
const by = (rows, key, value) => {
  const out = new Map()
  for (const r of rows) out.set(key(r), (out.get(key(r)) || 0) + value(r))
  return [...out].sort((a, b) => b[1] - a[1])
}

// Columns of an exported row.
const [Q, SES, PRO, MOD, AGENT, REPLIES, INP, OUT, READ, W5, W1, COST, EXTRA] = Array(13).keys()

const PAGES = { limits: 'Limits', projects: 'Projects', models: 'Models', sessions: 'Sessions', history: 'History', wrapped: 'Wrapped' }
const RANGES = [['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['all', 'All']]
const START = { page: 'limits', days: '30', by: 'cost', off: '', project: '', model: '', session: '', day: '', limit: '', user: '' }
const RAMP = ['#cfe2d8', '#9bc5b1', '#5ba185', '#1f7a58', '#0b4632']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

let D = null
let S = { ...START }
let menu = false, find = '', sort = 'v', shown = 60, showCost = false, copied = false

// ---- Words and numbers ----
const short = n => n >= 999.5e6 ? (n / 1e9).toFixed(1) + 'b' : n >= 999500 ? (n / 1e6).toFixed(1) + 'm' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(Math.round(n))
const usd = n => n === 0 ? '$0' : n >= 99.5 ? '$' + Math.round(n).toLocaleString('en-US') : n >= 9.995 ? '$' + n.toFixed(0) : n > 0 && n < 0.005 ? 'under $0.01' : '$' + n.toFixed(2)
const show = n => S.by === 'cost' ? usd(n) : short(n)
const pct = n => n === 0 ? '0%' : n > 0 && n < 0.05 ? 'under 0.1%' : n < 9.95 ? n.toFixed(1) + '%' : Math.round(n) + '%'
const plural = (n, one) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`
const pad = n => String(n).padStart(2, '0')
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const date = s => { const [y, m, d] = s.split('-'); return new Date(+y, m - 1, +d) }
const at = ts => new Date(ts * 1000)
const add = (s, n) => { const d = date(s); d.setDate(d.getDate() + n); return iso(d) }
const day = s => `${MONTHS[date(s).getMonth()]} ${date(s).getDate()}`
const hour = h => (h % 12 || 12) + (h % 24 < 12 ? ' AM' : ' PM')
const time = ts => { const d = at(ts); return (d.getHours() % 12 || 12) + (d.getMinutes() ? ':' + pad(d.getMinutes()) : '') + (d.getHours() < 12 ? ' AM' : ' PM') }
const when = ts => iso(at(ts)) === today() ? time(ts) : `${DAYS[at(ts).getDay()]} ${time(ts)}`
const today = () => iso(new Date())
const modelName = id => {
  const m = /^claude-([a-z]+)-([\d-]+?)(?:-\d{8})?(\[.*\])?$/.exec(id)
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2].replace('-', '.')}` : id
}
const limitName = k => k === 'five_hour' ? '5-hour limit' : k === 'seven_day' ? 'Weekly limit' : `${k.split(':')[1].replace(/^./, c => c.toUpperCase())} weekly limit`
const projectName = i => i < 0 ? 'Not on this Mac' : D.projects[i].name
const title = i => i < 0 ? 'Scripted runs' : D.sessions[i].title || 'Untitled session'
const priced = () => `Estimate at Anthropic's API prices, checked ${day(D.prices.checked)}. A Claude plan does not bill this.`

// ---- Picking rows ----
const value = r => S.by === 'cost' ? r[COST] : r[INP] + r[OUT] + r[READ] + r[W5] + r[W1]
const off = () => new Set(S.off ? S.off.split(',') : [])
const allowed = () => { const no = off(); return no.size ? D.rows.filter(r => !no.has(D.models[r[MOD]].id)) : D.rows }
const since = days => days === 'all' ? D.first : add(today(), 1 - days)
const span = (from, to) => { const out = []; for (let d = from; d <= to; d = add(d, 1)) out.push(d); return out }

function prepare(d) {
  const days = new Map()
  for (const r of d.rows) {
    const h = Math.floor(r[Q] / 4)
    if (!days.has(h)) days.set(h, iso(at(h * 3600)))
    r.day = days.get(h)
  }
  d.first = d.rows.length ? d.rows[0].day : today()
  return d
}

// ---- Pieces ----
const set = patch => `data-set="${esc(JSON.stringify(patch))}"`
const tip = (head, rows = []) => `data-tip="${esc(`<b>${esc(head)}</b>` + rows.map(([k, v]) => `<div><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join(''))}"`
const seg = (name, options) => `<div class="seg">${options.map(([v, label]) => `<button ${set({ [name]: v })} aria-pressed="${S[name] === v}">${esc(label)}</button>`).join('')}</div>`
const stats = list => `<div class="stats">${list.map(([k, v, t]) => `<div ${t ? tip(t) : ''}><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>`
const track = share => `<span class="track"><i style="width:${Math.max(0.5, share * 100)}%"></i></span>`
const use = (name, text, share, patch, on, t = '') => patch
  ? `<button class="use" ${set(patch)} aria-pressed="${on}" ${t}><span class="cut">${esc(name)}</span><span class="num">${text}</span>${track(share)}</button>`
  : `<div class="use" ${t}><span class="cut">${esc(name)}</span><span class="num">${text}</span>${track(share)}</div>`
const total = () => S.by === 'cost' ? 'Cost at API prices' : 'Tokens'

function tools({ range = true, search = false } = {}) {
  const no = off()
  const used = by(D.rows, r => r[MOD], r => r[COST]).map(([m]) => D.models[m].id)
  const on = used.filter(m => !no.has(m)).length
  return `<div class="tools">${range ? seg('days', RANGES) : ''}${seg('by', [['cost', 'Cost'], ['tokens', 'Tokens']])}
    <div class="pick"><button data-menu aria-expanded="${menu}">${on === used.length ? 'All models' : `${on} of ${plural(used.length, 'model')}`}</button>
    ${menu ? `<div class="menu">${used.map(m => `<label><input type="checkbox" data-model="${esc(m)}" ${no.has(m) ? '' : 'checked'}>${esc(modelName(m))}</label>`).join('')}</div>` : ''}</div>
    ${search ? `<input class="find" type="search" placeholder="Search sessions" aria-label="Search sessions" value="${esc(find)}">` : ''}</div>`
}

const charts = []
const chart = (height, draw) => { charts.push(draw); return `<div class="chart" data-chart="${charts.length - 1}" style="height:${height}px"></div>` }
const cap = (x, y, w, h, r = 3) => { r = Math.min(r, h, w / 2); return `M${x} ${y + h}V${y + r}q0-${r} ${r}-${r}h${w - 2 * r}q${r} 0 ${r} ${r}V${y + h}z` }

/** Bars per day, or per week past 120 days. `pick` fills the chosen part of each bar. */
function bars(rows, from, pick, height, average) {
  return chart(height, w => {
    let slots = span(from, today()).map(d => [d, d])
    const weekly = slots.length > 120
    if (weekly) {
      const all = slots.map(s => s[0]), from7 = []
      for (let i = all.length - 1; i >= 0; i -= 7) from7.unshift([all[Math.max(0, i - 6)], all[i]])
      slots = from7
    }
    const place = new Map()
    slots.forEach(([a, b], i) => span(a, b).forEach(d => place.set(d, i)))
    const whole = slots.map(() => 0), part = slots.map(() => 0), who = slots.map(() => new Map())
    for (const r of rows) {
      const i = place.get(r.day)
      if (i === undefined) continue
      whole[i] += value(r)
      if (pick && pick(r)) part[i] += value(r)
      who[i].set(r[PRO], (who[i].get(r[PRO]) || 0) + value(r))
    }
    const max = Math.max(...whole) || 1, left = 52, base = height - 22, tall = base - 12
    const step = (w - left) / slots.length, wide = Math.max(1, Math.min(step - 2, 30))
    const y = v => base - v / max * tall
    let out = [1, 0.5].map(f => `<path d="M${left} ${y(max * f)}H${w}" stroke="#14201b" stroke-opacity=".13"/><text x="0" y="${y(max * f) + 4}">${show(max * f)}</text>`).join('')
    const every = Math.max(1, Math.ceil(66 / step))
    slots.forEach(([a, b], i) => {
      const x = left + i * step + (step - wide) / 2, top = [...who[i]].sort((p, q) => q[1] - p[1]).slice(0, 5)
      const head = `${a === b ? day(a) : `${day(a)} to ${day(b)}`}, ${show(whole[i])}`
      const lines = pick ? [['Selected', show(part[i])]] : top.map(([p, v]) => [projectName(p), show(v)])
      out += `<g ${weekly ? '' : set({ page: 'history', day: a })} ${tip(head, lines)}><rect x="${left + i * step}" width="${step}" height="${base}" fill="transparent"/>`
      if (whole[i] > 0) out += `<path class="lift" d="${cap(x, y(whole[i]), wide, base - y(whole[i]))}" fill="${pick ? '#d3dcd6' : '#14201b'}"/>`
      if (part[i] > 0) out += `<path class="lift" d="${cap(x, y(part[i]), wide, base - y(part[i]))}" fill="#0a7a55"/>`
      out += '</g>'
      if ((slots.length - 1 - i) % every === 0 && (i === slots.length - 1 || (slots.length - 1 - i) * step > 60)) out += `<text x="${Math.min(w - 20, Math.max(left + 18, x + wide / 2))}" y="${height - 3}" text-anchor="middle">${day(b)}</text>`
    })
    if (average && !weekly && slots.length >= 21) {
      const mean = whole.map((_, i) => i < 6 ? null : sum(whole.slice(i - 6, i + 1), v => v) / 7)
      const line = mean.map((v, i) => v === null ? '' : `${i === 6 ? 'M' : 'L'}${left + (i + 0.5) * step} ${y(v)}`).join('')
      out += `<path d="${line}" fill="none" stroke="#fff" stroke-width="5" stroke-linejoin="round" pointer-events="none"/><path d="${line}" fill="none" stroke="#0a7a55" stroke-width="2.5" stroke-linejoin="round" pointer-events="none"/><path d="M${w - 116} -10h18" stroke="#0a7a55" stroke-width="2.5"/><text x="${w}" y="-6" text-anchor="end">7-day average</text>`
    }
    return out
  })
}

/** Splits real cost across token types, using each model's prices as weights. */
function parts(rows) {
  const out = { 'Cache reads': 0, 'Cache writes': 0, Output: 0, Input: 0, 'Background calls': 0 }
  for (const r of rows) {
    if (S.by !== 'cost') {
      out['Cache reads'] += r[READ]; out['Cache writes'] += r[W5] + r[W1]; out.Output += r[OUT]; out.Input += r[INP]
      continue
    }
    const p = D.models[r[MOD]].rates
    if (!p) continue
    const raw = [r[INP] * p[0], r[OUT] * p[1], r[READ] * p[2], r[W5] * p[3] + r[W1] * p[4]]
    const scale = (r[COST] - r[EXTRA]) / (sum(raw, v => v) || 1)
    out.Input += raw[0] * scale; out.Output += raw[1] * scale; out['Cache reads'] += raw[2] * scale; out['Cache writes'] += raw[3] * scale
    out['Background calls'] += r[EXTRA]
  }
  return Object.entries(out).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
}
const PART_TIPS = {
  'Cache reads': 'Claude rereading the conversation so far. Grows with long sessions.',
  'Cache writes': 'New parts of the conversation, saved so they can be reread cheaply.',
  Output: 'What Claude wrote, thinking included.',
  Input: 'New text sent without the cache.',
  'Background calls': 'Safety checks, titles and summaries that Claude Code runs on its own.',
}
const costParts = rows => {
  const list = parts(rows), all = sum(list, p => p[1]) || 1
  return list.map(([k, v]) => use(k, `${show(v)}`, v / all, null, false, tip(PART_TIPS[k], [['Share', pct(v / all * 100)]]))).join('')
}

// ---- Limits ----
function limits() {
  if (!D.limits.length) return `<div class="big words">No limit reading yet</div><div class="say">Send a message in Claude Code with this mod on, and your limits show up here.</div>${recent()}`
  const L = D.limits.find(l => l.kind === S.limit) || D.limits.find(l => l.full_at) || D.limits.find(l => l.kind === 'seven_day') || D.limits[0]
  const users = by(L.curve, c => c[1], c => c[3])
  const chosen = users.find(([p]) => (p < 0 ? '-' : D.projects[p].path) === S.user)?.[0] ?? users[0]?.[0]
  const old = Date.now() / 1000 - L.ts > 1800 ? `, read ${when(L.ts)}` : ''
  const over = L.projected > 100
  const say = L.percent >= 100 ? `Resets <strong>${when(L.resets_at)}</strong>`
    : L.full_at && L.full_at < Date.now() / 1000 ? `Was on pace to run out <strong>${when(L.full_at)}</strong>, resets ${when(L.resets_at)}`
    : L.full_at ? `Runs out <strong>${when(L.full_at)}</strong> at this pace, resets ${when(L.resets_at)}`
      : L.projected ? `On pace for <strong>${L.projected}%</strong> by ${when(L.resets_at)}` : `Resets <strong>${when(L.resets_at)}</strong>`
  const draw = w => {
    const h = 300, b = h - 24, len = L.resets_at - L.starts_at, x = t => (t - L.starts_at) / len * w
    const most = 108, y = v => b - v / most * b, end = x(L.ts)
    let all = 0, one = 0, lineAll = `M0 ${b}`, lineOne = lineAll
    const seen = []
    for (const [ts, p, , v] of L.curve) {
      all += v
      if (p === chosen) one += v
      const to = Math.max(0, Math.min(x(ts + D.bucket), end))
      lineAll += `L${to} ${y(all)}`; lineOne += `L${to} ${y(one)}`
      seen.push([ts, all, one])
    }
    lineAll += `L${end} ${y(L.percent)}`; lineOne += `L${end} ${y(one)}`
    const week = len > 90000, ticks = week ? 7 : 5, gap = len / ticks
    let out = `<path d="M0 ${y(100)}H${w}" stroke="#14201b" stroke-opacity=".35"/><text x="${w}" y="${y(100) - 7}" text-anchor="end">Limit</text>
      <path d="${lineAll}L${end} ${b}z" fill="#dde5e0"/><path d="${lineOne}L${end} ${b}z" fill="#0a7a55"/><path d="${lineAll}" fill="none" stroke="#14201b" stroke-width="2.5" stroke-linejoin="round"/>`
    if (L.projected && L.percent < 100) out += `<path d="M${end} ${y(L.percent)}L${L.full_at ? `${x(L.full_at)} ${y(100)}` : `${w} ${y(L.projected)}`}" stroke="${over ? '#c2410c' : '#14201b'}" stroke-width="2.5" stroke-dasharray="1 7" stroke-linecap="round"/>`
    for (let i = 0; i < ticks; i++) { const t = L.starts_at + i * gap; out += `<text x="${x(t)}" y="${h - 2}">${week ? DAYS[at(t).getDay()].slice(0, 3) : time(t)}</text>` }
    const slots = week ? 84 : 20
    for (let i = 0; i < slots; i++) {
      const t = L.starts_at + len * (i + 1) / slots
      if (x(L.starts_at + len * i / slots) > end) break
      const s = seen.filter(p => p[0] < t).pop() || [0, 0, 0]
      out += `<rect x="${w * i / slots}" width="${w / slots}" height="${b}" fill="transparent" ${tip(`${pct(s[1])} used`, [...(chosen === undefined ? [] : [[projectName(chosen), pct(s[2])]]), ['By', when(Math.min(t, L.ts))]])}/>`
    }
    return out
  }
  const top = by(L.curve.filter(c => c[2] >= 0), c => c[2], c => c[3]).slice(0, 6)
  return `<div class="tools"><div class="seg">${D.limits.map(l => `<button ${set({ limit: l.kind, user: '' })} aria-pressed="${l === L}">${esc(limitName(l.kind))}</button>`).join('')}</div></div>
    ${L.expired ? `<div class="big words">Reset ${when(L.resets_at)}</div><div class="say">The next message you send in Claude Code brings a new reading.</div>` : `
    <div class="split"><div><div class="big">${Math.round(L.percent)}%</div><div class="say">${say}${old}</div>${chart(300, draw)}</div>
    <div><h2>What's using it</h2><div class="list">${users.map(([p, v]) => use(projectName(p), pct(v), v / users[0][1], { user: p < 0 ? '-' : D.projects[p].path }, p === chosen,
      p < 0 ? tip('The limit rose while nothing ran in Claude Code here. Claude on the web, on your phone or on another computer counts too.') : tip('Estimate: the limit’s climb, split by what each project cost'))).join('')}</div></div></div>`}
    ${recent(L.expired ? null : `<h2>Biggest sessions in this window</h2><div class="list">${top.map(([s, v]) => sessionRow(s, pct(v))).join('')}</div>`)}`
}

const sessionRow = (s, text) => `<button class="ses" ${set({ page: 'sessions', session: D.sessions[s].id, days: 'all' })}><span class="cut">${esc(title(s))}</span><span class="cut p">${esc(projectName(D.sessions[s].project))}</span><span class="num v">${text}</span></button>`

function recent(right) {
  const from = since(30), rows = D.rows.filter(r => r.day >= from)
  return `<div class="halves"><div><div class="head"><h2 ${tip(priced())}>${S.by === 'cost' ? 'Last 30 days at API prices' : 'Tokens in the last 30 days'}</h2><b>${show(sum(rows, value))}</b></div>${bars(rows, from, null, 200)}</div><div>${right || ''}</div></div>`
}

// ---- Projects and Models ----
function breakdown(kind) {
  const col = kind === 'project' ? PRO : MOD, key = i => kind === 'project' ? D.projects[i].path : D.models[i].id
  const name = i => kind === 'project' ? projectName(i) : modelName(D.models[i].id)
  const from = since(S.days), rows = allowed(), here = rows.filter(r => r.day >= from)
  const list = by(here, r => r[col], value).filter(([, v]) => v > 0)
  const chosen = list.find(([i]) => key(i) === S[kind])?.[0]
  const pick = chosen === undefined ? null : r => r[col] === chosen
  const mine = pick ? here.filter(pick) : here
  const all = sum(mine, value), cost = sum(mine, r => r[COST])
  const boxes = [[pick ? name(chosen) : total(), show(all), S.by === 'cost' ? priced() : 'Input, output, cache reads and cache writes']]
  if (S.days !== 'all') {
    const back = add(from, -S.days)
    if (back >= D.first) boxes.push([`${S.days} days before`, show(sum(rows.filter(r => r.day >= back && r.day < from && (!pick || pick(r))), value))])
  }
  const runs = sum(D.runs.filter(r => iso(at(r[0] * D.bucket)) >= from && (kind !== 'project' || !pick || r[1] === chosen)), r => r[2])
  boxes.push(['Sessions', String(new Set(mine.filter(r => r[SES] >= 0).map(r => r[SES])).size)])
  if (runs && (kind === 'project' || !pick)) boxes.push(['Scripted runs', runs.toLocaleString('en-US'), 'Single prompts sent in bulk by a script, kept out of the session count'])
  boxes.push(['Subagents', pct(sum(mine, r => r[AGENT] ? r[COST] : 0) / (cost || 1) * 100), 'Share of the cost spent by subagents'])
  const top = by(mine.filter(r => r[SES] >= 0), r => r[SES], value).slice(0, 8)
  return `${tools()}<div class="split"><div>${stats(boxes)}${bars(here, from, pick, 400, !pick)}</div>
    <div><h2>${kind === 'project' ? 'Projects' : 'Models'}</h2><div class="list" data-keep="list">${list.map(([i, v]) => use(name(i), show(v), v / list[0][1], { [kind]: i === chosen ? '' : key(i) }, i === chosen)).join('')}</div></div></div>
    <div class="halves"><div><h2>Biggest sessions</h2><div class="list">${top.map(([s, v]) => sessionRow(s, show(v))).join('')}</div></div>
    <div><h2>${S.by === 'cost' ? 'Where the cost goes' : 'Kinds of tokens'}</h2><div class="list">${costParts(mine)}</div></div></div>`
}

// ---- Sessions ----
function sessionList() {
  const from = since(S.days), words = find.toLowerCase().split(/\s+/).filter(Boolean)
  const got = new Map(by(allowed().filter(r => r[SES] >= 0 && r.day >= from), r => r[SES], value))
  let list = [...got].map(([i, v]) => ({ i, v, s: D.sessions[i] }))
  if (words.length) list = list.filter(({ i, s }) => { const text = `${title(i)} ${projectName(s.project)} ${s.branch || ''}`.toLowerCase(); return words.every(w => text.includes(w)) })
  const order = { v: (a, b) => b.v - a.v, last: (a, b) => b.s.last - a.s.last, prompts: (a, b) => b.s.prompts - a.s.prompts, title: (a, b) => title(a.i).localeCompare(title(b.i)), project: (a, b) => projectName(a.s.project).localeCompare(projectName(b.s.project)) || b.v - a.v }
  return list.sort(order[sort])
}

function sessions() {
  const list = sessionList(), chosen = D.sessions.findIndex(s => s.id === S.session)
  const open = chosen >= 0 ? chosen : list[0]?.i
  const col = (k, label, c = '') => `<button class="${c}" data-sort="${k}" aria-pressed="${sort === k}">${label}</button>`
  return `${tools({ search: true })}<div class="split keep"><div class="wide"><div class="sort">${col('title', 'Session')}${col('project', 'Project', 'p')}${col('prompts', 'Prompts', 'num drop')}${col('last', 'Last used', 'num')}${col('v', S.by === 'cost' ? 'Cost' : 'Tokens', 'num')}</div>
    <div id="rows">${sessionRows(list, open)}</div></div><div class="panel small">${open === undefined ? '' : sessionPanel(open)}</div></div>`
}
const sessionRows = (list, open) => (list.slice(0, shown).map(({ i, v, s }) => `<button class="ses" ${set({ session: s.id })} aria-pressed="${i === open}" style="margin:0 -10px;width:calc(100% + 20px)"><span class="cut">${esc(title(i))}</span><span class="cut p">${esc(projectName(s.project))}</span><span class="num drop">${s.prompts}</span><span class="num">${day(iso(at(s.last)))}</span><span class="num v">${show(v)}</span></button>`).join('')
  || '<div class="say">No sessions match</div>') + (list.length > shown ? `<button class="more" data-more>Show ${Math.min(60, list.length - shown)} more</button>` : '')

function sessionPanel(i) {
  const s = D.sessions[i], rows = D.rows.filter(r => r[SES] === i), cost = sum(rows, r => r[COST]) || 1
  const used = [...new Set(rows.map(r => r.day))].sort(), last = used[used.length - 1]
  const models = by(rows, r => r[MOD], value)
  let graph = ''
  if (used.length > 1) graph = `<h3>By day</h3>${dots(rows, used)}`
  return `<h2>${esc(title(i))}</h2>${stats([[total(), show(sum(rows, value)), S.by === 'cost' ? priced() : ''], ['Project', projectName(s.project)], ['Prompts', String(s.prompts)], ['Subagents', pct(sum(rows, r => r[AGENT] ? r[COST] : 0) / cost * 100), 'Share of the cost spent by subagents'], [used.length > 1 ? 'Days used' : 'Used', used.length > 1 ? String(used.length) : day(last)]])}
    ${graph}<h3>Models</h3><div class="list">${models.map(([m, v]) => use(modelName(D.models[m].id), show(v), v / models[0][1])).join('')}</div>
    <h3>${S.by === 'cost' ? 'Where the cost goes' : 'Kinds of tokens'}</h3><div class="list">${costParts(rows)}</div>
    <button class="act" data-copy="${esc(s.id)}">${copied ? 'Copied' : 'Copy resume command'}</button>`
}
const dots = (rows, used) => chart(96, w => {
  const list = used.slice(-40), got = new Map(by(rows, r => r.day, value)), max = Math.max(...list.map(d => got.get(d))) || 1
  const step = Math.min(34, w / list.length), wide = Math.max(2, step - 3)
  return list.map((d, i) => { const h = Math.max(2, got.get(d) / max * 72); return `<g ${set({ page: 'history', day: d })} ${tip(`${day(d)}, ${show(got.get(d))}`)}><rect x="${i * step}" width="${step}" height="74" fill="transparent"/><path class="lift" d="${cap(i * step, 74 - h, wide, h)}" fill="#14201b"/></g>` }).join('')
    + `<text x="0" y="92">${day(list[0])}</text>${list.length * step > 110 ? `<text x="${(list.length - 1) * step + wide}" y="92" text-anchor="end">${day(list[list.length - 1])}</text>` : ''}`
})

// ---- History ----
function streaks(active) {
  let best = 0, run = 0, now = 0
  for (const d of span(D.first, today())) { run = active.has(d) ? run + 1 : 0; best = Math.max(best, run) }
  for (let d = active.has(today()) ? today() : add(today(), -1); active.has(d); d = add(d, -1)) now++
  return [best, now]
}
function levels(got) {
  const v = [...got.values()].filter(x => x > 0).sort((a, b) => a - b), cuts = [0.2, 0.4, 0.6, 0.8].map(q => v[Math.floor(q * v.length)])
  return x => x > 0 ? RAMP[cuts.filter(c => x > c).length] : '#edf0ee'
}
function weeks(got, w, { left = 40, top = 24, tall = 33, gap = 4, text = true, live = true, shade = levels(got), max = 53, blank } = {}) {
  let from = D.first
  const oldest = add(today(), -7 * (max - 1))
  if (from < oldest) from = oldest
  const start = add(from, -date(from).getDay()), days = span(start, today()), cols = Math.ceil(days.length / 7)
  const step = Math.min((w - left) / cols, 60)
  let out = '', month = -1
  days.forEach((d, i) => {
    if (d < from) return
    const c = Math.floor(i / 7), r = i % 7, x = left + c * step, y = top + r * tall, v = got.get(d) || 0
    if (text && date(d).getMonth() !== month && (r === 0 || month < 0)) { month = date(d).getMonth(); if (c < cols - 1) out += `<text x="${x}" y="14">${MONTHS[month]}</text>` }
    out += `<rect class="lift" x="${x}" y="${y}" width="${step - gap}" height="${tall - gap}" rx="3" fill="${v > 0 || !blank ? shade(v) : blank}" ${live ? `${set({ day: d })} tabindex="0" role="button" ${d === S.day ? 'stroke="#14201b" stroke-width="3"' : ''} ${tip(`${day(d)}, ${show(v)}`, top5(d))}` : ''}/>`
  })
  if (text) [1, 3, 5].forEach(r => { out += `<text x="0" y="${top + r * tall + tall / 2 + 2}">${DAYS[r].slice(0, 3)}</text>` })
  return out
}
let dayProjects = new Map()
const top5 = d => [...(dayProjects.get(d) || [])].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([p, v]) => [projectName(p), show(v)])

function past() {
  const rows = allowed(), got = new Map(by(rows, r => r.day, value)), active = new Set([...got].filter(([, v]) => v > 0).map(([d]) => d))
  dayProjects = new Map()
  for (const r of rows) { const m = dayProjects.get(r.day) || dayProjects.set(r.day, new Map()).get(r.day); m.set(r[PRO], (m.get(r[PRO]) || 0) + value(r)) }
  if (!S.day || S.day > today()) S.day = today()
  const [best, now] = streaks(active), top = [...got].sort((a, b) => b[1] - a[1])[0] || [today(), 0]
  return `${tools({ range: false })}${stats([[`${total()} since ${day(D.first)}`, show(sum(rows, value)), S.by === 'cost' ? priced() : ''], ['Active days', String(active.size)], ['Longest streak', plural(best, 'day')], ['Current streak', plural(now, 'day')], ['Biggest day', `${day(top[0])}, ${show(top[1])}`]])}
    ${chart(24 + 7 * 33, w => weeks(got, w))}
    <div class="gap">${oneDay(rows.filter(r => r.day === S.day))}</div>
    <div class="gap"><h2>When you work</h2>${clock()}</div>`
}

function oneDay(rows) {
  const all = sum(rows, value), list = by(rows, r => r[SES] < 0 ? `p${r[PRO]}` : r[SES], value), most = Math.max(...by(rows, r => `${r[SES]} ${r[PRO]} ${r[Q]}`, value).map(x => x[1]), 1e-9)
  const lanes = list.slice(0, 14).map(([k, v]) => {
    const script = typeof k === 'string', mine = rows.filter(r => script ? r[SES] < 0 && r[PRO] === +k.slice(1) : r[SES] === k), project = projectName(mine[0][PRO])
    const cells = by(mine, r => { const d = at(r[Q] * D.bucket); return d.getHours() * 4 + Math.floor(d.getMinutes() / 15) }, value)
    const inside = `<span class="cut">${esc(title(script ? -1 : k))} <span class="p">${esc(project)}</span></span><span class="hours">${cells.map(([q, c]) => `<i style="left:${q / 0.96}%;width:.92%;background:${RAMP[Math.min(4, Math.floor(Math.sqrt(c / most) * 5))]}"></i>`).join('')}</span><b class="num">${show(v)}</b>`
    const t = tip(title(script ? -1 : k), [['Project', project], [S.by === 'cost' ? 'Cost' : 'Tokens', show(v)]])
    return script ? `<div class="lane" ${t}>${inside}</div>` : `<button class="lane" ${t} ${set({ page: 'sessions', session: D.sessions[k].id, days: 'all' })}>${inside}</button>`
  }).join('')
  return `<div class="stats" style="align-items:baseline;gap:26px;margin-bottom:14px"><h2 style="font-size:26px;margin:0">${DAYS[date(S.day).getDay()]}, ${day(S.day)}</h2><span style="font-size:19px">${show(all)}</span><span style="font-size:19px">${plural(list.filter(([k]) => typeof k !== 'string').length, 'session')}</span></div>
    ${lanes}${list.length > 14 ? `<div class="lane"><span>${plural(list.length - 14, 'smaller session')}</span><span></span><b class="num">${show(sum(list.slice(14), x => x[1]))}</b></div>` : ''}
    <div class="lane"><span></span><div class="marks">${[0, 4, 8, 12, 16, 20].map(h => `<span style="left:${h / 0.24}%">${hour(h)}</span>`).join('')}</div></div>`
}

const clock = () => chart(24 + 7 * 28, w => {
  const got = new Map()
  for (const [q, , n] of D.prompts) { const d = at(q * D.bucket), k = d.getDay() * 24 + d.getHours(); got.set(k, (got.get(k) || 0) + n) }
  const shade = levels(got), left = 40, step = (w - left) / 24
  let out = ''
  for (let d = 0; d < 7; d++) {
    out += `<text x="0" y="${d * 28 + 17}">${DAYS[d].slice(0, 3)}</text>`
    for (let h = 0; h < 24; h++) out += `<rect class="lift" x="${left + h * step}" y="${d * 28}" width="${step - 4}" height="24" rx="3" fill="${shade(got.get(d * 24 + h) || 0)}" ${tip(`${DAYS[d]} ${hour(h)}`, [['Prompts', String(got.get(d * 24 + h) || 0)]])}/>`
  }
  for (let h = 0; h < 24; h += 4) out += `<text x="${left + h * step}" y="${7 * 28 + 16}">${hour(h)}</text>`
  return out
})

// ---- Wrapped ----
const BOOK = 103000 // tokens in the first Harry Potter book, roughly
function card() {
  const tokens = r => r[INP] + r[OUT] + r[READ] + r[W5] + r[W1], rows = D.rows
  const all = sum(rows, tokens), got = new Map(by(rows, r => r.day, tokens)), [best] = streaks(new Set(got.keys()))
  const top = by(rows, r => r[MOD], tokens).slice(0, 3), cost = sum(rows, r => r[COST])
  const peak = by(D.prompts, p => at(p[0] * D.bucket).getHours(), p => p[2])[0]?.[0] ?? 12
  const real = new Set(rows.filter(r => r[SES] >= 0).map(r => r[SES])).size
  const big = all >= 1e9 ? [(all / 1e9).toFixed(1), 'billion tokens'] : all >= 1e6 ? [(all / 1e6).toFixed(1), 'million tokens'] : [Math.round(all).toLocaleString('en-US'), 'tokens']
  const face = 'font-family="Satoshi, -apple-system, Segoe UI, sans-serif"', dark = v => ['#24503d', '#2f7257', '#46987a', '#7cc3a6', '#c9ecdc'][RAMP.indexOf(v)]
  const shade = levels(got), text = (x, y, size, s, more = '') => `<text x="${x}" y="${y}" font-size="${size}" ${more}>${esc(s)}</text>`
  const list = [[plural(real, 'session'), 0], [plural(got.size, 'active day'), 1], [`${best}-day streak`, 2], [`Busiest at ${hour(peak)}`, 3]]
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 675" ${face} fill="#fff"><rect width="1200" height="675" fill="#14201b"/>
    ${text(64, 84, 26, `My Claude Code, ${day(D.first)} to ${day(today())}, ${new Date().getFullYear()}`)}
    <text x="58" y="232" font-size="150" font-weight="900" letter-spacing="-5">${big[0]}<tspan font-size="46" letter-spacing="-1" dx="18">${big[1]}</tspan></text>
    ${text(64, 288, 26, `${showCost ? `${usd(cost)} at API prices. ` : ''}Claude wrote as much text as ${Math.max(1, Math.round(sum(rows, r => r[OUT]) / BOOK)).toLocaleString('en-US')} copies of the first Harry Potter.`)}
    ${list.map(([s, i]) => text(64, 360 + i * 42, 30, s, 'font-weight="900"')).join('')}
    ${top.map(([m, v], i) => `${text(600, 360 + i * 56, 30, modelName(D.models[m].id), 'font-weight="900"')}<rect x="800" y="${341 + i * 56}" width="${Math.max(6, 336 * v / top[0][1])}" height="20" rx="3" fill="#46987a"/>`).join('')}
    <g transform="translate(64 528)">${weeks(got, 1072, { left: 0, top: 0, tall: 14, gap: 3, text: false, live: false, blank: '#1f2f28', shade: v => dark(shade(v)) || '#1f2f28' })}</g></svg>`
}
const wrapped = () => `<div class="tools"><button class="act fit" data-save>Save image</button><label class="check"><input type="checkbox" data-cost ${showCost ? 'checked' : ''}>Show cost</label></div><div class="card">${card()}</div>`

async function save() {
  const img = new Image(), url = URL.createObjectURL(new Blob([card()], { type: 'image/svg+xml' }))
  img.width = 2400; img.height = 1350
  await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url })
  const canvas = document.createElement('canvas')
  canvas.width = 2400; canvas.height = 1350
  canvas.getContext('2d').drawImage(img, 0, 0, 2400, 1350)
  URL.revokeObjectURL(url)
  const link = document.createElement('a')
  link.href = URL.createObjectURL(await new Promise(ok => canvas.toBlob(ok, 'image/png')))
  link.download = 'claude-code-wrapped.png'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10000)
}

// ---- Drawing and events ----
const DRAW = { limits, projects: () => breakdown('project'), models: () => breakdown('model'), sessions, history: past, wrapped }

function mount(root) {
  root.querySelectorAll('[data-chart]').forEach(el => {
    const w = Math.max(200, el.clientWidth), h = parseInt(el.style.height)
    el.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${charts[+el.dataset.chart](w)}</svg>`
  })
}
function render() {
  const reading = D && D.progress < 1
  $('#nav').innerHTML = `<div class="stay"><h1>Usage</h1>${Object.entries(PAGES).map(([k, n]) => `<button ${set({ page: k })} ${S.page === k ? 'aria-current="page"' : ''}>${n}</button>`).join('')}${reading ? `<div class="reading">Reading your history${track(D.progress)}</div>` : ''}</div>`
  if (!D) { $('#main').innerHTML = `<div class="say">${lost ? 'The dashboard stopped. Open it again from the Usage pane in Claude.' : 'Loading your usage'}</div>`; return }
  document.title = `${PAGES[S.page]}, Usage`
  const main = $('#main'), focus = document.activeElement, key = focus?.dataset?.set ? `[data-set="${CSS.escape(focus.dataset.set)}"]` : null
  const kept = [...main.querySelectorAll('[data-keep]')].map(e => [e.dataset.keep, e.scrollTop])
  hide()
  charts.length = 0
  main.innerHTML = D.rows.length ? DRAW[S.page]() : `<div class="big words">${reading || !D.synced ? 'Reading your history' : 'No Claude Code sessions found'}</div><div class="say">${reading || !D.synced ? 'The first time takes a few minutes. Recent days show up first.' : 'They will show up here after your first one.'}</div>`
  mount(main)
  kept.forEach(([k, y]) => { const e = main.querySelector(`[data-keep="${k}"]`); if (e) e.scrollTop = y })
  if (key) document.querySelector(key)?.focus({ preventScroll: true })
}

function go(patch) {
  const page = S.page
  S = { ...S, ...patch }
  copied = false
  if (patch.page && patch.page !== page) { shown = 60; menu = false }
  if ('days' in patch) shown = 60
  const kept = Object.entries(S).filter(([k, v]) => v !== START[k] && k !== 'page')
  window.history.pushState(null, '', `#${S.page}${kept.length ? '?' + new URLSearchParams(kept) : ''}`)
  render()
  if (S.page !== page) scrollTo(0, 0)
}
function fromAddress() {
  const [page, rest] = location.hash.slice(1).split('?')
  S = { ...START, page: PAGES[page] ? page : 'limits' }
  for (const [k, v] of new URLSearchParams(rest || '')) if (k in START && k !== 'page') S[k] = v
  if (!RANGES.some(r => r[0] === S.days)) S.days = START.days
  if (S.day && !/^\d{4}-\d\d-\d\d$/.test(S.day)) S.day = ''
}

document.addEventListener('click', e => {
  const on = s => e.target.closest(s)
  if (menu && !on('.pick')) { menu = false; if (!on('[data-set]')) return render() }
  if (on('[data-menu]')) { menu = !menu; return render() }
  if (on('[data-sort]')) { sort = on('[data-sort]').dataset.sort; shown = 60; return render() }
  if (on('[data-more]')) { shown += 60; return render() }
  if (on('[data-save]')) return void save()
  const copy = on('[data-copy]')
  if (copy) {
    const s = D.sessions.find(x => x.id === copy.dataset.copy), quote = t => `'${t.replace(/'/g, `'\\''`)}'`
    return void navigator.clipboard.writeText(`${s.cwd ? `cd ${quote(s.cwd)} && ` : ''}claude --resume ${s.id}`).then(() => { copy.textContent = 'Copied'; copied = true })
  }
  const target = on('[data-set]')
  if (target) go(JSON.parse(target.dataset.set))
})
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && menu) { menu = false; render() }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('rect[data-set]')) { e.preventDefault(); go(JSON.parse(e.target.dataset.set)) }
})
document.addEventListener('change', e => {
  if (e.target.matches('[data-cost]')) { showCost = e.target.checked; render() }
  if (e.target.matches('[data-model]')) {
    const no = off()
    e.target.checked ? no.delete(e.target.dataset.model) : no.add(e.target.dataset.model)
    go({ off: [...no].join(',') })
  }
})
document.addEventListener('input', e => {
  if (!e.target.matches('.find')) return
  find = e.target.value
  shown = 60
  const list = sessionList()
  $('#rows').innerHTML = sessionRows(list, D.sessions.findIndex(s => s.id === S.session))
})

const box = $('#tip')
const hide = () => { box.style.visibility = 'hidden' }
function hint(target, x, y) {
  if (!target) return hide()
  box.innerHTML = target.dataset.tip
  const r = box.getBoundingClientRect()
  box.style.left = `${Math.max(8, Math.min(innerWidth - r.width - 8, x + 14))}px`
  box.style.top = `${y - r.height - 12 < 8 ? y + 18 : y - r.height - 12}px`
  box.style.visibility = 'visible'
}
document.addEventListener('pointermove', e => hint(e.target.closest?.('[data-tip]'), e.clientX, e.clientY))
document.addEventListener('focusin', e => { const t = e.target.closest('[data-tip]'); if (t && t.matches(':focus-visible')) { const r = t.getBoundingClientRect(); hint(t, r.left, r.top) } })
document.addEventListener('scroll', hide, true)

let wait
addEventListener('resize', () => { clearTimeout(wait); wait = setTimeout(render, 80) })
addEventListener('popstate', () => { fromAddress(); render() })

// ---- Data ----
let tag = '', build = null, timer, lost = false
async function load() {
  clearTimeout(timer)
  let busy = false, fresh = null
  try {
    const got = await fetch('api/data', { headers: tag ? { 'If-None-Match': tag } : {}, cache: 'no-store' })
    busy = got.headers.get('X-Busy') === '1'
    build ??= got.headers.get('X-Build')
    if (build !== got.headers.get('X-Build')) return location.reload()
    if (got.status === 200) { fresh = await got.json(); tag = got.headers.get('ETag') }
    lost = !got.ok && got.status !== 304
  } catch { lost = true }
  if (!document.hidden) timer = setTimeout(load, busy || !D && !fresh ? 3000 : 30000)
  if (fresh) D = prepare(fresh)
  if (fresh || !D) render()
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) load() })
fromAddress()
render()
load()

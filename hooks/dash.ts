// Pure data prep and SVG drawing for the usage pane: no engine imports, so it runs in Node too.

export type Daily = { date: string; messageCount: number; sessionCount: number; toolCallCount: number }
export type DayTokens = { date: string; tokensByModel: Record<string, number> }
export type Usage = {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
}
export type Stats = {
  lastComputedDate: string
  firstSessionDate: string
  dailyActivity: Daily[]
  dailyModelTokens: DayTokens[]
  modelUsage: Record<string, Usage>
  totalSessions: number
  longestSession: { duration: number }
  hourCounts: Record<string, number>
}
export type Live = { days: Record<string, Record<string, number>>; sessions: Record<string, number> }
export type RangeKey = '7' | '30' | '90' | 'all'

const DAY = 86400000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays']
const HARRY_POTTER = 103000

export const ms = (date: string) => Date.parse(date + 'T00:00:00Z')
export const iso = (t: number) => new Date(t).toISOString().slice(0, 10)
export const addDays = (date: string, n: number) => iso(ms(date) + n * DAY)
export const shortDay = (date: string) => MONTHS[Number(date.slice(5, 7)) - 1] + ' ' + Number(date.slice(8, 10))
export const longDay = (date: string) => shortDay(date) + ', ' + date.slice(0, 4)

export const compact = (n: number) => {
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 1 : 2).replace(/\.?0+$/, '') + 'b'
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'm'
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'k'
  return String(Math.round(n))
}

export const duration = (msec: number) => {
  const mins = Math.floor(msec / 60000)
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${mins % 60}m` : `${mins}m`
}

export const modelName = (id: string) => {
  const m = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id)
  if (!m) return id
  const fam = m[1] ?? ''
  return fam.charAt(0).toUpperCase() + fam.slice(1) + ' ' + m[2] + (m[3] ? '.' + m[3] : '')
}

const hourName = (h: number) => (h === 0 ? '12 AM' : h < 12 ? h + ' AM' : h === 12 ? '12 PM' : h - 12 + ' PM')

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const sum = (xs: Iterable<number>) => {
  let t = 0
  for (const x of xs) t += x
  return t
}

const FAMILY_HUE: Record<string, number> = { opus: 16, sonnet: 212, haiku: 152, fable: 276 }

// One colour per model: family sets the hue, newer versions are brighter.
export const colorMap = (ids: string[]) => {
  const out: Record<string, string> = {}
  const seen: Record<string, number> = {}
  for (const id of ids) {
    const fam = /^claude-([a-z]+)-/.exec(id)?.[1] ?? 'x'
    const i = seen[fam] ?? 0
    seen[fam] = i + 1
    const hue = (FAMILY_HUE[fam] ?? 46) + i * 13
    out[id] = `hsl(${hue} ${Math.max(45, 82 - i * 6)}% ${Math.max(40, 62 - i * 5)}%)`
  }
  return out
}

export type Dash = {
  today: string
  from: string
  range: RangeKey
  first: string
  ids: string[]
  color: Record<string, string>
  perDay: Map<string, Record<string, number>>
  visible: (date: string) => Record<string, number>
  total: (date: string) => number
  inRange: (date: string) => boolean
  rangeTotal: number
  rangeByModel: [string, number][]
  rangeSessions: number
  rangeActive: number
  rangeSpan: number
  streakBest: number
  streakNow: number
  busiest?: [string, number]
  allTotal: number
  allByModel: [string, number][]
  allSessions: number
  allActive: number
  allSpan: number
  allBusiest?: [string, number]
  hours: number[]
  peakHour: number
  types: { input: number; output: number; read: number; write: number }
  longestSession: number
  hpTimes: number
  cacheRate: number
  perSession: number
  weekday: string
  liveFrom?: string
}

export const derive = (stats: Stats, live: Live | null, range: RangeKey, hidden: string[], today: string): Dash => {
  const perDay = new Map<string, Record<string, number>>()
  for (const d of stats.dailyModelTokens) perDay.set(d.date, { ...d.tokensByModel })
  const sessionsOn = new Map<string, number>()
  const activeSet = new Set<string>()
  for (const d of stats.dailyActivity) {
    sessionsOn.set(d.date, d.sessionCount)
    if (d.messageCount > 0) activeSet.add(d.date)
  }
  let liveFrom: string | undefined
  if (live) {
    for (const [date, models] of Object.entries(live.days)) {
      if (date <= stats.lastComputedDate) continue
      perDay.set(date, models)
      sessionsOn.set(date, live.sessions[date] ?? 0)
      liveFrom = !liveFrom || date < liveFrom ? date : liveFrom
    }
  }
  for (const [date, models] of perDay) if (sum(Object.values(models)) > 0) activeSet.add(date)

  const everyModel = new Map<string, number>()
  for (const models of perDay.values()) for (const [id, n] of Object.entries(models)) everyModel.set(id, (everyModel.get(id) ?? 0) + n)
  const ids = [...everyModel.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0])
  const color = colorMap(ids)
  const isHidden = new Set(hidden)

  const visible = (date: string) => {
    const out: Record<string, number> = {}
    for (const [id, n] of Object.entries(perDay.get(date) ?? {})) if (!isHidden.has(id)) out[id] = n
    return out
  }
  const total = (date: string) => sum(Object.values(visible(date)))

  const dates = [...perDay.keys()].sort()
  const first = (stats.firstSessionDate ?? dates[0] ?? today).slice(0, 10)
  const from = range === 'all' ? first : addDays(today, -(Number(range) - 1))
  const inRange = (date: string) => date >= from && date <= today

  const rangeBy = new Map<string, number>()
  const allBy = new Map<string, number>()
  let busiest: [string, number] | undefined
  let allBusiest: [string, number] | undefined
  const weekTotals = [0, 0, 0, 0, 0, 0, 0]
  for (const date of dates) {
    const t = total(date)
    if (!allBusiest || t > allBusiest[1]) allBusiest = [date, t]
    weekTotals[new Date(ms(date)).getUTCDay()]! += t
    for (const [id, n] of Object.entries(visible(date))) allBy.set(id, (allBy.get(id) ?? 0) + n)
    if (!inRange(date)) continue
    if (!busiest || t > busiest[1]) busiest = [date, t]
    for (const [id, n] of Object.entries(visible(date))) rangeBy.set(id, (rangeBy.get(id) ?? 0) + n)
  }
  const byCount = (m: Map<string, number>) => [...m.entries()].filter(x => x[1] > 0).sort((a, b) => b[1] - a[1])

  let rangeSessions = 0
  let rangeActive = 0
  let allSessions = 0
  for (const [date, n] of sessionsOn) {
    allSessions += n
    if (inRange(date)) rangeSessions += n
  }
  for (const date of activeSet) if (inRange(date)) rangeActive++
  allSessions = Math.max(allSessions, stats.totalSessions + (liveFrom ? sum(Object.entries(live?.sessions ?? {}).filter(([k]) => k > stats.lastComputedDate).map(x => x[1])) : 0))

  const sorted = [...activeSet].sort()
  let streakBest = 0
  let run = 0
  for (let i = 0; i < sorted.length; i++) {
    run = i > 0 && ms(sorted[i]!) - ms(sorted[i - 1]!) === DAY ? run + 1 : 1
    streakBest = Math.max(streakBest, run)
  }
  let streakNow = 0
  let at = activeSet.has(today) ? today : addDays(today, -1)
  while (activeSet.has(at)) {
    streakNow++
    at = addDays(at, -1)
  }

  const hours = Array.from({ length: 24 }, (_, h) => stats.hourCounts?.[String(h)] ?? 0)
  const peakHour = hours.indexOf(Math.max(...hours))
  const use = Object.values(stats.modelUsage)
  const types = {
    input: sum(use.map(u => u.inputTokens)),
    output: sum(use.map(u => u.outputTokens)),
    read: sum(use.map(u => u.cacheReadInputTokens)),
    write: sum(use.map(u => u.cacheCreationInputTokens)),
  }
  const allTotal = sum(allBy.values())
  const topDay = weekTotals.indexOf(Math.max(...weekTotals))

  return {
    today, from, range, first, ids, color, perDay, visible, total, inRange,
    rangeTotal: sum(rangeBy.values()),
    rangeByModel: byCount(rangeBy),
    rangeSessions, rangeActive,
    rangeSpan: Math.round((ms(today) - ms(from)) / DAY) + 1,
    streakBest, streakNow, busiest,
    allTotal,
    allByModel: byCount(allBy),
    allSessions,
    allActive: activeSet.size,
    allSpan: Math.round((ms(today) - ms(first)) / DAY) + 1,
    allBusiest,
    hours, peakHour, types,
    longestSession: stats.longestSession?.duration ?? 0,
    hpTimes: Math.round((types.input + types.output) / HARRY_POTTER),
    cacheRate: types.read / Math.max(1, types.input + types.read + types.write),
    perSession: allTotal / Math.max(1, allSessions),
    weekday: WEEKDAYS[topDay] ?? '',
    liveFrom,
  }
}

/* ---------- drawing ---------- */

const BG = '#0b0d12'
const CARD = '#141720'
const EDGE = '#232838'
const DIM = '#8b92a5'
const ACCENT = '#d97757'

const CSS = `
text{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;fill:#e8eaf0}
.dim{fill:${DIM}}.b{font-weight:700}.s{font-weight:600}.n{font-variant-numeric:tabular-nums}
.d .ro{opacity:0}.d:hover .ro{opacity:1}
svg:hover .def{opacity:0}
.cell{transform-box:fill-box;transform-origin:center;animation:pop .5s cubic-bezier(.2,.9,.3,1.2) both}
.cell:hover{stroke:#fff;stroke-width:1.4}
.hl{fill:#fff;fill-opacity:0}.d:hover .hl{fill-opacity:.07}
.g{transform-box:fill-box;transform-origin:50% 100%;animation:grow .7s cubic-bezier(.2,.8,.2,1) both}
.f{animation:fade .7s ease both}
.sl{transition:transform .15s;transform-origin:var(--cx) var(--cy)}
.sl:hover{transform:scale(1.045)}
.hv{transition:opacity .15s}.hv:hover{opacity:.78}
@keyframes pop{from{opacity:0;transform:scale(.3)}to{opacity:1;transform:scale(1)}}
@keyframes grow{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes fade{from{opacity:0}to{opacity:1}}
`

const frame = (w: number, h: number, body: string, defs = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">` +
  `<defs><style>${CSS}</style>` +
  `<linearGradient id="ag" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb58f"/><stop offset="1" stop-color="#d9573f"/></linearGradient>` +
  `<linearGradient id="ar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${ACCENT}" stop-opacity=".55"/><stop offset="1" stop-color="${ACCENT}" stop-opacity="0"/></linearGradient>` +
  `${defs}</defs>${body}</svg>`

const card = (x: number, y: number, w: number, h: number, fill = CARD) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${fill}" stroke="${EDGE}"/>`

const title = (t: string, sub = '') =>
  `<text x="20" y="28" font-size="13" class="s">${esc(t)}</text>` +
  (sub ? `<text x="700" y="28" font-size="11" class="dim" text-anchor="end">${esc(sub)}</text>` : '')

const rangeLabel = (d: Dash) => (d.range === 'all' ? 'all time' : `last ${d.range} days`)

const shareOf = (part: number, whole: number) => Math.round((part / Math.max(1, whole)) * 100) + '%'

export const hero = (d: Dash) => {
  const tiles: [string, string, string, string][] = [
    ['TOKENS', compact(d.rangeTotal), rangeLabel(d), 'url(#ag)'],
    ['SESSIONS', compact(d.rangeSessions), d.rangeSessions ? `${compact(d.rangeTotal / Math.max(1, d.rangeSessions))} tokens each` : 'none yet', '#e8eaf0'],
    ['ACTIVE DAYS', `${d.rangeActive}`, `of ${d.rangeSpan} days`, '#e8eaf0'],
    ['STREAK', `${d.streakNow}`, `🔥 best ever ${d.streakBest} days`, '#e8eaf0'],
  ]
  const w = 171
  const body = tiles
    .map(([label, value, sub, fill], i) => {
      const x = i * (w + 12)
      return (
        `<g class="f" style="animation-delay:${i * 90}ms">${card(x + 0.5, 0.5, w, 103)}` +
        `<text x="${x + 18}" y="30" font-size="10.5" class="dim s" letter-spacing="1.2">${label}</text>` +
        `<text x="${x + 18}" y="68" font-size="34" class="b n" fill="${fill}" style="fill:${fill}">${esc(value)}</text>` +
        `<text x="${x + 18}" y="89" font-size="11.5" class="dim">${esc(sub)}</text></g>`
      )
    })
    .join('')
  return frame(720, 105, body)
}

export const heatmap = (d: Dash) => {
  const endMs = ms(d.today)
  const sinceFirst = Math.ceil((endMs - ms(d.first)) / (7 * DAY)) + 1
  const weeks = Math.max(14, Math.min(53, sinceFirst))
  const step = Math.min(34, 640 / weeks)
  const size = step - 2
  const left = 54
  const top = 76
  const height = Math.round(top + 7 * step + 42)
  const start = endMs - ((weeks - 1) * 7 + new Date(endMs).getUTCDay()) * DAY

  const days: { date: string; v: number }[] = []
  for (let t = start; t <= endMs; t += DAY) days.push({ date: iso(t), v: d.total(iso(t)) })
  const live = days.map(x => x.v).filter(v => v > 0).sort((a, b) => a - b)
  const cut = [0.2, 0.4, 0.6, 0.8].map(q => live[Math.floor(q * (live.length - 1))] ?? 0)
  const shades = ['#4b2b25', '#8a4733', '#c2593a', '#e8744c', '#ffa27a']
  const shade = (v: number) => (v <= 0 ? '#1d2230' : shades[v <= cut[0]! ? 0 : v <= cut[1]! ? 1 : v <= cut[2]! ? 2 : v <= cut[3]! ? 3 : 4])

  let cells = ''
  let months = ''
  let lastMonth = -1
  let lastLabel = -100
  days.forEach(({ date, v }, i) => {
    const w = Math.floor(i / 7)
    const row = i % 7
    const x = left + w * step
    const y = top + row * step
    if (row === 0) {
      const month = Number(date.slice(5, 7))
      if (month !== lastMonth) {
        if (x - lastLabel >= 30) {
          months += `<text x="${x}" y="68" font-size="10.5" class="dim">${MONTHS[month - 1]}</text>`
          lastLabel = x
        }
        lastMonth = month
      }
    }
    const dim = d.range !== 'all' && !d.inRange(date) ? ' opacity=".28"' : ''
    const isPeak = d.busiest && d.busiest[0] === date && v > 0
    const stroke = isPeak ? ' stroke="#ffd166" stroke-width="1.6"' : ''
    const rect = `<rect class="cell" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${size.toFixed(1)}" height="${size.toFixed(1)}" rx="${(size / 4.2).toFixed(1)}" fill="${shade(v)}"${stroke}${dim} style="animation-delay:${Math.round(w * 11 + row * 6)}ms"/>`
    if (v <= 0) {
      cells += rect
      return
    }
    const parts = Object.entries(d.visible(date))
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id, n]) => `${modelName(id)} ${compact(n)}`)
    cells += `<g class="d">${rect}<text class="ro" x="20" y="52" font-size="12.5">${esc(longDay(date))} · <tspan class="b">${compact(v)}</tspan> tokens<tspan class="dim"> — ${esc(parts.join(' · '))}</tspan></text></g>`
  })

  const labels = [1, 3, 5].map(r => `<text x="20" y="${(top + r * step + 9).toFixed(1)}" font-size="9.5" class="dim">${['Mon', 'Wed', 'Fri'][(r - 1) / 2]}</text>`).join('')
  const legend =
    `<text x="${680 - 148}" y="${top + 7 * step + 22}" font-size="10.5" class="dim">Less</text>` +
    ['#1d2230', ...shades].map((c, i) => `<rect x="${680 - 118 + i * 15}" y="${top + 7 * step + 13}" width="11" height="11" rx="2.5" fill="${c}"/>`).join('') +
    `<text x="${680 - 20}" y="${top + 7 * step + 22}" font-size="10.5" class="dim">More</text>`
  const note = d.busiest ? `🏔 busiest ${shortDay(d.busiest[0])}` : ''
  const body =
    card(0.5, 0.5, 719, height - 2) +
    title('Daily activity', weeks >= 53 ? 'tokens per day, past year' : 'tokens per day, since you started') +
    `<text class="def dim" x="20" y="52" font-size="12.5">Hover a day for the details</text>` +
    months + labels + cells + legend +
    `<text x="${left}" y="${top + 7 * step + 22}" font-size="10.5" class="dim">${esc(note)}</text>`
  return frame(720, height, body)
}

export const facts = (d: Dash) => {
  const [bird, night] =
    d.peakHour < 5 || d.peakHour >= 22 ? ['🦉', 'Night owl'] : d.peakHour < 9 ? ['🐦', 'Early bird'] : d.peakHour < 18 ? ['☕', 'Daytime coder'] : ['🌆', 'Evening coder']
  const items: [string, string, string, string][] = [
    ['🏔', 'Biggest day', d.allBusiest ? compact(d.allBusiest[1]) : '–', d.allBusiest ? longDay(d.allBusiest[0]) : ''],
    ['⏳', 'Longest session', duration(d.longestSession), 'one session, still going'],
    ['📚', 'Harry Potter', `${d.hpTimes.toLocaleString('en-US')}×`, 'your prompts and replies in books'],
    [bird, night, hourName(d.peakHour), 'your most active hour'],
    ['⚡', 'Cache hit rate', Math.round(d.cacheRate * 100) + '%', 'of context was reused, not re-read'],
    ['📆', 'Favorite day', d.weekday, 'most tokens, week over week'],
  ]
  const w = 354
  const body = items
    .map(([emoji, label, value, sub], i) => {
      const x = (i % 2) * (w + 12)
      const y = Math.floor(i / 2) * 84
      return (
        `<g class="f hv" style="animation-delay:${i * 70}ms">${card(x + 0.5, y + 0.5, w, 76)}` +
        `<text x="${x + 20}" y="${y + 48}" font-size="28">${emoji}</text>` +
        `<text x="${x + 64}" y="${y + 29}" font-size="11" class="dim s" letter-spacing=".8">${esc(label.toUpperCase())}</text>` +
        `<text x="${x + 64}" y="${y + 53}" font-size="22" class="b n">${esc(value)}</text>` +
        `<text x="${x + 64}" y="${y + 69}" font-size="10.5" class="dim">${esc(sub)}</text></g>`
      )
    })
    .join('')
  return frame(720, 252, body)
}

type Bucket = { label: string; segs: [string, number][]; total: number }

const buckets = (d: Dash): Bucket[] => {
  const out: Bucket[] = []
  const make = (label: string, dates: string[]): Bucket => {
    const by = new Map<string, number>()
    for (const date of dates) for (const [id, n] of Object.entries(d.visible(date))) by.set(id, (by.get(id) ?? 0) + n)
    const segs = d.ids.filter(id => (by.get(id) ?? 0) > 0).map(id => [id, by.get(id) ?? 0] as [string, number])
    return { label, segs, total: sum(segs.map(s => s[1])) }
  }
  if (d.range === 'all') {
    for (let t = ms(d.first); t <= ms(d.today); t += 7 * DAY) {
      const dates = Array.from({ length: 7 }, (_, k) => iso(t + k * DAY)).filter(x => x <= d.today)
      out.push(make(`${shortDay(dates[0]!)} – ${shortDay(dates[dates.length - 1]!)}`, dates))
    }
  } else {
    for (let date = d.from; date <= d.today; date = addDays(date, 1)) out.push(make(shortDay(date), [date]))
  }
  return out
}

export const trends = (d: Dash) => {
  const data = buckets(d)
  const x0 = 56
  const x1 = 700
  const y0 = 76
  const y1 = 246
  const max = Math.max(1, ...data.map(b => b.total))
  const nice = (() => {
    const p = Math.pow(10, Math.floor(Math.log10(max)))
    return [1, 2, 2.5, 5, 10].map(m => m * p).find(v => v >= max) ?? max
  })()
  const slot = (x1 - x0) / Math.max(1, data.length)
  const bw = Math.max(1.5, slot * 0.74)
  const yOf = (v: number) => y1 - (v / nice) * (y1 - y0)

  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map(f => `<line x1="${x0}" x2="${x1}" y1="${yOf(nice * f).toFixed(1)}" y2="${yOf(nice * f).toFixed(1)}" stroke="${EDGE}"/>` + `<text x="${x0 - 8}" y="${(yOf(nice * f) + 3.5).toFixed(1)}" font-size="10" class="dim" text-anchor="end">${compact(nice * f)}</text>`)
    .join('')

  const bars = data
    .map((b, i) => {
      const x = x0 + i * slot + (slot - bw) / 2
      let cum = 0
      const segs = b.segs
        .map(([id, n]) => {
          const h = (n / nice) * (y1 - y0)
          const y = y1 - ((cum + n) / nice) * (y1 - y0)
          cum += n
          return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0.6, h).toFixed(1)}" fill="${d.color[id]}"/>`
        })
        .join('')
      const top = b.segs.slice(0, 3).map(([id, n]) => `${modelName(id)} ${compact(n)}`).join(' · ')
      const tip = b.total > 0 ? `${esc(b.label)} · <tspan class="b">${compact(b.total)}</tspan><tspan class="dim"> — ${esc(top)}</tspan>` : `${esc(b.label)} · no usage`
      return (
        `<g class="d"><rect class="hl" x="${(x0 + i * slot).toFixed(1)}" y="${y0 - 6}" width="${slot.toFixed(1)}" height="${y1 - y0 + 6}"/>` +
        `<g class="g" style="animation-delay:${Math.min(600, i * 9)}ms">${segs}</g>` +
        `<text class="ro" x="20" y="54" font-size="12.5">${tip}</text></g>`
      )
    })
    .join('')

  let line = ''
  if (d.range !== 'all' && data.length > 7) {
    const pts = data.map((_, i) => {
      const win = data.slice(Math.max(0, i - 6), i + 1)
      const avg = sum(win.map(b => b.total)) / win.length
      return `${(x0 + i * slot + slot / 2).toFixed(1)},${yOf(avg).toFixed(1)}`
    })
    line = `<polyline class="f" style="animation-delay:500ms" points="${pts.join(' ')}" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="1.6" stroke-linejoin="round" stroke-dasharray="4 3"/>`
  }

  const every = Math.max(1, Math.ceil(data.length / 8))
  const xl = data
    .map((b, i) => (i % every === 0 ? `<text x="${(x0 + i * slot + slot / 2).toFixed(1)}" y="266" font-size="10" class="dim" text-anchor="middle">${esc(b.label.split(' – ')[0] ?? '')}</text>` : ''))
    .join('')

  let lx = 20
  const legend = d.ids
    .filter(id => data.some(b => b.segs.some(s => s[0] === id)))
    .map(id => {
      const w = modelName(id).length * 6.4 + 26
      const out = `<rect x="${lx}" y="287" width="10" height="10" rx="3" fill="${d.color[id]}"/><text x="${lx + 15}" y="296" font-size="11" class="dim">${esc(modelName(id))}</text>`
      lx += w
      return out
    })
    .join('')
  const sub = d.range === 'all' ? 'tokens per week' : line ? 'tokens per day · dashed = 7-day average' : 'tokens per day'
  const body =
    card(0.5, 0.5, 719, 314) + title('Token trend', sub) +
    `<text class="def dim" x="20" y="54" font-size="12.5">Hover a bar for the day's models</text>` +
    grid + bars + line + xl + legend
  return frame(720, 316, body)
}

const polar = (cx: number, cy: number, r: number, a: number): [number, number] => [cx + r * Math.sin(a), cy - r * Math.cos(a)]

const sector = (cx: number, cy: number, r0: number, r1: number, a0: number, a1: number) => {
  const [x0, y0] = polar(cx, cy, r1, a0)
  const [x1, y1] = polar(cx, cy, r1, a1)
  const [x2, y2] = polar(cx, cy, r0, a1)
  const [x3, y3] = polar(cx, cy, r0, a0)
  const big = a1 - a0 > Math.PI ? 1 : 0
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r1} ${r1} 0 ${big} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}L${x2.toFixed(2)} ${y2.toFixed(2)}A${r0} ${r0} 0 ${big} 0 ${x3.toFixed(2)} ${y3.toFixed(2)}Z`
}

export const models = (d: Dash) => {
  const list = d.rangeByModel
  const all = d.rangeTotal
  const cx = 170
  const cy = 168
  const arcs = list
    .map(([id, n], i) => {
      const before = sum(list.slice(0, i).map(x => x[1]))
      const a0 = (before / all) * Math.PI * 2
      const a1 = ((before + n) / all) * Math.PI * 2
      const path = n / all > 0.9995 ? `M${cx} ${cy - 104}A104 104 0 1 1 ${cx - 0.01} ${cy - 104}L${cx - 0.01} ${cy - 66}A66 66 0 1 0 ${cx} ${cy - 66}Z` : sector(cx, cy, 66, 104, a0 + 0.012, a1 - 0.012)
      return (
        `<g class="d"><path class="sl" style="--cx:${cx}px;--cy:${cy}px" d="${path}" fill="${d.color[id]}" fill-rule="evenodd"/>` +
        `<text class="ro s" x="${cx}" y="${cy - 4}" font-size="13" text-anchor="middle">${esc(modelName(id))}</text>` +
        `<text class="ro n" x="${cx}" y="${cy + 18}" font-size="12" text-anchor="middle" style="fill:${DIM}">${shareOf(n, all)} · ${compact(n)}</text></g>`
      )
    })
    .join('')

  const rows = list.slice(0, 7)
  const rowsSvg = rows
    .map(([id, n], i) => {
      const y = 62 + i * 33
      return (
        `<g class="f" style="animation-delay:${i * 60}ms"><circle cx="352" cy="${y + 7}" r="5" fill="${d.color[id]}"/>` +
        `<text x="368" y="${y + 11}" font-size="13" class="s">${esc(modelName(id))}</text>` +
        `<text x="700" y="${y + 11}" font-size="13" class="n" text-anchor="end">${compact(n)}</text>` +
        `<rect x="368" y="${y + 18}" width="332" height="5" rx="2.5" fill="#1d2230"/>` +
        `<rect x="368" y="${y + 18}" width="${((n / (list[0]?.[1] ?? 1)) * 332).toFixed(1)}" height="5" rx="2.5" fill="${d.color[id]}"/></g>`
      )
    })
    .join('')
  const empty = list.length === 0 ? `<text x="360" y="170" font-size="13" class="dim" text-anchor="middle">No tokens in this range</text>` : ''
  const body =
    card(0.5, 0.5, 719, 296) + title('Model mix', rangeLabel(d)) +
    `<g class="def"><text x="${cx}" y="${cy - 2}" font-size="26" class="b n" text-anchor="middle">${compact(all)}</text><text x="${cx}" y="${cy + 18}" font-size="11" class="dim" text-anchor="middle">tokens</text></g>` +
    arcs + rowsSvg + empty
  return frame(720, 298, body)
}

export const types = (d: Dash) => {
  const t = d.types
  const parts: [string, number, string][] = [
    ['Cache read', t.read, '#e8744c'],
    ['Cache write', t.write, '#8a4733'],
    ['Output', t.output, '#7aa7ff'],
    ['Input', t.input, '#b9c4ff'],
  ]
  const all = sum(parts.map(p => p[1]))
  let x = 20
  const bar = parts
    .map(([name, n, c]) => {
      const w = Math.max(2, (n / all) * 680)
      const out = `<g class="d"><rect x="${x.toFixed(1)}" y="52" width="${w.toFixed(1)}" height="22" fill="${c}"/><text class="ro" x="20" y="100" font-size="12"><tspan class="b">${name}</tspan> · ${compact(n)} · ${(n / all * 100).toFixed(1)}%</text></g>`
      x += w
      return out
    })
    .join('')
  const key = parts
    .map(([name, n, c], i) => `<rect x="${20 + i * 170}" y="116" width="10" height="10" rx="3" fill="${c}"/><text x="${36 + i * 170}" y="125" font-size="11" class="dim">${name} <tspan class="n s" style="fill:#e8eaf0">${compact(n)}</tspan></text>`)
    .join('')
  const body =
    card(0.5, 0.5, 719, 148) + title('Where the tokens go', 'all time, as of the stats cache') +
    `<clipPath id="bc"><rect x="20" y="52" width="680" height="22" rx="7"/></clipPath><g clip-path="url(#bc)">${bar}</g>` +
    `<text class="def dim" x="20" y="100" font-size="12">${Math.round(d.cacheRate * 100)}% of context was reused from cache — hover a segment</text>` + key
  return frame(720, 150, body)
}

export const clock = (d: Dash) => {
  const cx = 170
  const cy = 172
  const max = Math.max(1, ...d.hours)
  const wedges = d.hours
    .map((n, h) => {
      const a0 = (h / 24) * Math.PI * 2 + 0.018
      const a1 = ((h + 1) / 24) * Math.PI * 2 - 0.018
      const r1 = 40 + (n / max) * 72
      const fill = h === d.peakHour ? '#ffa27a' : n / max > 0.5 ? '#e8744c' : n / max > 0.15 ? '#a5502f' : '#3a2a2c'
      return (
        `<g class="d"><path class="sl" style="--cx:${cx}px;--cy:${cy}px" d="${sector(cx, cy, 34, r1, a0, a1)}" fill="${fill}"/>` +
        `<text class="ro b n" x="${cx}" y="${cy - 2}" font-size="16" text-anchor="middle">${hourName(h)}</text>` +
        `<text class="ro n" x="${cx}" y="${cy + 16}" font-size="11" text-anchor="middle" style="fill:${DIM}">${compact(n)} messages</text></g>`
      )
    })
    .join('')
  const ticks = [0, 6, 12, 18]
    .map(h => {
      const [x, y] = polar(cx, cy, 128, (h / 24) * Math.PI * 2)
      return `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" font-size="10.5" class="dim" text-anchor="middle">${['12a', '6a', '12p', '6p'][h / 6] ?? ''}</text>`
    })
    .join('')
  const periods: [string, string, number][] = [
    ['🌙', 'Night  12–6 AM', sum(d.hours.slice(0, 6))],
    ['🌅', 'Morning  6 AM–12', sum(d.hours.slice(6, 12))],
    ['☀️', 'Afternoon  12–6 PM', sum(d.hours.slice(12, 18))],
    ['🌆', 'Evening  6 PM–12', sum(d.hours.slice(18, 24))],
  ]
  const tot = sum(periods.map(p => p[2]))
  const topP = Math.max(...periods.map(p => p[2]))
  const rows = periods
    .map(([emoji, name, n], i) => {
      const y = 82 + i * 52
      return (
        `<g class="f" style="animation-delay:${i * 80}ms"><text x="352" y="${y + 6}" font-size="20">${emoji}</text>` +
        `<text x="388" y="${y}" font-size="12.5" class="s">${esc(name)}</text>` +
        `<text x="700" y="${y}" font-size="12.5" class="n" text-anchor="end">${shareOf(n, tot)}</text>` +
        `<rect x="388" y="${y + 9}" width="312" height="6" rx="3" fill="#1d2230"/><rect x="388" y="${y + 9}" width="${Math.max(3, (n / topP) * 312).toFixed(1)}" height="6" rx="3" fill="${n === topP ? '#ffa27a' : '#c2593a'}"/></g>`
      )
    })
    .join('')
  const body =
    card(0.5, 0.5, 719, 312) + title('When you work', 'message activity by hour, all time') +
    wedges + ticks +
    `<g class="def"><text x="${cx}" y="${cy - 2}" font-size="17" class="b n" text-anchor="middle">${hourName(d.peakHour)}</text><text x="${cx}" y="${cy + 15}" font-size="10.5" class="dim" text-anchor="middle">peak hour</text></g>` +
    rows
  return frame(720, 314, body)
}

export const wrapped = (d: Dash) => {
  const top = d.allByModel.slice(0, 3)
  const night = d.peakHour < 5 || d.peakHour >= 22 ? '🦉 Night owl' : d.peakHour < 9 ? '🐦 Early bird' : d.peakHour < 18 ? '☕ Daytime coder' : '🌆 Evening coder'

  const dates: string[] = []
  for (let date = d.first; date <= d.today; date = addDays(date, 1)) dates.push(date)
  const vals = dates.map((date, i) => {
    const win = dates.slice(Math.max(0, i - 2), i + 1)
    return sum(win.map(x => d.total(x))) / win.length
  })
  const vmax = Math.max(1, ...vals)
  const px = (i: number) => (i / Math.max(1, vals.length - 1)) * 720
  const py = (v: number) => 420 - (v / vmax) * 82
  const line = vals.map((v, i) => `${i ? 'L' : 'M'}${px(i).toFixed(1)} ${py(v).toFixed(1)}`).join('')
  const area = `${line}L720 420L0 420Z`

  const podium = top
    .map(([id, n], i) => {
      const y = 262 + i * 28
      return (
        `<circle cx="394" cy="${y - 4}" r="5" fill="${d.color[id]}"/>` +
        `<text x="408" y="${y}" font-size="14" class="s">${esc(modelName(id))}</text>` +
        `<text x="690" y="${y}" font-size="14" class="n" text-anchor="end" style="fill:${DIM}">${compact(n)} · ${shareOf(n, d.allTotal)}</text>`
      )
    })
    .join('')
  const stat = (x: number, value: string, label: string) =>
    `<text x="${x}" y="240" font-size="26" class="b n">${esc(value)}</text><text x="${x}" y="259" font-size="10.5" class="dim s" letter-spacing="1">${label}</text>`

  const body =
    `<rect width="720" height="440" rx="22" fill="url(#wbg)"/>` +
    `<circle cx="610" cy="40" r="210" fill="url(#glow)"/>` +
    `<text x="36" y="52" font-size="11.5" class="s" letter-spacing="3" style="fill:#ffb58f">YOUR CLAUDE CODE</text>` +
    `<text x="36" y="76" font-size="12" class="dim">since ${esc(longDay(d.first))} · ${d.allSpan} days</text>` +
    `<text x="34" y="156" font-size="78" class="b n" fill="url(#ag)" style="fill:url(#ag)" letter-spacing="-2">${compact(d.allTotal)}</text>` +
    `<text x="36" y="184" font-size="15" class="dim">tokens, about <tspan class="s" style="fill:#e8eaf0">${d.hpTimes.toLocaleString('en-US')}×</tspan> the text of Harry Potter</text>` +
    stat(36, compact(d.allSessions), 'SESSIONS') +
    stat(160, String(d.allActive), 'ACTIVE DAYS') +
    stat(280, String(d.streakBest), 'DAY STREAK') +
    `<line x1="372" x2="372" y1="212" y2="318" stroke="#ffffff" stroke-opacity=".12"/>` +
    podium +
    `<text x="36" y="300" font-size="13" class="s">${night}<tspan class="dim"> · peaks at ${hourName(d.peakHour)}</tspan></text>` +
    (d.allBusiest ? `<text x="36" y="322" font-size="13" class="s">🏔 Biggest day<tspan class="dim"> · ${esc(shortDay(d.allBusiest[0]))}, ${compact(d.allBusiest[1])} tokens</tspan></text>` : '') +
    `<path d="${area}" fill="url(#ar)"/><path d="${line}" fill="none" stroke="${ACCENT}" stroke-width="2" stroke-linejoin="round"/>` +
    `<text x="684" y="52" font-size="11" class="dim" text-anchor="end">${esc(longDay(d.today))}</text>`
  const defs =
    `<linearGradient id="wbg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1b1233"/><stop offset=".6" stop-color="#0f1220"/><stop offset="1" stop-color="${BG}"/></linearGradient>` +
    `<radialGradient id="glow"><stop offset="0" stop-color="${ACCENT}" stop-opacity=".38"/><stop offset="1" stop-color="${ACCENT}" stop-opacity="0"/></radialGradient>`
  return frame(720, 440, body, defs)
}

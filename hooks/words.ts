import type { Limit } from '../types'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export const usd = (n: number) => (n >= 99.5 ? '$' + Math.round(n).toLocaleString('en-US') : '$' + n.toFixed(2))

export const limitName = (kind: string) => {
  if (kind === 'five_hour') return '5-hour limit'
  if (kind === 'seven_day') return 'Weekly limit'
  const model = kind.split(':')[1] ?? kind

  return `${model.charAt(0).toUpperCase()}${model.slice(1)} weekly limit`
}

export const when = (ts: number, now: number) => {
  const d = new Date(ts * 1000)
  const minutes = d.getMinutes() ? ':' + String(d.getMinutes()).padStart(2, '0') : ''
  const time = `${d.getHours() % 12 || 12}${minutes} ${d.getHours() < 12 ? 'AM' : 'PM'}`

  return d.toDateString() === new Date(now * 1000).toDateString() ? time : `${DAYS[d.getDay()]} ${time}`
}

/** One line on where a limit is heading, the same words the page uses. */
export const outlook = (l: Limit, now: number) => {
  const resets = when(l.resets_at, now)
  if (l.resets_at <= now) return `Reset ${resets}`
  if (l.full_at && l.full_at > now) return `Runs out ${when(l.full_at, now)} at this pace, resets ${resets}`
  if (l.projected && l.projected <= 100) return `On pace for ${l.projected}% by ${resets}`

  return `Resets ${resets}`
}

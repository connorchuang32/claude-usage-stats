export type Limit = {
  kind: string
  ts: number
  percent: number
  resets_at: number
  expired: boolean
  projected?: number
  full_at?: number
  users: [string, number][]
}
/** What `usage.py summary` prints. */
export type Summary = {
  now: number
  progress: number
  limits: Limit[]
  today: number
  month: number
  session: number
}
export type Status = 'idle' | 'busy' | 'failed'

declare module 'claude-code' {
  interface PluginState {
    'usage-stats': {
      summary: Shaped<Summary | null>
      status: Status
    }
  }
}

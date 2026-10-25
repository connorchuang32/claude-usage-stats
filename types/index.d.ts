export type RangeKey = '7' | '30' | '90' | 'all'
export type TabKey = 'overview' | 'trends' | 'models' | 'wrapped'
export type LiveScan = {
  days: Record<string, Record<string, number>>
  sessions: Record<string, number>
  at: number
}

declare module 'claude-code' {
  interface PluginState {
    'usage-stats': {
      tab: TabKey
      range: RangeKey
      hidden: string[]
      live: LiveScan | null
      status: 'idle' | 'busy' | 'failed'    }
  }
}

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { LiveScan, RangeKey, TabKey } from '../types'
import { clock, compact, derive, facts, heatmap, hero, longDay, modelName, models, trends, types, wrapped } from './dash'
import type { Stats } from './dash'

const PANE = 'usage-stats'
const tab = atom({ plugin: 'usage-stats', key: 'tab' } as const, 'overview' as TabKey)
const range = atom({ plugin: 'usage-stats', key: 'range' } as const, '30' as RangeKey)
const hidden = atom({ plugin: 'usage-stats', key: 'hidden' } as const, [] as string[])
const live = atom({ plugin: 'usage-stats', key: 'live' } as const, null as LiveScan | null)
const status = atom({ plugin: 'usage-stats', key: 'status' } as const, 'idle' as 'idle' | 'busy' | 'failed')
const TABS: [TabKey, string][] = [
  ['overview', 'Overview'],
  ['trends', 'Trends'],
  ['models', 'Models'],
  ['wrapped', 'Wrapped'],
]
const RANGES: [RangeKey, string][] = [
  ['7', '7d'],
  ['30', '30d'],
  ['90', '90d'],
  ['all', 'All'],
]

const localToday = () => {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')

  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

type Ctx = EngineInterface

const loadStats = async ($: Ctx): Promise<Stats> => {
  const home = await $.env.get('HOME')

  return JSON.parse(await $.fs.read(`${home}/.claude/stats-cache.json`))
}

// The CLI's stats cache stops at its last run; the scanner adds the days since from the transcripts.
const refresh = async ($: Ctx) => {
  await update($, status, () => 'busy')
  try {
    const home = await $.env.get('HOME')
    const stats = await loadStats($)
    const since = new Date(Date.parse(stats.lastComputedDate + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
    const out = await $.process.run(['/usr/bin/env', 'python3', '-I', `${$.plugin.root}/scan.py`, `${home}/.claude/projects`, since], { timeoutMs: 180000 })
    if (out.exitCode !== 0) throw new Error(out.stderr)
    const scan = JSON.parse(out.stdout)
    await update($, live, () => ({ days: scan.days, sessions: scan.sessions, at: Date.now() }))
    await update($, status, () => 'idle')
  } catch {
    await update($, status, () => 'failed')
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'usage-stats',
      description: 'Open the usage dashboard: heat map, trends, models and a year-in-review card',
    })

    return next(e)
  })

  on('command.run', { command: 'usage-stats' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Usage' })
    void refresh($)

    return { text: 'Usage dashboard opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button } = table
    if (!('Svg' in table)) {
      return (
        <Box padding="md">
          <Text dimColor>The usage dashboard draws charts, which this surface cannot show. Open it in the desktop app.</Text>
        </Box>
      )
    }
    const { Svg } = table
    // The pane caps an Svg's height unless it is sized, so each chart is drawn at its own pixel size.
    const pic = (source: string, alt: string) => {
      const box = /viewBox="0 0 (\d+) (\d+)"/.exec(source)

      return <Svg isInteractive source={source} alt={alt} width={Number(box?.[1])} height={Number(box?.[2])} />
    }
    const [view, pick, off, scan, busy] = await Promise.all([read($, tab), read($, range), read($, hidden), read($, live), read($, status)])

    let stats: Stats
    try {
      stats = await loadStats($)
    } catch {
      return (
        <Box padding="lg" backgroundColor="#0b0d12">
          <Text color="#8b92a5">No stats cache yet. Run /stats once in the terminal CLI, then reopen this pane.</Text>
        </Box>
      )
    }

    const d = derive(stats, scan, pick, off, localToday())
    const chip = (key: string, label: string, active: boolean, onPress: () => void) => (
      <Button key={key} onPress={onPress}>
        <Text color={active ? '#0b0d12' : '#c9ced9'} backgroundColor={active ? '#d97757' : '#1c202b'} bold={active}>
          {` ${label} `}
        </Text>
      </Button>
    )
    const modelChip = (id: string) => {
      const isOn = !off.includes(id)

      return (
        <Button key={id} onPress={() => update($, hidden, list => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]))}>
          <Text color={isOn ? d.color[id] : '#4b5263'}>● </Text>
          <Text color={isOn ? '#e8eaf0' : '#4b5263'} strikethrough={!isOn}>{`${modelName(id)}  `}</Text>
        </Button>
      )
    }
    const saveCard = async () => {
      const home = await $.env.get('HOME')
      const path = `${home}/Downloads/claude-code-wrapped.svg`
      await $.fs.write(path, wrapped(d))
      $.ui.toast(`Saved your card to ${path}`)
    }

    const note =
      busy === 'busy'
        ? '⟳ Reading your transcripts for the latest days…'
        : busy === 'failed'
          ? 'Could not scan transcripts; showing the stats cache only.'
          : scan
            ? `Live through ${longDay(d.today)}`
            : `Stats cache through ${longDay(stats.lastComputedDate)}`

    const isWrapped = view === 'wrapped'

    return (
      <Box flexDirection="column" gap="md" padding="md" backgroundColor="#0b0d12">
        <Box gap="lg" flexWrap="wrap" alignItems="center">
          <Box gap="xs">{TABS.map(([k, label]) => chip(k, label, view === k, () => update($, tab, () => k)))}</Box>
          {!isWrapped && <Box gap="xs">{RANGES.map(([k, label]) => chip('r' + k, label, pick === k, () => update($, range, () => k)))}</Box>}
          <Button key="refresh" onPress={() => refresh($)}>
            <Text color="#8b92a5">{busy === 'busy' ? '⟳ refreshing' : '↻ refresh'}</Text>
          </Button>
        </Box>

        {!isWrapped && (
          <Box gap="xs" flexWrap="wrap">
            {d.ids.slice(0, 10).map(modelChip)}
          </Box>
        )}

        {view === 'overview' && (
          <Box flexDirection="column" gap="md">
            {pic(heatmap(d), 'Heat map of daily token usage')}
            {pic(hero(d), `${compact(d.rangeTotal)} tokens, ${d.rangeSessions} sessions`)}
            {pic(facts(d), 'Fun facts about your usage')}
          </Box>
        )}
        {view === 'trends' && (
          <Box flexDirection="column" gap="md">
            {pic(hero(d), 'Totals for the selected range')}
            {pic(trends(d), 'Stacked token usage by model over time')}
          </Box>
        )}
        {view === 'models' && (
          <Box flexDirection="column" gap="md">
            {pic(models(d), 'Share of tokens by model')}
            {pic(types(d), 'Share of tokens by type')}
            {pic(clock(d), 'Message activity by hour of day')}
          </Box>
        )}
        {isWrapped && (
          <Box flexDirection="column" gap="md">
            {pic(wrapped(d), 'Your Claude Code year in review card')}
            <Box gap="md" alignItems="center">
              <Button key="save" onPress={saveCard}>
                <Text color="#0b0d12" backgroundColor="#d97757" bold>
                  {' ⬇ Save card as SVG '}
                </Text>
              </Button>
              <Text color="#8b92a5">Saves to Downloads, or just screenshot it.</Text>
            </Box>
          </Box>
        )}

        <Text color="#6b7385">{note}</Text>
      </Box>
    )
  })
}

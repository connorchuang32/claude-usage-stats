import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Status, Summary } from '../types'
import { limitName, outlook, usd, when } from './words'

const PANE = 'usage-stats'
const summary = atom({ plugin: 'usage-stats', key: 'summary' } as const, null as Summary | null, { shape: 'summary-1' })
const status = atom({ plugin: 'usage-stats', key: 'status' } as const, 'idle' as Status)

type Ctx = EngineInterface
type Reading = { kind?: string; label?: string; percentUsed: number; resetsAt?: string }

const engine = ($: Ctx, args: string[], stdin?: string) =>
  $.process.run(['/usr/bin/env', 'python3', '-B', `${$.plugin.root}/engine/usage.py`, ...args], {
    timeoutMs: 600000,
    ...(stdin === undefined ? {} : { stdin }),
  })

/** The desktop app knows every limit, per-model ones too; a terminal session knows the 5-hour and weekly ones. */
const readings = async ($: Ctx): Promise<readonly Reading[]> => {
  try {
    const got = await $.mcp.call('ccd_session_mgmt', 'get_usage')
    const block = got.content.find(b => b.type === 'text')
    const plan = JSON.parse(block && 'text' in block ? String(block.text) : '{}').plan
    if (plan?.windows?.length) return plan.windows
  } catch {
    // Not in the desktop app.
  }

  return (await $.session.usage()).rateLimits
}

const saveLimits = async ($: Ctx, list?: readonly Reading[]) => {
  const now = list ?? (await readings($))
  if (now.length) await engine($, ['limits'], JSON.stringify(now))
}

const refresh = async ($: Ctx) => {
  if ((await read($, status)) === 'busy') return
  await update($, status, () => 'busy')
  try {
    await saveLimits($)
    const out = await engine($, ['summary', await $.session.id()])
    if (out.exitCode !== 0) throw new Error(out.stderr)
    const fresh: Summary = JSON.parse(out.stdout)
    await update($, summary, () => fresh)
    await update($, status, () => 'idle')
  } catch {
    await update($, status, () => 'failed')
  }
}

const openPage = async ($: Ctx) => {
  const out = await engine($, ['open'])
  if (out.exitCode !== 0) $.ui.toast('The dashboard could not start. It needs python3.')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // A reload can land in the middle of a refresh, which then never finishes.
    await update($, status, () => 'idle')
    await $.command.register({ name: 'usage-stats', description: 'See your limits and what is using them, and open the full dashboard' })

    return next(e)
  })

  on('command.run', { command: 'usage-stats' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Usage' })
    void refresh($)

    return { text: 'Usage opened.' }
  })

  // Each reading becomes a point on the page's limit chart.
  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits')) {
      void (async () => {
        const seen = await read($, summary)
        if (seen && (await $.clock.now()) / 1000 - seen.now > 60) await refresh($)
        else await saveLimits($)
      })().catch(() => {})
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const [data, state, clock] = await Promise.all([read($, summary), read($, status), $.clock.now()])
    const now = clock / 1000
    const isTerminal = e.surface === 'terminal'

    const line = (name: string, value: string, isStrong = false) => (
      <Box justifyContent="space-between" gap="md">
        <Text wrap="truncate">{name}</Text>
        <Text bold={isStrong} tabular>
          {value}
        </Text>
      </Box>
    )
    const level = (percent: number, isOver: boolean) => (
      <Box backgroundColor={isTerminal ? 'userMessageBackground' : 'promptBorder'} height={isTerminal ? 1 : 0.3} width="100%">
        <Box backgroundColor={isOver ? 'error' : 'text'} height={isTerminal ? 1 : 0.3} width={`${Math.max(1, Math.min(100, Math.round(percent)))}%`} />
      </Box>
    )
    const page = (
      <Button key="open" variant="primary" onPress={() => openPage($)}>
        Open dashboard
      </Button>
    )

    if (!data) {
      return (
        <Box flexDirection="column" gap="md" padding="md">
          <Text>
            {state === 'failed'
              ? 'Could not read your usage. This needs python3.'
              : 'Reading your history. The first time takes a few minutes, and you can open the dashboard while it fills in.'}
          </Text>
          <Box>{page}</Box>
        </Box>
      )
    }

    const live = data.limits.filter(l => l.resets_at > now)
    const tightest = [...live].sort((a, b) => (b.projected ?? b.percent) - (a.projected ?? a.percent))[0]

    return (
      <Box flexDirection="column" gap="lg" padding="md">
        {data.limits.length === 0 && <Text>No limit reading yet. Send a message and it shows up here.</Text>}
        {data.limits.map(l => (
          <Box flexDirection="column" gap="xs">
            {l.resets_at > now ? line(limitName(l.kind), `${Math.round(l.percent)}%`, true) : line(limitName(l.kind), `Reset ${when(l.resets_at, now)}`)}
            {l.resets_at > now && level(l.percent, l.full_at !== undefined)}
            {l.resets_at > now && <Text color={l.full_at ? 'error' : undefined}>{outlook(l, now)}</Text>}
          </Box>
        ))}
        {tightest && tightest.users.length > 0 && (
          <Box flexDirection="column" gap="xs">
            <Text bold>{`What's using the ${limitName(tightest.kind)}`}</Text>
            {tightest.users.map(([name, points]) => line(name, points < 1 ? 'under 1%' : `${Math.round(points)}%`))}
          </Box>
        )}
        <Box flexDirection="column" gap="xs">
          <Text bold>Cost at API prices, estimated</Text>
          {line('This session', usd(data.session))}
          {line('Today', usd(data.today))}
          {line('Last 30 days', usd(data.month))}
        </Box>
        <Box gap="sm">
          {page}
          <Button key="refresh" onPress={() => refresh($)}>
            {state === 'busy' ? 'Refreshing' : 'Refresh'}
          </Button>
        </Box>
        {state === 'failed' && <Text color="error">The last refresh failed.</Text>}
      </Box>
    )
  })
}

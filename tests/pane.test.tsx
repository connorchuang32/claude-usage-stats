import { expect, test } from 'claude-code/testing'

import { outlook, usd } from '../hooks/words'

const NOW = Math.floor(Date.now() / 1000)
const PANE = {
  plugin: 'usage-stats',
  component: 'Pane',
  requestId: 'usage-stats',
  props: { title: 'Usage', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const
const LIMIT = { kind: 'five_hour', ts: NOW, percent: 80, resets_at: NOW + 7200, expired: false, projected: 140, full_at: NOW + 3600, users: [['app', 60]] as [string, number][] }
const SUMMARY = { now: NOW, progress: 1, limits: [LIMIT], today: 12.5, month: 4137, session: 1.25 }

test('the command shows limits, saves the reading and opens the page', async ($, on) => {
  const ran: { argv: readonly string[]; stdin?: string }[] = []
  on('command.register', () => ({ value: { command: 'usage-stats' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.id', () => ({ value: 's1' }))
  on('clock.now', () => ({ value: NOW * 1000 }))
  on('mcp.call', () => ({
    value: { isError: false, content: [{ type: 'text', text: JSON.stringify({ plan: { windows: [{ label: 'Weekly · Fable', percentUsed: 8, resetsAt: '2026-12-26T14:00:00.000Z' }] } }) }] },
  }))
  on('process.run', (_, e) => {
    ran.push({ argv: e.argv, stdin: e.init?.stdin as string | undefined })

    return { value: { exitCode: 0, stdout: e.argv.includes('summary') ? JSON.stringify(SUMMARY) : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Reading your history/ })) !== undefined).toBe(true)
  await $.command.run({ command: 'usage-stats', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  for (let i = 0; i < 50 && !(await ui.find({ type: 'Text', text: /Runs out/ })); i++) await Promise.resolve()

  expect((await ui.find({ type: 'Text', text: /^80%$/ }))?.text).toBe('80%')
  expect((await ui.find({ type: 'Text', text: /4,137/ }))?.text).toBe('$4,137')
  expect(ran.find(r => r.argv.includes('limits'))?.stdin?.includes('Fable')).toBe(true)
  expect(ran.find(r => r.argv.includes('summary'))?.argv.at(-1)).toBe('s1')
  await ui.unmount()

  const terminal = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await terminal.find({ type: 'Text', text: /Runs out/ })) !== undefined).toBe(true)
  await terminal.unmount()
})

test('words', () => {
  expect(usd(4137.4)).toBe('$4,137')
  expect(usd(1.2)).toBe('$1.20')
  expect(outlook(LIMIT, NOW).startsWith('Runs out')).toBe(true)
  expect(outlook({ ...LIMIT, full_at: undefined, projected: 90 }, NOW).startsWith('On pace for 90% by')).toBe(true)
  expect(outlook({ ...LIMIT, resets_at: NOW - 60 }, NOW).startsWith('Reset ')).toBe(true)
})

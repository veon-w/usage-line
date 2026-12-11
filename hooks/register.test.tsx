import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

type On = Parameters<TestBody>[1]

const BAND = {
  plugin: 'usage-line',
  component: 'AbovePrompt',
  surface: 'terminal',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 150,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const NOW = Date.parse('2026-12-10T12:00:00Z')
const MIN = 60_000

/** Seeds the session's values as an earlier load left them. */
function seed(on: On, values: Record<string, unknown>) {
  on('state.get', ($, e, next) =>
    e.key in values ? { value: { value: values[e.key], version: 1 } } : next(e),
  )
}

const week = { percent: 18, resetsAt: '2026-12-13T16:00:00Z' }

test('model · effort | 5h and weekly bars with countdowns; fresh figures show no age', async ($, on) => {
  seed(on, {
    limits: { fiveHour: { percent: 42, resetsAt: '2026-12-10T14:13:00Z' }, sevenDay: week, fetchedAt: NOW - 2 * MIN },
    model: 'claude-opus-5-5',
    effort: 'max',
    now: NOW,
  })
  const ui = await $.ui.mount(BAND)
  const line = (await ui.find({ type: 'Text', text: /Opus/ }))?.text ?? ''

  expect(line.startsWith('Opus 5.5 · max │ 5h ')).toBe(true)
  expect(line).toContain(' 42%  ↻ 2h13m    7d ')
  expect(line).toContain(' 18%  ↻ 3d04h')
  expect(line).not.toContain('前更新')
  expect(line).not.toContain('|')
  await ui.unmount()
})

test('a plan without the 5-hour window; stale figures say how old they are', async ($, on) => {
  seed(on, {
    limits: { fiveHour: null, sevenDay: week, fetchedAt: NOW - 3 * 60 * MIN },
    model: 'claude-opus-5-5',
    effort: 'high',
    now: NOW,
  })
  const ui = await $.ui.mount(BAND)
  const line = (await ui.find({ type: 'Text', text: /Opus/ }))?.text ?? ''

  expect(line).not.toContain('5h ')
  expect(line).toContain('│ 7d ')
  expect(line.endsWith(' 18%  ↻ 3d04h   3小時前更新')).toBe(true)
  await ui.unmount()
})

test('a window past its reset shows as reset', async ($, on) => {
  seed(on, {
    limits: { fiveHour: null, sevenDay: { percent: 90, resetsAt: '2026-12-10T11:00:00Z' }, fetchedAt: NOW - 2 * 60 * MIN },
    model: 'claude-opus-5-5',
    now: NOW,
  })
  const ui = await $.ui.mount(BAND)
  const line = (await ui.find({ type: 'Text', text: /Opus/ }))?.text ?? ''

  expect(line).toContain(' 0%   ↻ 已重置')
  await ui.unmount()
})

test('a narrow terminal drops the bars, not the figures', async ($, on) => {
  seed(on, {
    limits: { fiveHour: { percent: 42, resetsAt: '2026-12-10T14:13:00Z' }, sevenDay: week, fetchedAt: NOW },
    model: 'claude-opus-5-5',
    effort: 'max',
    now: NOW,
  })
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns: 60 } })
  const line = (await ui.find({ type: 'Text', text: /Opus/ }))?.text ?? ''

  expect(line).not.toContain('█')
  expect(line).toContain('5h  42%')
  await ui.unmount()
})

test('/effort shows at once', async ($, on) => {
  seed(on, { model: 'claude-opus-5-5', now: NOW })
  on('command.run', () => ({
    text: 'Set effort level to max (this session only): Maximum capability with deepest reasoning.',
  }))

  await $.command.run({
    command: 'effort',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  })
  const ui = await $.ui.mount(BAND)

  expect((await ui.find({ type: 'Text', text: /Opus/ }))?.text).toBe('Opus 5.5 · max')
  await ui.unmount()
})

for (const [percent, color] of [
  [42, 'success'],
  [75, 'warning'],
  [95, 'error'],
] as const) {
  test(`a ${percent}% bar is one solid ${color}, its figure too`, async ($, on) => {
    seed(on, {
      limits: { fiveHour: null, sevenDay: { percent, resetsAt: '2026-12-13T16:00:00Z' }, fetchedAt: NOW },
      model: 'claude-opus-5-5',
      now: NOW,
    })
    const ui = await $.ui.mount(BAND)
    const cells = await ui.findAll({ type: 'Text', text: /^[█▏▎▍▌▋▊▉]$/ })
    const filled = cells.map(c => c.props.color).filter(c => c !== 'subtle')

    expect(cells).toHaveLength(10)
    expect([...new Set(filled)]).toEqual([color])
    expect((await ui.find({ type: 'Text', text: new RegExp(`^ ${percent}%`) }))?.props.color).toBe(color)
    await ui.unmount()
  })
}

test('the line sits in a rounded frame, one empty row below the transcript', async ($, on) => {
  seed(on, { model: 'claude-opus-5-5', now: NOW })
  const ui = await $.ui.mount(BAND)
  const [outer, frame] = await ui.findAll({ type: 'Box' })

  expect(outer?.props.marginTop).toBe(1)
  expect(frame?.props.borderStyle).toBe('round')
  expect(frame?.props.borderColor).toBe('promptBorder')
  expect((await ui.find({ type: 'Text', text: /Opus/ }))?.text).toBe('Opus 5.5')
  await ui.unmount()
})

test('the bars leave room for the frame', async ($, on) => {
  // the text takes 14 + 3 + 3 + 5 + 8 = 33 cells: 40 columns less the frame's 4 leave 3, too few for a bar
  seed(on, {
    limits: { fiveHour: null, sevenDay: week, fetchedAt: NOW },
    model: 'claude-opus-5-5',
    effort: 'max',
    now: NOW,
  })
  const narrow = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns: 40 } })
  expect((await narrow.find({ type: 'Text', text: /Opus/ }))?.text).not.toContain('█')
  await narrow.unmount()

  // 45 columns less the frame's 4 and the text's 33 leave 8: an 8-cell bar
  const roomy = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns: 45 } })
  expect(await roomy.findAll({ type: 'Text', text: /^[█▏▎▍▌▋▊▉]$/ })).toHaveLength(8)
  await roomy.unmount()
})

for (const [effort, color] of [
  ['low', undefined],
  ['medium', undefined],
  ['high', undefined],
  ['xhigh', 'warning'],
  ['max', 'error'],
] as const) {
  test(`effort ${effort} is ${color ?? 'plain'}`, async ($, on) => {
    seed(on, { model: 'claude-opus-5-5', effort, now: NOW })
    const ui = await $.ui.mount(BAND)

    expect((await ui.find({ type: 'Text', text: new RegExp(`^${effort}$`) }))?.props.color).toBe(color)
    await ui.unmount()
  })
}

test('below 100% the last cell never fills', async ($, on) => {
  seed(on, {
    limits: { fiveHour: null, sevenDay: { percent: 99.6, resetsAt: '2026-12-13T16:00:00Z' }, fetchedAt: NOW },
    model: 'claude-opus-5-5',
    now: NOW,
  })
  const ui = await $.ui.mount(BAND)
  const cells = await ui.findAll({ type: 'Text', text: /^[█▏▎▍▌▋▊▉]$/ })

  expect(cells.at(-1)?.text).toBe('▉')
  await ui.unmount()
})

test("another mod's content stays, below the line", async ($, on) => {
  seed(on, { model: 'claude-opus-5-5', now: NOW })
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>other mod</Text>
  })
  const ui = await $.ui.mount(BAND)

  expect((await ui.find({ type: 'Text', text: /Opus/ }))?.text).toBe('Opus 5.5')
  expect(await ui.find({ type: 'Text', text: 'other mod' })).toBeTruthy()
  await ui.unmount()
})

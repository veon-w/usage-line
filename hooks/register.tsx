import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Limits } from '../types'
import {
  BAR_CELLS,
  PARTIALS,
  barEighths,
  cellWidth,
  chooseModel,
  effortColor,
  formatAge,
  formatEffort,
  formatLeft,
  fromApi,
  fromHeaders,
  hasReset,
  levelColor,
  parseEffort,
  prettyModel,
  sameModel,
} from './format'

/** Redraw countdowns this often; local only, so it runs while idle too. */
const TICK_MS = 30_000
/** Re-read usage this often while the session is in use. */
const POLL_MS = 5 * 60_000
/** No prompt or turn for this long: the session is idle and stops polling. */
const IDLE_MS = 15 * 60_000
/** Figures older than this say how old they are. */
const STALE_MS = 60 * 60_000
/** The rounded frame around the line: its theme color, and the cells its borders and padding take. */
const FRAME_COLOR = 'promptBorder'
const FRAME_CELLS = 4

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
/** Shared by every session: an idle one shows what an active one read. */
const STORE_KEY = 'limits'

const limitsAtom = atom({ plugin: 'usage-line', key: 'limits' } as const, null)
const modelAtom = atom({ plugin: 'usage-line', key: 'model' } as const, null)
const effortAtom = atom({ plugin: 'usage-line', key: 'effort' } as const, null)
const nowAtom = atom({ plugin: 'usage-line', key: 'now' } as const, 0)

/** This load's bookkeeping; a hot reload starts it over. */
const run = {
  timer: undefined as Timer | undefined,
  isWorking: false,
  lastActiveAt: 0,
  lastAttemptAt: 0,
  lastResponseAt: 0,
  isFetching: false,
}

// ── engine work ───────────────────────────────────────────────────────────

async function markActive($: EngineInterface) {
  run.lastActiveAt = await $.clock.now()
}

async function setModel($: EngineInterface, id: string): Promise<string> {
  const current = await read($, modelAtom)
  const chosen = chooseModel(current, id)
  if (chosen !== current) await update($, modelAtom, () => chosen)
  return chosen
}

async function setEffort($: EngineInterface, effort: string | null) {
  if (effort && (await read($, effortAtom)) !== effort) await update($, effortAtom, () => effort)
}

async function effortFromSettings($: EngineInterface, model: string): Promise<string | null> {
  const settings = (await $.settings.read()) as {
    effortLevel?: unknown
    modelSettings?: Record<string, { effortLevel?: unknown } | undefined>
  }
  let effort = formatEffort(settings.effortLevel)
  for (const [key, value] of Object.entries(settings.modelSettings ?? {})) {
    if (sameModel(key, model)) effort = formatEffort(value?.effortLevel) ?? effort
  }
  return effort
}

/** Keeps the newest figures, in this session and in the shared store. */
async function setLimits($: EngineInterface, limits: Limits) {
  const current = await read($, limitsAtom)
  if (!current || current.fetchedAt < limits.fetchedAt) await update($, limitsAtom, () => limits)
  const stored = (await $.store.get(STORE_KEY)) as Limits | undefined
  if (!stored || stored.fetchedAt < limits.fetchedAt) await $.store.set(STORE_KEY, limits)
}

/** Picks up what another session read since. */
async function adoptStored($: EngineInterface) {
  const stored = (await $.store.get(STORE_KEY)) as Limits | undefined
  if (!stored?.fetchedAt) return
  const current = await read($, limitsAtom)
  if (!current || current.fetchedAt < stored.fetchedAt) await update($, limitsAtom, () => stored)
}

/** Reads the plan's usage through the session's own claude.ai sign-in. */
async function poll($: EngineInterface) {
  if (run.isFetching) return
  run.isFetching = true
  try {
    run.lastAttemptAt = await $.clock.now()
    const auth = await $.session.authorize()
    if (!auth || auth.kind !== 'bearer') return
    const r = await $.http.fetch(USAGE_URL, {
      auth: auth.handle,
      headers: { 'anthropic-beta': 'oauth-2025-04-20' },
      timeoutMs: 10_000,
    })
    if (!r.ok) return
    const body = JSON.parse(r.text) as Record<string, unknown>
    const fiveHour = fromApi(body.five_hour)
    const sevenDay = fromApi(body.seven_day)
    if (fiveHour || sevenDay) await setLimits($, { fiveHour, sevenDay, fetchedAt: await $.clock.now() })
  } catch {
    // offline, or the endpoint moved: the last figures stay and their age shows
  } finally {
    run.isFetching = false
  }
}

/** Polls unless the figures, this session's or another's, are younger than maxAge. */
async function refreshIfOlder($: EngineInterface, maxAge: number) {
  await adoptStored($)
  const limits = await read($, limitsAtom)
  const now = await $.clock.now()
  if (!limits || now - limits.fetchedAt >= maxAge || hasReset(limits, now)) await poll($)
}

async function tick($: EngineInterface) {
  const now = await $.clock.now()
  await update($, nowAtom, () => now)
  // a turn whose end never arrived should not keep the session busy forever
  if (run.isWorking && now - run.lastActiveAt > 3 * 3_600_000) run.isWorking = false
  const isActive = run.isWorking || now - run.lastActiveAt < IDLE_MS
  if (isActive && now - run.lastAttemptAt >= POLL_MS) await refreshIfOlder($, POLL_MS)
  else await adoptStored($)
}

// ── hooks ─────────────────────────────────────────────────────────────────

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await markActive($)
    run.timer?.cancel()
    run.timer = $.clock.every(TICK_MS, () => void tick($))
    await update($, nowAtom, () => run.lastActiveAt)

    const model = await setModel($, await $.session.model())
    // effort lives in the session's state: a reload keeps a /effort set earlier
    if (!(await read($, effortAtom))) await setEffort($, await effortFromSettings($, model).catch(() => null))
    void refreshIfOlder($, 60_000)

    return next(e)
  })

  on('session.end', ($, e, next) => {
    // /clear goes on without a new session.start, so its timer stays
    if (e.reason !== 'clear') {
      run.timer?.cancel()
      run.timer = undefined
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const wasIdle = (await $.clock.now()) - run.lastActiveAt >= IDLE_MS
    await markActive($)
    if (wasIdle) void refreshIfOlder($, 2 * 60_000)
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) run.isWorking = true
    await markActive($)
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      await setEffort($, formatEffort(e.effort))
      await setModel($, e.model)
    }
    const result = yield* next(e)
    run.lastResponseAt = await $.clock.now()
    run.lastActiveAt = run.lastResponseAt
    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) run.isWorking = false
    await markActive($)
    return next(e)
  })

  // /effort and /model show at once, not at the next request
  on('command.run', { command: 'effort' }, async ($, e, next) => {
    const result = await next(e)
    await setEffort($, parseEffort(result.text) ?? parseEffort(e.args))
    return result
  })

  on('command.run', { command: 'model' }, async ($, e, next) => {
    const result = await next(e)
    await setModel($, await $.session.model())
    return result
  })

  // Every API response reports the windows in its headers: free, fresh figures.
  on('session.measure', async ($, e, next) => {
    const five = fromHeaders(e.rateLimits, 'five_hour')
    const week = fromHeaders(e.rateLimits, 'seven_day')
    if ((five || week) && run.lastResponseAt) {
      const prev = await read($, limitsAtom)
      // which windows the plan has is the usage endpoint's call; headers refresh those
      await setLimits($, {
        fiveHour: prev ? prev.fiveHour && (five ?? prev.fiveHour) : (five ?? null),
        sevenDay: prev ? prev.sevenDay && (week ?? prev.sevenDay) : (week ?? null),
        fetchedAt: run.lastResponseAt,
      })
    }
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const limits = await read($, limitsAtom)
    const model = await read($, modelAtom)
    const effort = await read($, effortAtom)
    if (!model && !limits) return next(e)

    // what other mods draw here goes below the line, not lost
    const below = await next(e)
    const { Box, Text } = $.ui.resolve(e)
    const now = (await read($, nowAtom)) || limits?.fetchedAt || 0

    const windows = [
      { label: '5h', w: limits?.fiveHour },
      { label: '7d', w: limits?.sevenDay },
    ].flatMap(({ label, w }) => {
      if (!w) return []
      const at = w.resetsAt ? Date.parse(w.resetsAt) : Number.NaN
      const isReset = at <= now
      const left = Number.isNaN(at) ? '' : isReset ? '已重置' : formatLeft(at - now)
      return [{ label, percent: isReset ? 0 : w.percent, left }]
    })

    const head = `${model ? prettyModel(model) : ''}${effort ? ` · ${effort}` : ''}`
    const age = limits && now - limits.fetchedAt >= STALE_MS ? formatAge(now - limits.fetchedAt) : ''
    const texts = windows.map((x, i) => {
      const left = x.left && i < windows.length - 1 ? x.left.padEnd(6) : x.left
      return {
        label: `${x.label} `,
        pct: ` ${`${Math.round(x.percent)}%`.padEnd(4)}`,
        left: left ? ` ↻ ${left}` : '',
      }
    })

    // the bars get whatever width the text leaves, up to BAR_CELLS each
    const textWidth = cellWidth(
      head + (windows.length ? ' │ ' : '') + texts.map(t => t.label + t.pct + t.left).join('   ') + (age ? `   ${age}` : ''),
    )
    const room = e.props.bodyColumns - FRAME_CELLS - textWidth
    const fit = windows.length ? Math.floor(room / windows.length) : 0
    const cells = fit >= 4 ? Math.min(BAR_CELLS, fit) : 0

    const bar = (percent: number) => {
      const color = levelColor(percent)
      return barEighths(percent, cells).map(eighths => {
        if (eighths === 8) return <Text color={color}>█</Text>
        if (eighths === 0) return <Text color="subtle">█</Text>
        return (
          <Text color={color} backgroundColor="subtle">
            {PARTIALS[eighths]}
          </Text>
        )
      })
    }

    const parts = []
    if (model) parts.push(<Text bold>{prettyModel(model)}</Text>)
    if (effort) {
      const color = effortColor(effort)
      parts.push(<Text dimColor> · </Text>, color ? <Text color={color}>{effort}</Text> : <Text>{effort}</Text>)
    }
    if (windows.length) parts.push(<Text dimColor> │ </Text>)
    windows.forEach((x, i) => {
      const t = texts[i]
      if (!t) return
      if (i > 0) parts.push(<Text>{'   '}</Text>)
      parts.push(<Text dimColor>{t.label}</Text>, ...bar(x.percent))
      parts.push(
        <Text color={levelColor(x.percent)} bold>
          {t.pct}
        </Text>,
      )
      if (t.left) parts.push(<Text dimColor>{t.left}</Text>)
    })
    if (age) parts.push(<Text color="warning">{`   ${age}`}</Text>)

    // a rounded frame fitted to the line keeps it apart from the transcript;
    // one empty row above it, the least a terminal can space
    return (
      <Box flexDirection="column" marginTop={1}>
        <Box borderStyle="round" borderColor={FRAME_COLOR} paddingX={1}>
          <Text wrap="truncate-end">{parts}</Text>
        </Box>
        {below}
      </Box>
    )
  })
}

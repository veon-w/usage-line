import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionRateLimit, Timer } from 'claude-code'

import type { Limits, UsageWindow } from '../types'

/** Redraw countdowns this often; local only, so it runs while idle too. */
const TICK_MS = 30_000
/** Re-read usage this often while the session is in use. */
const POLL_MS = 5 * 60_000
/** No prompt or turn for this long: the session is idle and stops polling. */
const IDLE_MS = 15 * 60_000
/** Figures older than this say how old they are. */
const STALE_MS = 60 * 60_000
const BAR_CELLS = 10
/** The bar turns yellow from this share used, and red from the next. */
const YELLOW_FROM = 50
const RED_FROM = 80
/** Effort's colors, the theme's own: high and xhigh share one, max has its own, below high stays plain. */
const EFFORT_HIGH_COLOR = 'suggestion'
const EFFORT_MAX_COLOR = 'claude'
/** The rounded frame around the line: its theme color, and the cells its borders and padding take. */
const FRAME_COLOR = 'promptBorder'
const FRAME_CELLS = 4

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
/** Shared by every session: an idle one shows what an active one read. */
const STORE_KEY = 'limits'
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'auto']
const PARTIALS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉']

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

// ── formatting ────────────────────────────────────────────────────────────

/** One solid color per bar, the theme's own: green, yellow, red by share used. */
function levelColor(percent: number): 'success' | 'warning' | 'error' {
  return percent >= RED_FROM ? 'error' : percent >= YELLOW_FROM ? 'warning' : 'success'
}

function effortColor(effort: string): string | undefined {
  if (effort === 'max') return EFFORT_MAX_COLOR
  if (effort === 'high' || effort === 'xhigh') return EFFORT_HIGH_COLOR
  return undefined
}

function stripTag(id: string): string {
  return id.replace(/\[.*?\]$/, '').trim()
}

function family(id: string): string | undefined {
  return /opus|sonnet|haiku|fable/i.exec(id)?.[0]?.toLowerCase()
}

function hasVersion(id: string): boolean {
  return /\d/.test(stripTag(id))
}

/** claude-opus-5-5 → Opus 5.5, opus → Opus, claude-sonnet-4-5[1m] → Sonnet 4.5 1M */
function prettyModel(id: string): string {
  const bare = stripTag(id)
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(bare)
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  let name = bare
  if (m?.[1] && m[2]) name = `${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ''}`
  else if (/^[a-z]+$/.test(bare)) name = cap(bare)
  return /\[1m\]$/i.test(id) ? `${name} 1M` : name
}

/** A bare alias (opus) never replaces the resolved id it stands for (claude-opus-5-5). */
function chooseModel(current: string | null, next: string): string {
  const isAliasOfCurrent = current && hasVersion(current) && !hasVersion(next) && family(current) === family(next)
  return isAliasOfCurrent ? current : next
}

function sameModel(a: string, b: string): boolean {
  if (!family(a) || family(a) !== family(b)) return false
  return !hasVersion(a) || !hasVersion(b) || prettyModel(a) === prettyModel(b)
}

function formatEffort(effort: unknown): string | null {
  if (typeof effort === 'string' && effort) return effort.toLowerCase()
  if (typeof effort === 'number') return String(effort)
  return null
}

/** "Set effort level to max (…)" or the args of "/effort max" → "max" */
function parseEffort(text: string | undefined): string | null {
  if (!text) return null
  const word = (/effort level to (\w+)/i.exec(text)?.[1] ?? text.trim().split(/\s+/)[0] ?? '').toLowerCase()
  return EFFORTS.includes(word) ? word : null
}

function formatLeft(ms: number): string {
  const mins = Math.ceil(ms / 60_000)
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  const m = mins % 60
  if (d > 0) return `${d}d${String(h).padStart(2, '0')}h`
  if (h > 0) return `${h}h${String(m).padStart(2, '0')}m`
  return `${m}m`
}

function formatAge(ms: number): string {
  const hours = Math.floor(ms / 3_600_000)
  return hours < 24 ? `${hours}小時前更新` : `${Math.floor(hours / 24)}天前更新`
}

/** Terminal cells: CJK and fullwidth characters take two. */
function cellWidth(s: string): number {
  let n = 0
  for (const ch of s) n += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1
  return n
}

function fromApi(w: unknown): UsageWindow | null {
  if (!w || typeof w !== 'object') return null
  const o = w as { utilization?: unknown; resets_at?: unknown }
  if (typeof o.utilization !== 'number') return null
  return { percent: o.utilization, resetsAt: typeof o.resets_at === 'string' ? o.resets_at : undefined }
}

function fromHeaders(list: readonly SessionRateLimit[], kind: string): UsageWindow | undefined {
  const w = list.find(r => r.kind === kind)
  return w ? { percent: w.percentUsed, resetsAt: w.resetsAt } : undefined
}

function hasReset(limits: Limits, now: number): boolean {
  return [limits.fiveHour, limits.sevenDay].some(w => w?.resetsAt && Date.parse(w.resetsAt) <= now)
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

    const { Box, Text } = $.ui.resolve(e)
    const now = (await read($, nowAtom)) || limits?.fetchedAt || 0

    const windows = [
      { label: '5h', w: limits?.fiveHour },
      { label: '週', w: limits?.sevenDay },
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
      const filled = Math.round((Math.min(100, Math.max(0, percent)) / 100) * cells * 8)
      const color = levelColor(percent)
      return Array.from({ length: cells }, (_, i) => {
        const eighths = Math.min(8, Math.max(0, filled - i * 8))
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
      <Box marginTop={1}>
        <Box borderStyle="round" borderColor={FRAME_COLOR} paddingX={1}>
          <Text wrap="truncate-end">{parts}</Text>
        </Box>
      </Box>
    )
  })
}

// Pure helpers for the line: colors, model names, effort, countdowns, bar cells.
// Kept apart from register.tsx so they can be tested without an engine.

import type { SessionRateLimit } from 'claude-code'

import type { Limits, UsageWindow } from '../types'

// ── tunables ──────────────────────────────────────────────────────────────

/** The bar turns yellow from this share used, and red from the next. */
export const YELLOW_FROM = 70
export const RED_FROM = 90
/** Effort's colors, the theme's own: xhigh and max stand out, the rest stays plain. */
export const EFFORT_XHIGH_COLOR = 'warning'
export const EFFORT_MAX_COLOR = 'error'
/** The most cells a bar takes; it shrinks to fit a narrow terminal. */
export const BAR_CELLS = 10

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'auto']
export const PARTIALS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉']

// ── colors ────────────────────────────────────────────────────────────────

/** One solid color per bar, the theme's own: green, yellow, red by share used. */
export function levelColor(percent: number): 'success' | 'warning' | 'error' {
  return percent >= RED_FROM ? 'error' : percent >= YELLOW_FROM ? 'warning' : 'success'
}

export function effortColor(effort: string): string | undefined {
  if (effort === 'max') return EFFORT_MAX_COLOR
  if (effort === 'xhigh') return EFFORT_XHIGH_COLOR
  return undefined
}

// ── model ─────────────────────────────────────────────────────────────────

function stripTag(id: string): string {
  return id.replace(/\[.*?\]$/, '').trim()
}

export function family(id: string): string | undefined {
  return /opus|sonnet|haiku|fable/i.exec(id)?.[0]?.toLowerCase()
}

function hasVersion(id: string): boolean {
  return /\d/.test(stripTag(id))
}

/** claude-opus-5-5 → Opus 5.5, opus → Opus, claude-sonnet-4-5[1m] → Sonnet 4.5 1M */
export function prettyModel(id: string): string {
  const bare = stripTag(id)
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(bare)
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  let name = bare
  if (m?.[1] && m[2]) name = `${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ''}`
  else if (/^[a-z]+$/.test(bare)) name = cap(bare)
  return /\[1m\]$/i.test(id) ? `${name} 1M` : name
}

/** A bare alias (opus) never replaces the resolved id it stands for (claude-opus-5-5). */
export function chooseModel(current: string | null, next: string): string {
  const isAliasOfCurrent = current && hasVersion(current) && !hasVersion(next) && family(current) === family(next)
  return isAliasOfCurrent ? current : next
}

export function sameModel(a: string, b: string): boolean {
  if (!family(a) || family(a) !== family(b)) return false
  return !hasVersion(a) || !hasVersion(b) || prettyModel(a) === prettyModel(b)
}

// ── effort ────────────────────────────────────────────────────────────────

export function formatEffort(effort: unknown): string | null {
  if (typeof effort === 'string' && effort) return effort.toLowerCase()
  if (typeof effort === 'number') return String(effort)
  return null
}

/** "Set effort level to max (…)" or the args of "/effort max" → "max" */
export function parseEffort(text: string | undefined): string | null {
  if (!text) return null
  const word = (/effort level to (\w+)/i.exec(text)?.[1] ?? text.trim().split(/\s+/)[0] ?? '').toLowerCase()
  return EFFORTS.includes(word) ? word : null
}

// ── time ──────────────────────────────────────────────────────────────────

/** Time to reset: 3d04h, 2h13m, 45m */
export function formatLeft(ms: number): string {
  const mins = Math.max(0, Math.ceil(ms / 60_000))
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  const m = mins % 60
  if (d > 0) return `${d}d${String(h).padStart(2, '0')}h`
  if (h > 0) return `${h}h${String(m).padStart(2, '0')}m`
  return `${m}m`
}

export function formatAge(ms: number): string {
  const hours = Math.floor(ms / 3_600_000)
  return hours < 24 ? `${hours}小時前更新` : `${Math.floor(hours / 24)}天前更新`
}

// ── bar ───────────────────────────────────────────────────────────────────

/**
 * Eighths filled in each of `cells` cells, 0 to 8.
 * Below 100% the last cell never fills, so 96% does not read as used up.
 */
export function barEighths(percent: number, cells: number): number[] {
  const total = cells * 8
  const cap = percent >= 100 ? total : total - 1
  const filled = Math.min(cap, Math.max(0, Math.round((percent / 100) * total)))
  return Array.from({ length: cells }, (_, i) => Math.min(8, Math.max(0, filled - i * 8)))
}

/** Terminal cells: CJK and fullwidth characters take two. */
export function cellWidth(s: string): number {
  let n = 0
  for (const ch of s) n += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1
  return n
}

// ── usage data ────────────────────────────────────────────────────────────

export function fromApi(w: unknown): UsageWindow | null {
  if (!w || typeof w !== 'object') return null
  const o = w as { utilization?: unknown; resets_at?: unknown }
  if (typeof o.utilization !== 'number') return null
  return { percent: o.utilization, resetsAt: typeof o.resets_at === 'string' ? o.resets_at : undefined }
}

export function fromHeaders(list: readonly SessionRateLimit[], kind: string): UsageWindow | undefined {
  const w = list.find(r => r.kind === kind)
  return w ? { percent: w.percentUsed, resetsAt: w.resetsAt } : undefined
}

export function hasReset(limits: Limits, now: number): boolean {
  return [limits.fiveHour, limits.sevenDay].some(w => w?.resetsAt && Date.parse(w.resetsAt) <= now)
}

export type UsageWindow = { percent: number; resetsAt?: string }

export type Limits = {
  /** null: the plan has no 5-hour window (e.g. Ultra), so it is not shown */
  fiveHour: UsageWindow | null
  sevenDay: UsageWindow | null
  /** when these figures were read, ms since the epoch */
  fetchedAt: number
}

declare module 'claude-code' {
  interface PluginState {
    'usage-line': {
      limits: Limits | null
      model: string | null
      effort: string | null
      now: number
    }
  }
}

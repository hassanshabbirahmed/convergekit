export type RunTone = 'ok' | 'warn' | 'error' | 'muted'

export function formatRunStatus(status: string): { label: string; tone: RunTone } {
  switch (status) {
    case 'succeeded':
      return { label: 'clean', tone: 'ok' }
    case 'partial':
      return { label: 'issues flagged', tone: 'warn' }
    case 'failed':
      return { label: 'failed', tone: 'error' }
    default:
      return { label: 'running', tone: 'muted' }
  }
}

export const TONE_CLASS: Record<RunTone, string> = {
  ok: 'text-[var(--convergekit-align-ok-fg,#3fa66a)]',
  warn: 'text-[var(--convergekit-align-warn-fg,#c08a2b)]',
  error: 'text-[var(--convergekit-align-conflict-fg,#c0453b)]',
  muted: 'text-[var(--convergekit-ink-3)]',
}

/** Extract a human-readable message from an unknown thrown value for error banners + logs. */
export function describeError(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  return 'Unexpected error'
}

// ─── Agent Ops dashboard formatting ───────────────────────────────────────────

export type Tone = 'ok' | 'warn' | 'error' | 'info' | 'muted'

/** Title-case run status + tone for the dashboard pills (running is its own blue tone). */
export function runStatusBadge(status: string): { label: string; tone: Tone } {
  switch (status) {
    case 'running':
      return { label: 'Running', tone: 'info' }
    case 'succeeded':
      return { label: 'Clean', tone: 'ok' }
    case 'partial':
      return { label: 'Partial', tone: 'warn' }
    case 'failed':
      return { label: 'Failed', tone: 'error' }
    default:
      return { label: status || 'Unknown', tone: 'muted' }
  }
}

/** Pill background+text classes per tone. */
export const PILL_CLASS: Record<Tone, string> = {
  ok: 'bg-emerald-50 text-emerald-700',
  warn: 'bg-amber-50 text-amber-700',
  error: 'bg-red-50 text-red-700',
  info: 'bg-blue-50 text-blue-700',
  muted: 'bg-neutral-100 text-neutral-600',
}

/** Compact token count: 142 → "142", 8400 → "8.4k", 17000 → "17k", 119000 → "119k". */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 1000) return String(Math.round(n))
  const k = n / 1000
  return `${k >= 100 ? String(Math.round(k)) : k.toFixed(1).replace(/\.0$/, '')}k`
}

/** Step latency: null/0 → "—", 3200 → "3.2s". */
export function formatDuration(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return '—'
  return `${(ms / 1000).toFixed(1)}s`
}

/** A trace step counts as failed when its summary is a failure or it carries an error detail. */
export function isFailedStep(step: { summary?: string | null; detail?: unknown }): boolean {
  if (step.summary && /^failed\b/i.test(step.summary)) return true
  const d = step.detail
  return typeof d === 'object' && d !== null && 'error' in (d as Record<string, unknown>)
}

/** Runs-list status pill: Running / Complete / Failed (partial publishes read as Complete). */
export function listStatusBadge(status: string): { label: string; tone: Tone } {
  switch (status) {
    case 'running':
      return { label: 'Running', tone: 'info' }
    case 'succeeded':
    case 'partial':
      return { label: 'Complete', tone: 'ok' }
    case 'failed':
      return { label: 'Failed', tone: 'error' }
    default:
      return { label: status || 'Unknown', tone: 'muted' }
  }
}

/** "Today, 6:51 PM" / "Yesterday, 6:18 PM" / "Jun 30, 11:20 AM" — relative to `now`. */
export function formatStartedAt(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const dayKey = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (dayKey(d) === dayKey(now)) return `Today, ${time}`
  if (dayKey(d) === dayKey(yesterday)) return `Yesterday, ${time}`
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`
}

/** "+18s" / "+2m 05s" — offsets from run start for the timeline and ledger. */
export function formatOffset(ms: number): string {
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 60) return `+${totalSec}s`
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return `+${m}m ${String(s).padStart(2, '0')}s`
}

import { MANUALLY_CHECKABLE_BUCKETS, type FreshnessBucket } from '@convergekit/types'

export const BUCKET_LABELS: Record<FreshnessBucket, string> = {
  verified_current: 'Verified current',
  in_progress: 'In progress',
  stuck_indexing: 'Stuck indexing',
  initial_index_failed: 'Initial index failed',
  failing: 'Failing',
  paused: 'Paused',
  never_indexed: 'Never indexed',
  needs_reindex: 'Needs re-index',
  blocked_no_credentials: 'Blocked — no credentials',
  blocked_remote_unreachable: 'Blocked — remote unreachable',
  not_checked_recently: 'Not checked recently',
}

/** Tailwind colour per bucket, used by both the bar segments and the pills. */
export const BUCKET_TONE: Record<FreshnessBucket, string> = {
  verified_current: 'bg-emerald-500',
  in_progress: 'bg-sky-500',
  stuck_indexing: 'bg-amber-500',
  initial_index_failed: 'bg-red-600',
  failing: 'bg-red-500',
  paused: 'bg-neutral-400',
  never_indexed: 'bg-neutral-300',
  needs_reindex: 'bg-amber-400',
  blocked_no_credentials: 'bg-orange-500',
  blocked_remote_unreachable: 'bg-orange-600',
  not_checked_recently: 'bg-rose-500',
}

/** Higher sorts first. not_checked_recently ranks top: it is unexplained. */
export const BUCKET_SEVERITY: Record<FreshnessBucket, number> = {
  not_checked_recently: 100,
  failing: 90,
  blocked_remote_unreachable: 85,
  blocked_no_credentials: 80,
  stuck_indexing: 70,
  initial_index_failed: 65,
  needs_reindex: 50,
  never_indexed: 40,
  paused: 20,
  in_progress: 10,
  verified_current: 0,
}

export const NEEDS_ATTENTION_BUCKETS: readonly FreshnessBucket[] = [
  'not_checked_recently',
  'failing',
  'blocked_remote_unreachable',
  'blocked_no_credentials',
  'stuck_indexing',
  'initial_index_failed',
  'needs_reindex',
  'never_indexed',
]

const HEARTBEAT_STALE_MS = 12 * 60 * 60 * 1000

export function formatRelative(iso: string | null, now: Date): string {
  if (!iso) return '—'
  const deltaMs = now.getTime() - new Date(iso).getTime()
  const minutes = Math.floor(deltaMs / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

/**
 * A null lastSweepStartedAt means "no sweep has ever been recorded", which is
 * also what a freshly migrated database looks like. The UI renders that as its
 * own advisory state, never as the red outage alarm — crying wolf on the
 * heartbeat destroys the credibility the tab exists to build.
 */
export function isHeartbeatStale(
  heartbeat: { lastSweepStartedAt: string | null },
  now: Date,
): boolean {
  if (!heartbeat.lastSweepStartedAt) return false
  return now.getTime() - new Date(heartbeat.lastSweepStartedAt).getTime() > HEARTBEAT_STALE_MS
}

export function sortFleet<T extends { bucket: FreshnessBucket; lastVerifiedAt: string | null }>(
  rows: T[],
): T[] {
  return [...rows].sort((a, b) => {
    const severity = BUCKET_SEVERITY[b.bucket] - BUCKET_SEVERITY[a.bucket]
    if (severity !== 0) return severity
    // Oldest verification first within a bucket. Never-verified sorts to the top.
    const at = a.lastVerifiedAt ? new Date(a.lastVerifiedAt).getTime() : 0
    const bt = b.lastVerifiedAt ? new Date(b.lastVerifiedAt).getTime() : 0
    return at - bt
  })
}

/**
 * True only for the fleet table's default filter (exactly NEEDS_ATTENTION_BUCKETS),
 * as opposed to `null` ("show all") or a single bucket selected from the coverage
 * bar. Distinguishes the two empty states: an empty default view means the fleet
 * is healthy; an empty single-bucket view can't happen (the bar only offers
 * buckets with count > 0), but "show all" being empty means there is no fleet.
 */
export function isNeedsAttentionFilter(filter: readonly FreshnessBucket[] | null): boolean {
  if (filter === null) return false
  if (filter.length !== NEEDS_ATTENTION_BUCKETS.length) return false
  return NEEDS_ATTENTION_BUCKETS.every((bucket) => filter.includes(bucket))
}

/**
 * Title for the fleet card, stating the scope it is currently showing.
 *
 * The table now defaults to the whole fleet, but a coverage-bar segment can
 * still narrow it. Whenever it does, the count must say so: a filtered view
 * showing fewer rows than the coverage headline counts reads as missing data
 * rather than an active filter — exactly the quiet misdirection this tab exists
 * to remove, and precisely what happened when the needs-attention subset was
 * the default and rendered 3 rows under a "2 / 5" headline.
 */
export function describeFleetScope(input: {
  visible: number
  total: number
  filter: readonly FreshnessBucket[] | null
}): string {
  if (input.filter === null) return `Fleet · all ${input.total}`
  const scope = isNeedsAttentionFilter(input.filter)
    ? 'needs attention'
    : input.filter.length === 1
      ? BUCKET_LABELS[input.filter[0]].toLowerCase()
      : 'filtered'
  return `Fleet · ${input.visible} of ${input.total} · ${scope}`
}

/**
 * Count of fleet rows in `buckets` that are not policy-excluded. One generic
 * helper serves two different bucket lists for two different questions:
 * NEEDS_ATTENTION_BUCKETS ("what should the table flag") and
 * RECHECKABLE_BUCKETS ("what will an incremental check actually fix") are
 * legitimately different sets — passing the wrong one here would either show
 * the fleet table too little, or overstate what the bulk/per-row "Check now"
 * button will queue.
 */
export function countInBuckets(
  fleet: readonly { bucket: FreshnessBucket; outsidePolicy: boolean }[],
  buckets: readonly FreshnessBucket[],
): number {
  return fleet.filter((row) => !row.outsidePolicy && buckets.includes(row.bucket)).length
}

/** What the per-row "Check now" control should render, in priority order. */
export type CheckNowGate = 'outsidePolicy' | 'inProgress' | 'notRecheckable' | 'actionable'

/**
 * Decides the per-row "Check now" gate from the row alone (not from local
 * click/outcome state — see CheckNowCell for how the two combine). Order
 * matters:
 *
 * 1. `outsidePolicy` outranks everything — no API access at all.
 * 2. `in_progress` outranks the bucket gate. An in-flight check is not "stuck"
 *    and does not need a full re-index; it needs nothing. Checking this before
 *    the bucket gate is the whole point of this helper — `in_progress` is
 *    correctly excluded from the checkable set (there is nothing to re-check
 *    while a check is already running), but that must not be read as "this
 *    bucket is broken", which is what 'notRecheckable' communicates.
 * 3. Anything else not in MANUALLY_CHECKABLE_BUCKETS lacks the baseline the
 *    check needs and requires a full re-index instead.
 */
export function gateCheckNow(row: {
  bucket: FreshnessBucket
  outsidePolicy: boolean
}): CheckNowGate {
  if (row.outsidePolicy) return 'outsidePolicy'
  if (row.bucket === 'in_progress') return 'inProgress'
  // MANUALLY_CHECKABLE_BUCKETS, not RECHECKABLE_BUCKETS. The bulk set answers
  // "which repositories need remedying" and rightly excludes healthy ones;
  // a single row asks "will the server actually check this". A verified_current
  // repo has both a baseline and a last-indexed timestamp, and a manual trigger
  // bypasses the paused guard, so the check genuinely runs — gating it on the
  // bulk set refused a legitimate "I just pushed, check this one" action.
  if (!MANUALLY_CHECKABLE_BUCKETS.includes(row.bucket)) return 'notRecheckable'
  return 'actionable'
}

/** Shape of the manual "Check now" endpoint's outcome, as returned by the API. */
export type CheckNowOutcome =
  | 'skipped_never_indexed'
  | 'skipped_no_baseline'
  | 'skipped_paused'
  | 'reused'
  | 'noop'
  | 'queued'
  | 'raced'

/**
 * Maps a "Check now" outcome to what the row should show. 'reused' means a
 * check is already in flight — not an error. The skipped_* outcomes mean the
 * incremental check structurally could not run at all (never indexed / no
 * commit baseline / paused); gating the button on RECHECKABLE_BUCKETS should
 * prevent these in normal use, but if the server ever returns one anyway it
 * must surface as an explicit message — collapsing it into a plain "idle"
 * would look identical to a successful trigger and teach operators that the
 * button does nothing reliably.
 */
export function describeCheckNowOutcome(outcome: string): {
  reused: boolean
  message: string | null
} {
  switch (outcome as CheckNowOutcome) {
    case 'reused':
      return { reused: true, message: null }
    case 'queued':
    case 'raced':
      return { reused: false, message: null }
    case 'noop':
      return { reused: false, message: 'Already up to date.' }
    case 'skipped_never_indexed':
      return { reused: false, message: 'Never indexed — run a full index first.' }
    case 'skipped_no_baseline':
      return {
        reused: false,
        message: 'Indexed before commit tracking — re-index once to enable this.',
      }
    case 'skipped_paused':
      return { reused: false, message: 'Incremental checks are paused for this repository.' }
    default:
      return { reused: false, message: `Unexpected result: ${outcome}` }
  }
}

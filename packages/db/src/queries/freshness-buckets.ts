import { FRESHNESS_BUCKETS, type FreshnessBucket, type FreshnessCoverage } from '@convergekit/types'
import { sql } from 'drizzle-orm'

// Re-exported so existing server-side imports (e.g. admin-analytics.ts) don't
// need to change. The web app imports the same constant directly from
// @convergekit/types, which has no DB dependency.
export { RECHECKABLE_BUCKETS } from '@convergekit/types'

/** 2 × the 6h sweep interval: one missed sweep must not turn the board red. */
export const FRESHNESS_THRESHOLD_MS = 12 * 60 * 60 * 1000
/** A first index in flight longer than this is wedged, not onboarding. */
export const STUCK_INDEXING_MS = 24 * 60 * 60 * 1000

/**
 * Skip codes that represent a real verification attempt that could not proceed.
 * Any OTHER skip code is bookkeeping — see isCheckOutcomeRun.
 */
const BLOCKING_SKIP_CODES = new Set(['no_clone_credentials', 'remote_unreachable'])

/**
 * SQL mirror of isCheckOutcomeRun below, exported so every SQL site that needs
 * this predicate uses the SAME fragment instead of a hand copy. Three sites
 * do: the fleet query's latest_outcome CTE (freshness.ts), the detail page's
 * lastRunRows lookup (indexing-runs.ts), and the retention pruner's anchor
 * selection (indexing-run-retention.ts).
 *
 * The retention copy is the dangerous one to get out of sync: if it drifts
 * narrower than the read paths, the pruner deletes the very row a read path
 * depends on, and a dormant repo silently falls into not_checked_recently —
 * exactly the false alarm this feature exists to remove.
 *
 * Column names are deliberately unqualified. Every current call site filters
 * a single (aliased or not) `indexing_runs` reference, so an unqualified
 * `status` / `failure_code` resolves unambiguously wherever this is spliced.
 */
export const CHECK_OUTCOME_SQL = sql`(
  status IN ('completed', 'completed_noop', 'failed')
  OR (status = 'skipped' AND failure_code IN ('no_clone_credentials', 'remote_unreachable'))
)`

export type RunOutcome = {
  status: string
  failureCode: string | null
  finishedAt: Date | null
}

export type FreshnessInput = {
  now: Date
  repositoryStatus: 'pending' | 'processing' | 'done' | 'failed'
  repositoryUpdatedAt: Date
  hasBranch: boolean
  lastIndexedAt: Date | null
  indexedCommitSha: string | null
  incrementalEnabled: boolean
  incrementalPausedAt: Date | null
  hasActiveRun: boolean
  /** Newest CHECK-OUTCOME run only; bookkeeping rows must be filtered out first. */
  latestCheckOutcome: RunOutcome | null
}

/**
 * Split runs into check outcomes (which select a repo's bucket) and bookkeeping
 * (which does not). Driven by `status`; only `skipped` consults `failureCode`.
 *
 * The asymmetry is deliberate. An unrecognised code on a `skipped` row degrades
 * to bookkeeping — the repo falls through to not_checked_recently, losing
 * precision but still surfacing. An unrecognised code on a `failed` row must
 * never do that: it would hide a live failure behind an older success, the
 * worst thing this dashboard could do. formatIncrementalFailure already emits
 * codes ('unknown') that no catalogue here enumerates.
 */
export function isCheckOutcomeRun(run: { status: string; failureCode: string | null }): boolean {
  if (run.status === 'completed' || run.status === 'completed_noop' || run.status === 'failed')
    return true
  if (run.status === 'skipped') return BLOCKING_SKIP_CODES.has(run.failureCode ?? '')
  return false
}

/**
 * Assign a repository to exactly one bucket. Total function: every path returns,
 * and the final branch is an unconditional residual, so the partition holds by
 * construction rather than by enumerating cases.
 *
 * Precedence (first match wins): deliberate states outrank inferred ones so a
 * paused repo is never reported as broken; repo-level states outrank run-level
 * ones so a failed initial index is not mislabelled "never indexed".
 */
export function classifyFreshness(input: FreshnessInput): FreshnessBucket {
  const nowMs = input.now.getTime()
  const repoInFlight =
    input.repositoryStatus === 'pending' || input.repositoryStatus === 'processing'

  // 1. In progress
  if (input.hasActiveRun) return 'in_progress'
  if (repoInFlight && nowMs - input.repositoryUpdatedAt.getTime() < STUCK_INDEXING_MS)
    return 'in_progress'

  // 2. Stuck indexing — same statuses, past the age guard.
  if (repoInFlight) return 'stuck_indexing'

  // 3. Initial index failed
  if (input.repositoryStatus === 'failed') return 'initial_index_failed'

  // 4. Paused
  if (!input.incrementalEnabled || input.incrementalPausedAt) return 'paused'

  // 5. Needs re-index — indexed before commit tracking existed.
  if (input.lastIndexedAt && !input.indexedCommitSha) return 'needs_reindex'

  // 6. Never indexed — includes repos whose clone failed before branch creation.
  if (!input.hasBranch || !input.lastIndexedAt) return 'never_indexed'

  const run = input.latestCheckOutcome

  // 7 & 8. Blocked
  if (run?.status === 'skipped') {
    if (run.failureCode === 'no_clone_credentials') return 'blocked_no_credentials'
    if (run.failureCode === 'remote_unreachable') return 'blocked_remote_unreachable'
  }

  // 9. Failing — any failed run, whatever its code.
  if (run?.status === 'failed') return 'failing'

  // 10. Verified current
  if (
    run &&
    (run.status === 'completed' || run.status === 'completed_noop') &&
    run.finishedAt &&
    nowMs - run.finishedAt.getTime() < FRESHNESS_THRESHOLD_MS
  )
    return 'verified_current'

  // 11. Residual: no check outcome, or the newest one is too old.
  return 'not_checked_recently'
}

export function summarizeCoverage(buckets: FreshnessBucket[]): FreshnessCoverage {
  const counts = Object.fromEntries(FRESHNESS_BUCKETS.map((b) => [b, 0])) as Record<
    FreshnessBucket,
    number
  >
  for (const bucket of buckets) counts[bucket] += 1
  return { total: buckets.length, counts }
}

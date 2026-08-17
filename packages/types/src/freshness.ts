/** Ordered by bucket precedence — first match wins during classification. */
export const FRESHNESS_BUCKETS = [
  'in_progress',
  'stuck_indexing',
  'initial_index_failed',
  'paused',
  'needs_reindex',
  'never_indexed',
  'blocked_no_credentials',
  'blocked_remote_unreachable',
  'failing',
  'verified_current',
  'not_checked_recently',
] as const

export type FreshnessBucket = (typeof FRESHNESS_BUCKETS)[number]

/**
 * Buckets a BULK re-check should target — i.e. where an incremental check is
 * the right *remedy*. Deliberately excludes healthy repositories: one click
 * must not re-check a whole fleet that has nothing wrong with it.
 *
 * Lives here, not in @convergekit/db, so the web app can size the bulk button on
 * exactly what the server will enqueue — a plain string array with no DB
 * dependency. @convergekit/db re-exports it so admin-analytics.ts keeps importing it
 * from there.
 *
 * Do NOT reuse this for the per-row button; see MANUALLY_CHECKABLE_BUCKETS.
 */
export const RECHECKABLE_BUCKETS: readonly FreshnessBucket[] = [
  'failing',
  'not_checked_recently',
  'blocked_no_credentials',
  'blocked_remote_unreachable',
]

/**
 * Buckets where a PER-ROW "Check now" does real work. A different question from
 * RECHECKABLE_BUCKETS, and conflating the two disabled a legitimate action.
 *
 * Bulk asks "which repositories need remedying"; a single row asks "will the
 * server actually check this one". `performIncrementalCheck` only short-circuits
 * on a missing lastIndexedAt or indexedCommitSha, and `trigger: 'manual'`
 * bypasses the paused guard — so a `verified_current` repository has everything
 * the check needs and a real ls-remote runs. "I just pushed, check this one now"
 * is a legitimate operator action on a healthy repo, and gating it on the bulk
 * set wrongly refused it.
 *
 * Still excluded, because the server would short-circuit by definition:
 * never_indexed (no lastIndexedAt) and needs_reindex (no indexedCommitSha).
 * in_progress and access-policy exclusion are handled separately in gateCheckNow.
 */
export const MANUALLY_CHECKABLE_BUCKETS: readonly FreshnessBucket[] = [
  ...RECHECKABLE_BUCKETS,
  'verified_current',
]

/**
 * Relocated from @convergekit/db so the web app and the API share one definition.
 * The repository detail page previously redeclared this union locally, which
 * meant new variants produced no compile error there. A runtime array (not
 * just the type) so the zod response schema in schemas.ts can build its
 * `z.enum` from the same source instead of redeclaring the values a third
 * time.
 */
export const INCREMENTAL_SUMMARY_STATUSES = [
  'not_checked',
  'active',
  'fresh',
  'changes_indexed',
  'failed',
  'paused',
  'needs_reindex',
] as const

export type IncrementalSummaryStatus = (typeof INCREMENTAL_SUMMARY_STATUSES)[number]

export interface FreshnessFleetRow {
  repositoryId: string
  repositoryName: string
  branchName: string | null
  bucket: FreshnessBucket
  /** finished_at of the newest successful run. Null if never verified. */
  lastVerifiedAt: string | null
  /** branches.last_indexed_at — last time content actually changed. */
  lastChangeIndexedAt: string | null
  failureCode: string | null
  failureReason: string | null
  /** True when the access policy excludes this repo: no link, no actions. */
  outsidePolicy: boolean
}

export interface FreshnessCoverage {
  total: number
  counts: Record<FreshnessBucket, number>
}

export interface FreshnessHeartbeat {
  lastSweepStartedAt: string | null
  lastSweepFinishedAt: string | null
  nextCheckAt: string
  checked: number
  queued: number
  noop: number
  skipped: number
  failed: number
}

export interface FreshnessIncident {
  failureCode: string
  repositoryCount: number
  repositoryNames: string[]
  firstSeen: string
  lastSeen: string
  recovered: boolean
}

export interface FreshnessResponse {
  coverage: FreshnessCoverage
  heartbeat: FreshnessHeartbeat
  fleet: FreshnessFleetRow[]
  incidents: FreshnessIncident[]
  outsidePolicyCount: number
  retentionDays: number
}

export interface FreshnessRecheckResponse {
  accepted: number
  skipped: number
  remaining: number
}

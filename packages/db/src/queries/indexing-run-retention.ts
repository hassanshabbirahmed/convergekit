import { sql } from 'drizzle-orm'
import { db } from '../client.js'
import { CHECK_OUTCOME_SQL } from './freshness-buckets.js'

/** The widest analytics window. Retention must never dip below it. */
export const RETENTION_FLOOR_DAYS = 90
export const RETENTION_BATCH_SIZE = 5_000
export const RETENTION_SWEEP_CEILING = 50_000

export type PruneDeps = {
  /** Deletes at most `limit` prunable rows; returns how many it removed. */
  deleteBatch: (retentionDays: number, limit: number) => Promise<number>
}

/**
 * Prune indexing_runs older than the cutoff, in bounded batches.
 *
 * Invariant: nothing the UI can display is ever deleted. Guaranteed by the
 * 90-day floor (no product query reaches past it) plus TWO anchor rows per
 * branch that survive at any age — see deleteExpiredIndexingRunBatch.
 */
export async function pruneIndexingRuns(
  deps: PruneDeps,
  options: { retentionDays: number },
): Promise<{ deleted: number; passes: number }> {
  if (options.retentionDays < RETENTION_FLOOR_DAYS) {
    throw new Error(
      `INDEXING_RUN_RETENTION_DAYS must be at least ${RETENTION_FLOOR_DAYS}; got ${options.retentionDays}`,
    )
  }

  let deleted = 0
  let passes = 0
  while (deleted < RETENTION_SWEEP_CEILING) {
    const limit = Math.min(RETENTION_BATCH_SIZE, RETENTION_SWEEP_CEILING - deleted)
    const removed = await deps.deleteBatch(options.retentionDays, limit)
    passes += 1
    deleted += removed
    if (removed === 0) break
  }
  return { deleted, passes }
}

/**
 * One batch delete. Preserves two anchors per branch:
 *   - the newest CHECK-OUTCOME run (drives the bucket, reason, lastCheckedAt)
 *   - the newest SUCCESSFUL run (drives lastVerifiedAt)
 * A single anchor is not enough: a branch failing for over 90 days keeps its
 * failure but would lose the last success, blanking "Last verified" on exactly
 * the rows an operator is investigating.
 *
 * The cutoff is computed with SQL now() — interpolating a JS Date into a sql``
 * template throws in postgres-js.
 */
export async function deleteExpiredIndexingRunBatch(
  retentionDays: number,
  limit: number,
): Promise<number> {
  const rows = (await db.execute(sql`
    WITH anchors AS (
      SELECT id FROM (
        SELECT DISTINCT ON (branch_id) id
        FROM indexing_runs
        -- Shared with the fleet query's latest_outcome CTE and the detail
        -- page's lastRunRows lookup — see CHECK_OUTCOME_SQL's doc comment.
        -- kind = 'incremental' matters here even though nothing writes
        -- kind: 'full' today: without it, the day a full-index run row
        -- exists, DISTINCT ON (branch_id) could pick IT as the anchor
        -- instead of the incremental run the read paths actually rely on,
        -- leaving the true anchor prunable.
        WHERE kind = 'incremental' AND ${CHECK_OUTCOME_SQL}
        ORDER BY branch_id, created_at DESC
      ) latest_outcome
      UNION
      SELECT id FROM (
        SELECT DISTINCT ON (branch_id) id
        FROM indexing_runs
        WHERE kind = 'incremental' AND status IN ('completed', 'completed_noop')
        ORDER BY branch_id, created_at DESC
      ) latest_success
    )
    DELETE FROM indexing_runs
    WHERE ctid IN (
      SELECT ctid FROM indexing_runs
      WHERE created_at < now() - (${retentionDays} * interval '1 day')
        AND id NOT IN (SELECT id FROM anchors)
      LIMIT ${limit}
    )
    RETURNING id
  `)) as unknown as Array<{ id: string }>
  return rows.length
}

/** Sweep records are tiny (4/day) but trimmed on the same cutoff for consistency. */
export async function deleteExpiredSchedulerSweeps(retentionDays: number): Promise<number> {
  const rows = (await db.execute(sql`
    DELETE FROM scheduler_sweeps
    WHERE started_at < now() - (${retentionDays} * interval '1 day')
    RETURNING id
  `)) as unknown as Array<{ id: string }>
  return rows.length
}

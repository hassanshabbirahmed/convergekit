import type { FreshnessBucket, FreshnessHeartbeat, FreshnessIncident } from '@convergekit/types'
import { desc, sql } from 'drizzle-orm'
import { db } from '../client.js'
import { schedulerSweeps } from '../schema.js'
import { CHECK_OUTCOME_SQL, classifyFreshness } from './freshness-buckets.js'
import { getNextScheduledIncrementalCheck } from './indexing-runs.js'

/**
 * A fleet row before the API layer decorates it with `outsidePolicy`.
 * provider/cloneUrl are consumed server-side only and never sent to the client.
 */
export type FleetQueryRow = {
  repositoryId: string
  repositoryName: string
  provider: string
  cloneUrl: string
  branchName: string | null
  bucket: FreshnessBucket
  lastVerifiedAt: string | null
  lastChangeIndexedAt: string | null
  failureCode: string | null
  failureReason: string | null
}

/**
 * One row per non-deleted repository, bucketed.
 *
 * Driven from `repositories` with OUTER joins to three one-row-per-repo
 * subqueries. Every part of that shape is load-bearing:
 *   - repositories drives, so repos with no branch and no runs still appear;
 *     a required-match join would drop them and the buckets would sum below M.
 *   - branches is deduplicated in a subquery, NOT joined raw. Duplicate branch
 *     rows exist in production (data_privacy_layer/master) and a raw join would
 *     emit two fleet rows for that repo, pushing the sum above M.
 *   - the run lookups are split: newest check-outcome (status + reason) and
 *     newest success (lastVerifiedAt) are frequently different rows.
 *
 * Bucketing itself happens in TS so it stays unit-testable; the SQL does
 * selection only and contains no time predicates.
 */
export async function getFreshnessFleet(now: Date): Promise<FleetQueryRow[]> {
  const rows = (await db.execute(sql`
    WITH one_branch AS (
      SELECT DISTINCT ON (repository_id)
        repository_id, id, name, last_indexed_at, indexed_commit_sha,
        incremental_indexing_enabled, incremental_paused_at
      FROM branches
      ORDER BY repository_id, created_at ASC, id ASC
    ),
    latest_outcome AS (
      SELECT DISTINCT ON (ir.repository_id)
        ir.repository_id, ir.status, ir.failure_code, ir.failure_reason, ir.finished_at
      FROM indexing_runs ir
      WHERE ir.kind = 'incremental' AND ${CHECK_OUTCOME_SQL}
      -- Tiebreak on id: two runs sharing a created_at timestamp would
      -- otherwise make DISTINCT ON's pick arbitrary (and potentially
      -- different between requests), flipping the displayed status.
      ORDER BY ir.repository_id, ir.created_at DESC, ir.id DESC
    ),
    latest_success AS (
      SELECT DISTINCT ON (ir.repository_id) ir.repository_id, ir.finished_at
      FROM indexing_runs ir
      WHERE ir.kind = 'incremental' AND ir.status IN ('completed', 'completed_noop')
      ORDER BY ir.repository_id, ir.created_at DESC, ir.id DESC
    ),
    active_run AS (
      SELECT DISTINCT ON (ir.repository_id) ir.repository_id
      FROM indexing_runs ir
      WHERE ir.kind = 'incremental' AND ir.status IN ('checking', 'queued', 'processing')
      ORDER BY ir.repository_id, ir.created_at DESC, ir.id DESC
    )
    SELECT
      r.id                            AS repository_id,
      r.name                          AS repository_name,
      r.provider                      AS provider,
      r.clone_url                     AS clone_url,
      r.status                        AS repository_status,
      r.updated_at                    AS repository_updated_at,
      b.name                          AS branch_name,
      b.last_indexed_at               AS last_indexed_at,
      b.indexed_commit_sha            AS indexed_commit_sha,
      b.incremental_indexing_enabled  AS incremental_enabled,
      b.incremental_paused_at         AS incremental_paused_at,
      (b.repository_id IS NOT NULL)   AS has_branch,
      (a.repository_id IS NOT NULL)   AS has_active_run,
      o.status                        AS outcome_status,
      o.failure_code                  AS outcome_failure_code,
      o.failure_reason                AS outcome_failure_reason,
      o.finished_at                   AS outcome_finished_at,
      s.finished_at                   AS last_verified_at
    FROM repositories r
    LEFT JOIN one_branch     b ON b.repository_id = r.id
    LEFT JOIN latest_outcome o ON o.repository_id = r.id
    LEFT JOIN latest_success s ON s.repository_id = r.id
    LEFT JOIN active_run     a ON a.repository_id = r.id
    WHERE r.deleted_at IS NULL
  `)) as unknown as Array<Record<string, unknown>>

  const toDate = (v: unknown): Date | null => (v == null ? null : new Date(v as string))
  const toIso = (v: unknown): string | null =>
    v == null ? null : new Date(v as string).toISOString()

  return rows.map((row) => {
    const outcomeStatus = row.outcome_status as string | null
    const bucket = classifyFreshness({
      now,
      repositoryStatus: row.repository_status as 'pending' | 'processing' | 'done' | 'failed',
      repositoryUpdatedAt: toDate(row.repository_updated_at) ?? now,
      hasBranch: Boolean(row.has_branch),
      lastIndexedAt: toDate(row.last_indexed_at),
      indexedCommitSha: (row.indexed_commit_sha as string | null) ?? null,
      // A repo with no branch row has no pause flag; default to enabled so it
      // classifies as never_indexed rather than paused.
      incrementalEnabled: row.has_branch ? Boolean(row.incremental_enabled) : true,
      incrementalPausedAt: toDate(row.incremental_paused_at),
      hasActiveRun: Boolean(row.has_active_run),
      latestCheckOutcome: outcomeStatus
        ? {
            status: outcomeStatus,
            failureCode: (row.outcome_failure_code as string | null) ?? null,
            finishedAt: toDate(row.outcome_finished_at),
          }
        : null,
    })

    return {
      repositoryId: row.repository_id as string,
      repositoryName: row.repository_name as string,
      provider: row.provider as string,
      cloneUrl: row.clone_url as string,
      branchName: (row.branch_name as string | null) ?? null,
      bucket,
      lastVerifiedAt: toIso(row.last_verified_at),
      lastChangeIndexedAt: toIso(row.last_indexed_at),
      failureCode: (row.outcome_failure_code as string | null) ?? null,
      failureReason: (row.outcome_failure_reason as string | null) ?? null,
    }
  })
}

/** Newest sweep record. finished_at null means the sweep started and died. */
export async function getSchedulerHeartbeat(now: Date): Promise<FreshnessHeartbeat> {
  const [sweep] = await db
    .select()
    .from(schedulerSweeps)
    .orderBy(desc(schedulerSweeps.startedAt))
    .limit(1)

  return {
    lastSweepStartedAt: sweep ? sweep.startedAt.toISOString() : null,
    lastSweepFinishedAt: sweep?.finishedAt ? sweep.finishedAt.toISOString() : null,
    nextCheckAt: getNextScheduledIncrementalCheck(now).toISOString(),
    checked: sweep?.checked ?? 0,
    queued: sweep?.queued ?? 0,
    noop: sweep?.noop ?? 0,
    skipped: sweep?.skipped ?? 0,
    failed: sweep?.failed ?? 0,
  }
}

/**
 * Failures grouped by failureCode. `recovered` requires every affected repo to
 * have succeeded AFTER the incident's last-seen — an earlier success proves
 * nothing. Repos deleted since are excluded rather than blocking recovery.
 */
export async function getFreshnessIncidents(since: Date): Promise<FreshnessIncident[]> {
  const sinceIso = since.toISOString()
  const rows = (await db.execute(sql`
    WITH incident AS (
      SELECT
        ir.failure_code                       AS failure_code,
        min(ir.created_at)                    AS first_seen,
        max(ir.created_at)                    AS last_seen,
        array_agg(DISTINCT ir.repository_id)  AS repository_ids
      FROM indexing_runs ir
      JOIN repositories r ON r.id = ir.repository_id AND r.deleted_at IS NULL
      WHERE ir.kind = 'incremental'
        AND ir.status = 'failed'
        AND ir.created_at >= ${sinceIso}::timestamptz
      GROUP BY ir.failure_code
    )
    SELECT
      i.failure_code,
      i.first_seen,
      i.last_seen,
      -- Aggregated from the SAME distinct id set as repository_ids, not a
      -- separate array_agg(DISTINCT r.name) — two affected repos sharing a
      -- name would dedupe the names array below repository_count while
      -- leaving the id array (correctly) at its true cardinality.
      (
        SELECT array_agg(r2.name)
        FROM repositories r2
        WHERE r2.id = ANY (i.repository_ids)
      ) AS repository_names,
      cardinality(i.repository_ids) AS repository_count,
      NOT EXISTS (
        SELECT 1
        FROM unnest(i.repository_ids) AS rid
        WHERE NOT EXISTS (
          SELECT 1 FROM indexing_runs ok
          WHERE ok.repository_id = rid
            AND ok.kind = 'incremental'
            AND ok.status IN ('completed', 'completed_noop')
            AND ok.finished_at > i.last_seen
        )
      ) AS recovered
    FROM incident i
    ORDER BY recovered ASC, i.last_seen DESC
  `)) as unknown as Array<Record<string, unknown>>

  return rows.map((row) => ({
    failureCode: (row.failure_code as string | null) ?? 'unknown',
    repositoryCount: Number(row.repository_count ?? 0),
    repositoryNames: (row.repository_names as string[] | null) ?? [],
    firstSeen: new Date(row.first_seen as string).toISOString(),
    lastSeen: new Date(row.last_seen as string).toISOString(),
    recovered: Boolean(row.recovered),
  }))
}

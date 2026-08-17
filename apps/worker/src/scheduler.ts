import {
  db,
  deleteExpiredIndexingRunBatch,
  deleteExpiredSchedulerSweeps,
  pruneIndexingRuns,
  reapStaleIncrementalRuns,
  repositories,
  schedulerSweeps,
} from '@convergekit/db'
// Dedicated pure subpath, NOT the @convergekit/db barrel — the barrel loads the DB
// client (requires DATABASE_URL at import); this module has no imports and
// is exercised by a unit test that runs without a database.
import { resolveRetentionDays } from '@convergekit/db/retention-days'
import { incrementalQueue } from '@convergekit/queues'
import { eq, isNull } from 'drizzle-orm'
import { checkOneRepository, createRepoCheckDeps, type RepoCheckOutcome } from './lib/repo-check.js'
import { pruneObsoleteSchedulers } from './lib/scheduler-maintenance.js'
import { logger } from './logger.js'

const REPEAT_CRON = '0 */6 * * *'

/**
 * JDW-33 (rev): run every 6 hours. For each fully-indexed, non-paused branch
 * resolve the remote head and either record a no-op run or queue an exact
 * incremental job. A single repeatable scheduler job drives the loop.
 */
export async function scheduleIncrementalJobs(): Promise<void> {
  // One repeatable driver job; the worker's scheduler-tick consumer runs the
  // loop. For local/dev we also run the loop immediately on boot.
  await incrementalQueue.add(
    'scheduler-tick',
    { repositoryId: '__scheduler__', branchId: '__scheduler__', fromCommit: '', toCommit: '' },
    { repeat: { pattern: REPEAT_CRON }, jobId: 'incremental-scheduler-tick' },
  )

  // Self-heal: remove repeatable schedulers left over from earlier incremental
  // designs (per-repo 'sync' jobs with fromCommit:'HEAD~1') that BullMQ persists
  // in Redis across deploys and that otherwise fire + fail forever. The single
  // 'scheduler-tick' is the only repeatable the current design needs.
  const pruned = await pruneObsoleteSchedulers({
    listSchedulers: async () =>
      (await incrementalQueue.getJobSchedulers()).map((s) => ({ key: s.key, name: s.name ?? '' })),
    removeScheduler: async (key) => {
      try {
        await incrementalQueue.removeJobScheduler(key)
      } catch {
        // Fall back to the legacy repeatable API for schedulers created by the
        // old `queue.add(name, data, { repeat })` path.
        await incrementalQueue.removeRepeatableByKey(key).catch(() => undefined)
      }
    },
  })
  if (pruned.removed.length > 0 || pruned.failed.length > 0) {
    logger.warn(
      { removed: pruned.removed.length, failed: pruned.failed.length },
      'Pruned obsolete incremental schedulers',
    )
  }

  await runIncrementalCheckSweep()
}

export async function runIncrementalCheckSweep(): Promise<void> {
  // Open the sweep record FIRST, before maintenance or checking. Maintenance
  // (reap/prune/trim) is opportunistic; a throw anywhere in it must not cost
  // us the sweep row or the repository checks below — otherwise a single bad
  // env var (e.g. INDEXING_RUN_RETENTION_DAYS below the floor) silently aborts
  // every sweep forever, and 12h later the heartbeat reports the same "dead
  // scheduler" alarm as an actually-dead worker.
  const [sweep] = await db.insert(schedulerSweeps).values({ startedAt: new Date() }).returning()

  try {
    // Established order: reap orphans first so a dead run cannot wedge a
    // repo, then prune, then trim sweep records.
    const reaped = await reapStaleIncrementalRuns()
    if (reaped.length > 0) logger.warn({ count: reaped.length }, 'Reaped stale incremental runs')

    // resolveRetentionDays (not readRetentionDays) so a rejected value is
    // reported rather than silently clamped. The clamp itself is correct — the
    // 90-day floor must not be configurable away — but without this line a
    // misconfigured INDEXING_RUN_RETENTION_DAYS would read as working
    // configuration forever, and its only previous symptom (pruneIndexingRuns
    // throwing) no longer occurs now that the clamp absorbs it.
    const { days: retentionDays, rejected } = resolveRetentionDays()
    if (rejected !== null)
      logger.warn(
        { configured: rejected, using: retentionDays },
        'INDEXING_RUN_RETENTION_DAYS is not a number at or above the 90-day floor; using the floor',
      )
    const pruned = await pruneIndexingRuns(
      { deleteBatch: deleteExpiredIndexingRunBatch },
      { retentionDays },
    )
    if (pruned.deleted > 0)
      logger.info({ ...pruned, retentionDays }, 'Pruned expired indexing runs')
    // Trim sweeps UNCONDITIONALLY, not only when runs were pruned. The two
    // tables age independently: once indexing_runs reaches steady state the
    // pruner deletes nothing on most sweeps, and gating on that would let
    // scheduler_sweeps grow forever.
    await deleteExpiredSchedulerSweeps(retentionDays)
  } catch (err) {
    // Pruning is opportunistic; checking is the job. Never let a maintenance
    // failure (e.g. pruneIndexingRuns rejecting a misconfigured retention
    // value) skip every repository check for this sweep.
    logger.error({ err }, 'Sweep maintenance failed; continuing with repository checks')
  }

  const counts: Record<RepoCheckOutcome, number> = {
    checked: 0,
    queued: 0,
    noop: 0,
    skipped: 0,
    failed: 0,
  }
  const activeRepos = await db
    .select({ id: repositories.id })
    .from(repositories)
    .where(isNull(repositories.deletedAt))

  const deps = createRepoCheckDeps()
  for (const repo of activeRepos) {
    // checkOneRepository writes its own skip row for the two conditions that
    // used to leave the sweep with no trace at all — missing clone
    // credentials and an unreachable remote. The try/catch here guards against
    // a different failure: an error escaping checkOneRepository itself (for
    // example a transient error while writing that skip row). That must not
    // abort the rest of the sweep for every other repository in this tick, but
    // it must still land in the sweep's tally rather than vanish uncounted —
    // hence 'failed'.
    try {
      const outcome = await checkOneRepository(deps, repo.id)
      counts[outcome] += 1
      logger.info({ repositoryId: repo.id, outcome }, 'Incremental check complete')
    } catch (err) {
      counts.failed += 1
      logger.error({ repositoryId: repo.id, err }, 'Incremental check failed')
    }
  }

  await db
    .update(schedulerSweeps)
    .set({ finishedAt: new Date(), ...counts })
    .where(eq(schedulerSweeps.id, sweep.id))

  logger.info({ sweepId: sweep.id, ...counts }, 'Incremental sweep complete')
}

import {
  branches,
  createIndexingRun,
  db,
  getActiveIncrementalRun,
  performIncrementalCheck,
  resolveAuthenticatedCloneUrl,
  updateIndexingRun,
} from '@convergekit/db'
import { redactUrlCredentials } from '@convergekit/db/redact'
import { incrementalQueue, QUEUE_NAMES } from '@convergekit/queues'
import { asc, eq } from 'drizzle-orm'
import { logger } from '../logger.js'
import { resolveRemoteHead } from './git-remote.js'

export type RepoCheckOutcome = 'checked' | 'queued' | 'noop' | 'skipped' | 'failed'

export type RepoCheckBranch = {
  id: string
  name: string
  lastIndexedAt: Date | null
  indexedCommitSha: string | null
  enabled: boolean
}

export type RepoCheckDeps = {
  loadBranch: (repositoryId: string) => Promise<RepoCheckBranch | null>
  resolveCloneUrl: (repositoryId: string) => Promise<string | null>
  performCheck: (input: {
    repositoryId: string
    branch: RepoCheckBranch
    cloneUrl: string
  }) => Promise<{ outcome: string }>
  recordSkip: (input: {
    repositoryId: string
    branchId: string
    failureCode: string
    failureReason: string
  }) => Promise<void>
}

/**
 * Check one repository. Shared by the 6-hourly sweep and the `check-repos` job
 * so both paths behave identically.
 *
 * Writes a skip row for exactly two conditions — missing credentials and an
 * unreachable remote. Both previously left NO trace: the first `continue`d past
 * the check, the second threw before performIncrementalCheck created its run
 * row. A repo in either state silently stopped being checked while the
 * dashboard still looked fine.
 *
 * `paused` / `never indexed` / `no baseline` deliberately write nothing — they
 * are derivable from branch state, so rows would be noise.
 */
export async function checkOneRepository(
  deps: RepoCheckDeps,
  repositoryId: string,
): Promise<RepoCheckOutcome> {
  const branch = await deps.loadBranch(repositoryId)
  if (!branch) return 'skipped'
  if (!branch.lastIndexedAt) return 'skipped' // never fully indexed
  if (!branch.enabled) return 'skipped' // automatic checks paused
  // Mirror performIncrementalCheck's own short-circuit order: without a baseline
  // commit no diff is possible, so resolving credentials would only produce a
  // misleading no_clone_credentials row every sweep for a repo that needs a full
  // re-index instead. The bucket is needs_reindex either way; this keeps the
  // run table free of rows that suggest the wrong remedy.
  if (!branch.indexedCommitSha) return 'skipped'

  const cloneUrl = await deps.resolveCloneUrl(repositoryId)
  if (!cloneUrl) {
    await deps.recordSkip({
      repositoryId,
      branchId: branch.id,
      failureCode: 'no_clone_credentials',
      failureReason:
        'No clone credentials are available for this repository, so freshness cannot be checked.',
    })
    logger.warn({ repositoryId }, 'Incremental check skipped: no clone credentials')
    return 'skipped'
  }

  try {
    const result = await deps.performCheck({ repositoryId, branch, cloneUrl })
    if (result.outcome === 'queued') return 'queued'
    if (result.outcome === 'noop') return 'noop'
    return 'checked'
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err)
    const redacted = redactUrlCredentials(raw).slice(0, 500)
    await deps.recordSkip({
      repositoryId,
      branchId: branch.id,
      failureCode: 'remote_unreachable',
      failureReason: redacted,
    })
    // Log the redacted string, not the raw error — the raw message can carry
    // clone-URL credentials, and the DB row already redacts it. Logging the
    // unredacted `err` here would defeat that.
    logger.error({ repositoryId, err: redacted }, 'Incremental check failed: remote unreachable')
    return 'skipped'
  }
}

/**
 * Production wiring for `checkOneRepository`: the real `@convergekit/db` helpers,
 * git ls-remote resolution, and the incremental queue. Lives here rather than
 * in `scheduler.ts` so `workers/incremental.ts` (Task 9's `check-repos` job)
 * can import it directly instead of reaching through the scheduler module.
 */
export function createRepoCheckDeps(): RepoCheckDeps {
  return {
    loadBranch: async (repositoryId) => {
      const [branch] = await db
        .select({
          id: branches.id,
          name: branches.name,
          lastIndexedAt: branches.lastIndexedAt,
          indexedCommitSha: branches.indexedCommitSha,
          enabled: branches.incrementalIndexingEnabled,
        })
        .from(branches)
        .where(eq(branches.repositoryId, repositoryId))
        // Deterministic first-branch pick, matching the fleet query's
        // one_branch CTE and getIncrementalIndexingSummaries — duplicate
        // branch rows exist in production (data_privacy_layer/master), and an
        // unordered .limit(1) can pick a different branch than the other two
        // surfaces, making the fleet and detail page disagree for that repo.
        .orderBy(asc(branches.createdAt), asc(branches.id))
        .limit(1)
      return branch ?? null
    },
    resolveCloneUrl: (repositoryId) => resolveAuthenticatedCloneUrl(repositoryId),
    performCheck: ({ repositoryId, branch, cloneUrl }) =>
      performIncrementalCheck(
        {
          getActiveIncrementalRun,
          resolveRemoteHead: async ({ branchName }) => {
            const resolved = await resolveRemoteHead(cloneUrl, branchName)
            if (resolved.branch !== branchName) {
              // The stored branch name was stale or never the real default; the
              // remote default (HEAD) is what the full index actually recorded.
              // Repair it so the UI and future checks use the correct branch.
              await db
                .update(branches)
                .set({ name: resolved.branch })
                .where(eq(branches.id, branch.id))
              logger.warn(
                {
                  repositoryId,
                  branchId: branch.id,
                  storedBranch: branchName,
                  resolvedBranch: resolved.branch,
                },
                'Repaired stale branch name to remote default',
              )
            }
            return resolved.sha
          },
          createIndexingRun,
          updateIndexingRun,
          enqueueIncremental: async (input) => {
            const job = await incrementalQueue.add('sync', {
              repositoryId: input.repositoryId,
              branchId: input.branchId,
              fromCommit: input.fromCommit,
              toCommit: input.toCommit,
              runId: input.runId,
              trigger: input.trigger,
            })
            return { queueName: QUEUE_NAMES.INCREMENTAL_UPDATE, jobId: String(job.id) }
          },
        },
        {
          repositoryId,
          branchId: branch.id,
          branchName: branch.name,
          trigger: 'scheduled',
          lastIndexedAt: branch.lastIndexedAt,
          enabled: branch.enabled,
          indexedCommitSha: branch.indexedCommitSha,
        },
      ),
    recordSkip: async ({ repositoryId, branchId, failureCode, failureReason }) => {
      await createIndexingRun({
        repositoryId,
        branchId,
        kind: 'incremental',
        trigger: 'scheduled',
        status: 'skipped',
        failureCode,
        failureReason,
        finishedAt: new Date(),
      })
    },
  }
}

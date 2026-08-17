import type { FreshnessBucket, IncrementalSummaryStatus } from '@convergekit/types'
import { describe, expect, it } from 'vitest'

// These are pure-function tests, but indexing-runs.ts transitively imports the
// db client, which throws at import time when DATABASE_URL is unset (CI runs the
// db unit tests without a database). Match the search.test.ts pattern: set a
// placeholder URL and load the module dynamically so the import never throws.
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgres://unit-test:unit-test@localhost:1/unit_test'
}

const {
  buildIncrementalIndexingSummaries,
  deriveIncrementalSummaryStatus,
  getNextScheduledIncrementalCheck,
} = await import('./indexing-runs.js')

const ACTIVE = { id: 'r1', status: 'processing' as const, jobId: 'j1', startedAt: null }

describe('getNextScheduledIncrementalCheck', () => {
  it('returns the next 6-hourly UTC boundary', () => {
    const now = new Date('2026-06-07T13:24:00.000Z')
    expect(getNextScheduledIncrementalCheck(now).toISOString()).toBe('2026-06-07T18:00:00.000Z')
  })

  it('rolls over to the next day after 18:00', () => {
    const now = new Date('2026-06-07T19:10:00.000Z')
    expect(getNextScheduledIncrementalCheck(now).toISOString()).toBe('2026-06-08T00:00:00.000Z')
  })

  it('returns the upcoming boundary, never the current exact boundary', () => {
    const now = new Date('2026-06-07T12:00:00.000Z')
    expect(getNextScheduledIncrementalCheck(now).toISOString()).toBe('2026-06-07T18:00:00.000Z')
  })
})

describe('deriveIncrementalSummaryStatus', () => {
  // Unification with classifyFreshness's bucket precedence (Task 1) puts
  // in_progress ahead of paused: a check that is literally running right now
  // is a fact about the current moment, even if the branch was *just* paused
  // (pausing only prevents *future* scheduling, it does not cancel an
  // already-launched run). The old ad hoc function checked paused first; that
  // ordering is superseded now that both surfaces share one precedence.
  it('is active — not paused — when an active run exists, even if disabled', () => {
    expect(
      deriveIncrementalSummaryStatus({
        enabled: false,
        pausedAt: null,
        activeRun: ACTIVE,
        lastRun: null,
      }),
    ).toBe('active')
  })

  it('is paused when disabled and no run is active', () => {
    expect(
      deriveIncrementalSummaryStatus({
        enabled: false,
        pausedAt: null,
        activeRun: null,
        lastRun: null,
      }),
    ).toBe('paused')
  })

  it('is active when an active run exists and not paused', () => {
    expect(
      deriveIncrementalSummaryStatus({
        enabled: true,
        pausedAt: null,
        activeRun: ACTIVE,
        lastRun: null,
      }),
    ).toBe('active')
  })

  it('is not_checked with no runs', () => {
    expect(
      deriveIncrementalSummaryStatus({
        enabled: true,
        pausedAt: null,
        activeRun: null,
        lastRun: null,
      }),
    ).toBe('not_checked')
  })

  // classifyFreshness treats a missing lastIndexedAt as "never indexed" (it
  // outranks any run outcome), so these run-outcome cases now also supply a
  // baseline commit — realistic for a repo with a completed/failed check.
  it('maps last completed run to changes_indexed', () => {
    expect(
      deriveIncrementalSummaryStatus({
        enabled: true,
        pausedAt: null,
        activeRun: null,
        // finishedAt is now REQUIRED to read verified_current/fresh — a raw
        // null (no more `?? now` default) means "can't confirm," matching
        // what the fleet query has always passed through.
        lastRun: { status: 'completed', changedFileCount: 3, finishedAt: new Date() },
        lastIndexedAt: new Date('2026-08-01T00:00:00.000Z'),
        indexedCommitSha: 'aaa',
      }),
    ).toBe('changes_indexed')
  })

  it('maps completed_noop to fresh', () => {
    expect(
      deriveIncrementalSummaryStatus({
        enabled: true,
        pausedAt: null,
        activeRun: null,
        lastRun: { status: 'completed_noop', changedFileCount: 0, finishedAt: new Date() },
        lastIndexedAt: new Date('2026-08-01T00:00:00.000Z'),
        indexedCommitSha: 'aaa',
      }),
    ).toBe('fresh')
  })

  it('is not_checked for a completed run with no finishedAt — raw null, not defaulted to now', () => {
    // The regression this pins: buildIncrementalIndexingSummaries used to
    // default a missing/null finishedAt to `now`, which made an unverified
    // run look freshly verified. The fleet query (freshness.ts) never did
    // that, so the two surfaces disagreed for exactly this shape.
    expect(
      deriveIncrementalSummaryStatus({
        enabled: true,
        pausedAt: null,
        activeRun: null,
        lastRun: { status: 'completed', changedFileCount: 3 },
        lastIndexedAt: new Date('2026-08-01T00:00:00.000Z'),
        indexedCommitSha: 'aaa',
      }),
    ).toBe('not_checked')
  })

  it('maps failed to failed', () => {
    expect(
      deriveIncrementalSummaryStatus({
        enabled: true,
        pausedAt: null,
        activeRun: null,
        lastRun: { status: 'failed', changedFileCount: 0 },
        lastIndexedAt: new Date('2026-08-01T00:00:00.000Z'),
        indexedCommitSha: 'aaa',
      }),
    ).toBe('failed')
  })

  it('is needs_reindex when indexed before commit tracking (no baseline)', () => {
    expect(
      deriveIncrementalSummaryStatus({
        enabled: true,
        pausedAt: null,
        activeRun: null,
        lastRun: null,
        lastIndexedAt: new Date('2026-05-01T00:00:00.000Z'),
        indexedCommitSha: null,
      }),
    ).toBe('needs_reindex')
  })

  it('prefers paused and active over needs_reindex', () => {
    expect(
      deriveIncrementalSummaryStatus({
        enabled: false,
        pausedAt: null,
        activeRun: null,
        lastRun: null,
        lastIndexedAt: new Date(),
        indexedCommitSha: null,
      }),
    ).toBe('paused')
    expect(
      deriveIncrementalSummaryStatus({
        enabled: true,
        pausedAt: null,
        activeRun: ACTIVE,
        lastRun: null,
        lastIndexedAt: new Date(),
        indexedCommitSha: null,
      }),
    ).toBe('active')
  })

  it('is not needs_reindex once a baseline commit exists', () => {
    expect(
      deriveIncrementalSummaryStatus({
        enabled: true,
        pausedAt: null,
        activeRun: null,
        lastRun: null,
        lastIndexedAt: new Date(),
        indexedCommitSha: 'aaa',
      }),
    ).toBe('not_checked')
  })
})

describe('buildIncrementalIndexingSummaries', () => {
  const repoA = 'a0000000-0000-4000-8000-000000000001'
  const now = new Date('2026-06-07T13:00:00.000Z')

  it('returns an entry per requested repository even with no rows', () => {
    const summaries = buildIncrementalIndexingSummaries([repoA], {
      branchRows: [],
      activeRunRows: [],
      lastRunRows: [],
      successfulRunRows: [],
      repositoryRows: [],
      now,
    })
    const summary = summaries.get(repoA)
    expect(summary?.status).toBe('not_checked')
    expect(summary?.enabled).toBe(true)
    expect(summary?.activeRun).toBeNull()
    expect(summary?.lastRun).toBeNull()
    expect(summary?.lastVerifiedAt).toBeNull()
  })

  it('serializes a completed last run and computes nextCheckAt', () => {
    const summaries = buildIncrementalIndexingSummaries([repoA], {
      branchRows: [
        {
          repositoryId: repoA,
          incrementalIndexingEnabled: true,
          incrementalPausedAt: null,
          lastIndexedAt: new Date('2026-06-01T00:00:00.000Z'),
          indexedCommitSha: 'aaa',
        },
      ],
      activeRunRows: [],
      lastRunRows: [
        {
          repositoryId: repoA,
          id: 'run-1',
          status: 'completed',
          trigger: 'scheduled',
          fromCommit: 'aaa',
          toCommit: 'bbb',
          changedFileCount: 4,
          deletedFileCount: 1,
          skippedFileCount: 0,
          chunkCount: 12,
          failureReason: null,
          failureCode: null,
          finishedAt: new Date('2026-06-07T12:50:00.000Z'),
        },
      ],
      successfulRunRows: [
        { repositoryId: repoA, finishedAt: new Date('2026-06-07T12:50:00.000Z') },
      ],
      repositoryRows: [],
      now,
    })
    const summary = summaries.get(repoA)
    expect(summary?.status).toBe('changes_indexed')
    expect(summary?.lastRun?.changedFileCount).toBe(4)
    expect(summary?.nextCheckAt).toBe('2026-06-07T18:00:00.000Z')
    expect(summary?.lastCheckedAt).toBe('2026-06-07T12:50:00.000Z')
    expect(summary?.lastVerifiedAt).toBe('2026-06-07T12:50:00.000Z')
  })

  it('null nextCheckAt and paused status when paused', () => {
    const summaries = buildIncrementalIndexingSummaries([repoA], {
      branchRows: [
        {
          repositoryId: repoA,
          incrementalIndexingEnabled: true,
          incrementalPausedAt: new Date('2026-06-05T00:00:00.000Z'),
        },
      ],
      activeRunRows: [],
      lastRunRows: [],
      successfulRunRows: [],
      repositoryRows: [],
      now,
    })
    expect(summaries.get(repoA)?.status).toBe('paused')
    expect(summaries.get(repoA)?.nextCheckAt).toBeNull()
  })

  it('reports needs_reindex for branches indexed before commit tracking', () => {
    const summaries = buildIncrementalIndexingSummaries([repoA], {
      branchRows: [
        {
          repositoryId: repoA,
          incrementalIndexingEnabled: true,
          incrementalPausedAt: null,
          lastIndexedAt: new Date('2026-05-01T00:00:00.000Z'),
          indexedCommitSha: null,
        },
      ],
      activeRunRows: [],
      lastRunRows: [],
      successfulRunRows: [],
      repositoryRows: [],
      now,
    })
    expect(summaries.get(repoA)?.status).toBe('needs_reindex')
    expect(summaries.get(repoA)?.nextCheckAt).toBeNull()
  })

  it('reports failed — never fresh — when the newest check was blocked on credentials', () => {
    // Guards the Step 8 wiring end to end: if `failureCode` stopped being read
    // off the row (or the SQL predicate stopped selecting this skip code as a
    // check outcome), this collapses to 'not_checked' instead of 'failed' —
    // the exact dual-surface disagreement this task exists to prevent.
    const summaries = buildIncrementalIndexingSummaries([repoA], {
      branchRows: [
        {
          repositoryId: repoA,
          incrementalIndexingEnabled: true,
          incrementalPausedAt: null,
          lastIndexedAt: new Date('2026-05-01T00:00:00.000Z'),
          indexedCommitSha: 'aaa',
        },
      ],
      activeRunRows: [],
      lastRunRows: [
        {
          repositoryId: repoA,
          id: 'run-skip',
          status: 'skipped',
          trigger: 'scheduled',
          fromCommit: 'aaa',
          toCommit: null,
          changedFileCount: 0,
          deletedFileCount: 0,
          skippedFileCount: 0,
          chunkCount: 0,
          failureReason: 'Clone credentials were revoked',
          failureCode: 'no_clone_credentials',
          finishedAt: now,
        },
      ],
      successfulRunRows: [],
      repositoryRows: [],
      now,
    })
    expect(summaries.get(repoA)?.status).toBe('failed')
  })
})

describe('lastVerifiedAt', () => {
  const branchRow = {
    repositoryId: 'repo-1',
    incrementalIndexingEnabled: true,
    incrementalPausedAt: null,
    lastIndexedAt: new Date('2026-07-01T00:00:00.000Z'),
    indexedCommitSha: 'abc123',
  }

  it('diverges from lastCheckedAt when the newest run failed', () => {
    const summaries = buildIncrementalIndexingSummaries(['repo-1'], {
      branchRows: [branchRow],
      activeRunRows: [],
      lastRunRows: [
        {
          repositoryId: 'repo-1',
          id: 'run-fail',
          status: 'failed',
          trigger: 'scheduled',
          fromCommit: 'abc123',
          toCommit: null,
          changedFileCount: 0,
          deletedFileCount: 0,
          skippedFileCount: 0,
          chunkCount: 0,
          failureReason: 'boom',
          failureCode: 'unknown',
          finishedAt: new Date('2026-08-02T10:00:00.000Z'),
        },
      ],
      successfulRunRows: [
        { repositoryId: 'repo-1', finishedAt: new Date('2026-07-28T06:00:00.000Z') },
      ],
      repositoryRows: [],
      now: new Date('2026-08-02T12:00:00.000Z'),
    })

    const summary = summaries.get('repo-1')
    // lastCheckedAt = "we last attempted a check" — the failure advanced it.
    expect(summary?.lastCheckedAt).toBe('2026-08-02T10:00:00.000Z')
    // lastVerifiedAt = "the check last actually succeeded".
    expect(summary?.lastVerifiedAt).toBe('2026-07-28T06:00:00.000Z')
  })

  it('is null when the repo has never had a successful run', () => {
    const summaries = buildIncrementalIndexingSummaries(['repo-1'], {
      branchRows: [branchRow],
      activeRunRows: [],
      lastRunRows: [],
      successfulRunRows: [],
      repositoryRows: [],
      now: new Date('2026-08-02T12:00:00.000Z'),
    })
    expect(summaries.get('repo-1')?.lastVerifiedAt).toBeNull()
  })
})

const { bucketToSummaryStatus } = await import('./indexing-runs.js')
const { FRESHNESS_BUCKETS } = await import('@convergekit/types')

describe('bucketToSummaryStatus', () => {
  it('maps every bucket — a missing case would leave a repo statusless', () => {
    for (const bucket of FRESHNESS_BUCKETS) {
      expect(bucketToSummaryStatus(bucket, { changedFileCount: 0 })).toBeTruthy()
    }
  })

  it('never reports a blocked repo as fresh', () => {
    // The bug this task exists to kill: skipped -> 'fresh' meant a repo whose
    // credentials were revoked displayed as healthy on the detail page.
    expect(bucketToSummaryStatus('blocked_no_credentials', { changedFileCount: 0 })).toBe('failed')
    expect(bucketToSummaryStatus('blocked_remote_unreachable', { changedFileCount: 0 })).toBe(
      'failed',
    )
    expect(bucketToSummaryStatus('not_checked_recently', { changedFileCount: 0 })).toBe(
      'not_checked',
    )
  })

  it('distinguishes a verified check that applied changes', () => {
    expect(bucketToSummaryStatus('verified_current', { changedFileCount: 0 })).toBe('fresh')
    expect(bucketToSummaryStatus('verified_current', { changedFileCount: 3 })).toBe(
      'changes_indexed',
    )
  })

  it('preserves the deliberate and repo-level states', () => {
    expect(bucketToSummaryStatus('paused', { changedFileCount: 0 })).toBe('paused')
    expect(bucketToSummaryStatus('needs_reindex', { changedFileCount: 0 })).toBe('needs_reindex')
    expect(bucketToSummaryStatus('in_progress', { changedFileCount: 0 })).toBe('active')
    expect(bucketToSummaryStatus('never_indexed', { changedFileCount: 0 })).toBe('not_checked')
  })
})

describe('dual-surface agreement', () => {
  // The guarantee, asserted directly: for the same repository state, the fleet
  // bucket and the detail-page status must be consistent — never one saying
  // "blocked" while the other says "fresh".
  const CONTRADICTIONS: Array<[FreshnessBucket, IncrementalSummaryStatus[]]> = [
    ['blocked_no_credentials', ['fresh', 'changes_indexed']],
    ['blocked_remote_unreachable', ['fresh', 'changes_indexed']],
    ['failing', ['fresh', 'changes_indexed']],
    ['stuck_indexing', ['fresh', 'changes_indexed']],
    ['not_checked_recently', ['fresh', 'changes_indexed']],
  ]

  it.each(CONTRADICTIONS)('bucket %s never derives a healthy status', (bucket, forbidden) => {
    for (const count of [0, 5]) {
      expect(forbidden).not.toContain(bucketToSummaryStatus(bucket, { changedFileCount: count }))
    }
  })
})

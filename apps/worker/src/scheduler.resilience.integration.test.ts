import { describe, expect, it, vi } from 'vitest'

/**
 * Fully mocked — deliberately NOT an integration test. The local dev DB this
 * repo's integration suite points at has real repositories with real (live)
 * clone URLs, and `runIncrementalCheckSweep` iterates every non-deleted repo
 * unconditionally. A real-DB version of this test would perform actual
 * `git ls-remote` calls against those repositories as a side effect of
 * running the test suite — unacceptable. Everything below is a double so the
 * control flow can be exercised with zero network or real-DB activity.
 */

// vi.mock factories are hoisted above every other top-level statement in this
// file, so any state they close over must be created through vi.hoisted —
// a plain top-level `const` here would still be in the TDZ when the factory
// below actually runs.
const { insertedSweeps, updatedSweeps } = vi.hoisted(() => ({
  insertedSweeps: [] as Array<Record<string, unknown>>,
  updatedSweeps: [] as Array<Record<string, unknown>>,
}))

type Chain = {
  values: (v?: unknown) => Chain
  from: (v?: unknown) => Chain
  where: (v?: unknown) => Chain
  set: (v?: unknown) => Chain
  returning: () => Promise<unknown[]>
  then: (
    resolve: (v: unknown) => unknown,
    reject?: (e: unknown) => unknown,
  ) => Promise<unknown> | unknown
}

function makeChain(result: unknown): Chain {
  const chain: Chain = {
    values: () => chain,
    from: () => chain,
    where: () => chain,
    set: () => chain,
    returning: async () => result as unknown[],
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  }
  return chain
}

vi.mock('@convergekit/db', async () => {
  const actual = await vi.importActual<typeof import('@convergekit/db')>('@convergekit/db')
  return {
    ...actual,
    db: {
      insert: (table: unknown) => {
        if (table === actual.schedulerSweeps) {
          const row = {
            id: 'sweep-1',
            startedAt: new Date(),
            finishedAt: null,
            checked: 0,
            queued: 0,
            noop: 0,
            skipped: 0,
            failed: 0,
          }
          insertedSweeps.push(row)
          return makeChain([row])
        }
        return makeChain([])
      },
      // The repository fleet for this sweep: exactly one repo, so the
      // per-repo loop body is proven to run (not just an empty-list no-op).
      select: () => makeChain([{ id: 'repo-1' }]),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => {
          if (table === actual.schedulerSweeps) updatedSweeps.push(values)
          return makeChain(undefined)
        },
      }),
    },
    // The reachable failure the review flagged: pruneIndexingRuns rejects any
    // retentionDays below its 90-day floor unconditionally. readRetentionDays
    // now clamps below the floor (a separate fix), so this throws directly
    // rather than depending on that clamp staying absent — the point of this
    // test is the try/catch's resilience, not any one specific trigger for it.
    pruneIndexingRuns: vi.fn(() => {
      throw new Error('simulated maintenance failure')
    }),
    reapStaleIncrementalRuns: vi.fn(async () => []),
    deleteExpiredIndexingRunBatch: vi.fn(async () => 0),
    deleteExpiredSchedulerSweeps: vi.fn(async () => 0),
  }
})

vi.mock('./lib/repo-check.js', () => ({
  checkOneRepository: vi.fn(async () => 'skipped'),
  createRepoCheckDeps: vi.fn(() => ({})),
}))

const { runIncrementalCheckSweep } = await import('./scheduler.js')
const { pruneIndexingRuns } = await import('@convergekit/db')

describe('runIncrementalCheckSweep resilience', () => {
  it('still opens and finishes the sweep record, and still checks repositories, when maintenance throws', async () => {
    await expect(runIncrementalCheckSweep()).resolves.toBeUndefined()

    // Maintenance was actually attempted and did throw — otherwise this test
    // would prove nothing about the try/catch around it.
    expect(pruneIndexingRuns).toHaveBeenCalled()

    // The sweep row must still exist and still be closed out. Before this
    // fix, any throw in the maintenance block (reap/prune/trim) skipped the
    // sweep insert entirely, so the heartbeat had nothing to report at all.
    expect(insertedSweeps).toHaveLength(1)
    expect(updatedSweeps).toHaveLength(1)
    expect(updatedSweeps[0].finishedAt).toBeInstanceOf(Date)

    // The repository loop must still have run despite the maintenance
    // failure — the load-bearing assertion. Before this fix, the throw
    // happened before the loop was ever reached, so every repository check
    // for this sweep was silently skipped.
    expect(updatedSweeps[0].skipped).toBe(1)
  })
})

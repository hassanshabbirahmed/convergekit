import { FRESHNESS_BUCKETS, type FreshnessBucket } from '@convergekit/types'
import { describe, expect, it } from 'vitest'
import {
  classifyFreshness,
  isCheckOutcomeRun,
  summarizeCoverage,
  type FreshnessInput,
} from './freshness-buckets.js'

const NOW = new Date('2026-08-02T12:00:00.000Z')
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 60 * 60 * 1000)

/** A repo in the healthiest possible state; override one field per test. */
function base(overrides: Partial<FreshnessInput> = {}): FreshnessInput {
  return {
    now: NOW,
    repositoryStatus: 'done',
    repositoryUpdatedAt: hoursAgo(100),
    hasBranch: true,
    lastIndexedAt: hoursAgo(500),
    indexedCommitSha: 'abc123',
    incrementalEnabled: true,
    incrementalPausedAt: null,
    hasActiveRun: false,
    latestCheckOutcome: { status: 'completed_noop', failureCode: null, finishedAt: hoursAgo(3) },
    ...overrides,
  }
}

describe('isCheckOutcomeRun', () => {
  it('treats every failed run as a check outcome regardless of code', () => {
    expect(isCheckOutcomeRun({ status: 'failed', failureCode: 'provider_limit_exceeded' })).toBe(
      true,
    )
    expect(isCheckOutcomeRun({ status: 'failed', failureCode: 'unknown' })).toBe(true)
    // The load-bearing case: a code nobody has catalogued yet must NOT be
    // demoted to bookkeeping, or a live failure hides behind a stale success.
    expect(isCheckOutcomeRun({ status: 'failed', failureCode: 'code_from_the_future' })).toBe(true)
    expect(isCheckOutcomeRun({ status: 'failed', failureCode: null })).toBe(true)
  })

  it('accepts the two blocking skip codes', () => {
    expect(isCheckOutcomeRun({ status: 'skipped', failureCode: 'no_clone_credentials' })).toBe(true)
    expect(isCheckOutcomeRun({ status: 'skipped', failureCode: 'remote_unreachable' })).toBe(true)
  })

  it('treats bookkeeping skips as non-outcomes', () => {
    expect(
      isCheckOutcomeRun({ status: 'skipped', failureCode: 'superseded_by_full_reindex' }),
    ).toBe(false)
    expect(isCheckOutcomeRun({ status: 'skipped', failureCode: 'some_new_skip_reason' })).toBe(
      false,
    )
    expect(isCheckOutcomeRun({ status: 'skipped', failureCode: null })).toBe(false)
  })

  it('treats successes as outcomes and active states as not', () => {
    expect(isCheckOutcomeRun({ status: 'completed', failureCode: null })).toBe(true)
    expect(isCheckOutcomeRun({ status: 'completed_noop', failureCode: null })).toBe(true)
    expect(isCheckOutcomeRun({ status: 'processing', failureCode: null })).toBe(false)
  })
})

describe('classifyFreshness', () => {
  it('is verified_current for a recent successful check', () => {
    expect(classifyFreshness(base())).toBe('verified_current')
  })

  it('is not_checked_recently once the 12h threshold passes', () => {
    expect(
      classifyFreshness(
        base({
          latestCheckOutcome: {
            status: 'completed_noop',
            failureCode: null,
            finishedAt: hoursAgo(13),
          },
        }),
      ),
    ).toBe('not_checked_recently')
  })

  it('is verified_current for a dormant repo whose content last changed months ago', () => {
    // The original defect: lastIndexedAt is old but the check is fresh.
    expect(classifyFreshness(base({ lastIndexedAt: new Date('2026-04-23T00:00:00.000Z') }))).toBe(
      'verified_current',
    )
  })

  it('is in_progress while a run is active', () => {
    expect(classifyFreshness(base({ hasActiveRun: true }))).toBe('in_progress')
  })

  it.each(['pending', 'processing'] as const)(
    'is in_progress for a %s repo under 24h old',
    (repositoryStatus) => {
      expect(classifyFreshness(base({ repositoryStatus, repositoryUpdatedAt: hoursAgo(5) }))).toBe(
        'in_progress',
      )
    },
  )

  it.each(['pending', 'processing'] as const)(
    'is stuck_indexing for a %s repo 24h or older',
    (repositoryStatus) => {
      expect(classifyFreshness(base({ repositoryStatus, repositoryUpdatedAt: hoursAgo(24) }))).toBe(
        'stuck_indexing',
      )
    },
  )

  it('is initial_index_failed when the repo-level status failed', () => {
    expect(classifyFreshness(base({ repositoryStatus: 'failed' }))).toBe('initial_index_failed')
  })

  it('is paused when disabled or explicitly paused', () => {
    expect(classifyFreshness(base({ incrementalEnabled: false }))).toBe('paused')
    expect(classifyFreshness(base({ incrementalPausedAt: hoursAgo(2) }))).toBe('paused')
  })

  it('is needs_reindex when indexed without a baseline commit', () => {
    expect(classifyFreshness(base({ indexedCommitSha: null }))).toBe('needs_reindex')
  })

  it('is never_indexed with no branch row or no last-indexed timestamp', () => {
    expect(classifyFreshness(base({ hasBranch: false, lastIndexedAt: null }))).toBe('never_indexed')
    expect(classifyFreshness(base({ lastIndexedAt: null }))).toBe('never_indexed')
  })

  it('maps the two blocking skip codes to their buckets', () => {
    expect(
      classifyFreshness(
        base({
          latestCheckOutcome: {
            status: 'skipped',
            failureCode: 'no_clone_credentials',
            finishedAt: hoursAgo(1),
          },
        }),
      ),
    ).toBe('blocked_no_credentials')
    expect(
      classifyFreshness(
        base({
          latestCheckOutcome: {
            status: 'skipped',
            failureCode: 'remote_unreachable',
            finishedAt: hoursAgo(1),
          },
        }),
      ),
    ).toBe('blocked_remote_unreachable')
  })

  it('is failing when the newest check outcome failed', () => {
    expect(
      classifyFreshness(
        base({
          latestCheckOutcome: {
            status: 'failed',
            failureCode: 'provider_limit_exceeded',
            finishedAt: hoursAgo(1),
          },
        }),
      ),
    ).toBe('failing')
  })

  it('is failing even when the failure code is uncatalogued', () => {
    expect(
      classifyFreshness(
        base({
          latestCheckOutcome: {
            status: 'failed',
            failureCode: 'code_from_the_future',
            finishedAt: hoursAgo(1),
          },
        }),
      ),
    ).toBe('failing')
  })

  it('is not_checked_recently when there is no check outcome at all', () => {
    // e.g. every run so far was superseded bookkeeping, filtered out upstream.
    expect(classifyFreshness(base({ latestCheckOutcome: null }))).toBe('not_checked_recently')
  })

  it('resolves precedence: paused outranks missing credentials', () => {
    expect(
      classifyFreshness(
        base({
          incrementalEnabled: false,
          latestCheckOutcome: {
            status: 'skipped',
            failureCode: 'no_clone_credentials',
            finishedAt: hoursAgo(1),
          },
        }),
      ),
    ).toBe('paused')
  })

  it('resolves precedence: stuck indexing outranks a failing check', () => {
    expect(
      classifyFreshness(
        base({
          repositoryStatus: 'processing',
          repositoryUpdatedAt: hoursAgo(48),
          latestCheckOutcome: { status: 'failed', failureCode: 'unknown', finishedAt: hoursAgo(1) },
        }),
      ),
    ).toBe('stuck_indexing')
  })

  it('always returns a bucket from the enum — totality', () => {
    for (const input of generateFleet()) {
      expect(FRESHNESS_BUCKETS).toContain(classifyFreshness(input))
    }
  })
})

/**
 * Generates a fleet spanning every input shape that has historically broken the
 * partition: no branch row, no runs, bookkeeping-only newest run, uncatalogued
 * failure codes, every repository status, and both sides of both age guards.
 * Shared by the classifier totality test and the coverage sum test.
 */
function generateFleet(): FreshnessInput[] {
  const fleet: FreshnessInput[] = []
  const runs: Array<FreshnessInput['latestCheckOutcome']> = [
    null,
    { status: 'completed', failureCode: null, finishedAt: hoursAgo(1) },
    { status: 'completed', failureCode: null, finishedAt: hoursAgo(40) },
    { status: 'completed_noop', failureCode: null, finishedAt: hoursAgo(13) },
    { status: 'failed', failureCode: 'provider_limit_exceeded', finishedAt: hoursAgo(2) },
    { status: 'failed', failureCode: 'code_from_the_future', finishedAt: hoursAgo(2) },
    { status: 'failed', failureCode: null, finishedAt: hoursAgo(2) },
    { status: 'skipped', failureCode: 'no_clone_credentials', finishedAt: hoursAgo(1) },
    { status: 'skipped', failureCode: 'remote_unreachable', finishedAt: hoursAgo(1) },
    { status: 'completed', failureCode: null, finishedAt: null },
  ]
  for (const repositoryStatus of ['pending', 'processing', 'done', 'failed'] as const)
    for (const repositoryUpdatedAt of [hoursAgo(1), hoursAgo(25)])
      for (const latestCheckOutcome of runs)
        for (const hasBranch of [true, false])
          for (const lastIndexedAt of [null, hoursAgo(500)])
            for (const indexedCommitSha of [null, 'abc123'])
              for (const incrementalEnabled of [true, false])
                for (const hasActiveRun of [true, false])
                  fleet.push(
                    base({
                      repositoryStatus,
                      repositoryUpdatedAt,
                      latestCheckOutcome,
                      hasBranch,
                      lastIndexedAt,
                      indexedCommitSha,
                      incrementalEnabled,
                      hasActiveRun,
                    }),
                  )
  return fleet
}

describe('summarizeCoverage', () => {
  it('sums every bucket to the fleet total — the partition invariant', () => {
    // Generated, not a hand-picked list: the invariant is the headline number's
    // entire credibility, so it must hold across every input shape, including
    // the ones that have broken it before.
    const fleet = generateFleet()
    const coverage = summarizeCoverage(fleet.map(classifyFreshness))

    expect(fleet.length).toBeGreaterThan(500)
    expect(coverage.total).toBe(fleet.length)
    expect(Object.values(coverage.counts).reduce((a, b) => a + b, 0)).toBe(fleet.length)
  })

  it('assigns each repository to exactly one bucket', () => {
    // Mutual exclusivity: classifyFreshness returns a single value, so the sum
    // above can only equal the total if no repo was counted twice or dropped.
    const fleet = generateFleet()
    const perBucket = new Map<FreshnessBucket, number>()
    for (const input of fleet) {
      const bucket = classifyFreshness(input)
      perBucket.set(bucket, (perBucket.get(bucket) ?? 0) + 1)
    }
    expect([...perBucket.values()].reduce((a, b) => a + b, 0)).toBe(fleet.length)
  })

  it('reports every bucket key even at zero, and handles an empty fleet', () => {
    const coverage = summarizeCoverage([])
    expect(coverage.total).toBe(0)
    expect(Object.keys(coverage.counts).sort()).toEqual([...FRESHNESS_BUCKETS].sort())
    expect(Object.values(coverage.counts).every((n) => n === 0)).toBe(true)
  })
})

import { describe, expect, it, vi } from 'vitest'

// ConvergeKit's access policy is open by default (`allowedGitHubOrg: null`), so
// with ambient env every GitHub repo is inside the policy and the
// outsidePolicy flag can never be exercised. Pin an allowed org before the
// module graph loads — `accessPolicyConfig` is a load-time singleton — so
// these tests describe the flag's behavior rather than the default config.
// vi.hoisted runs above the static imports below.
vi.hoisted(() => {
  process.env.ACCESS_ALLOWED_GITHUB_ORG = 'example-org'
})

// admin-analytics.ts imports @convergekit/db, a live Postgres client at module load
// that throws without DATABASE_URL — not present in a plain unit-test run, so
// it's stubbed, matching the existing convention (see
// src/lib/agent-tools.test.ts) rather than requiring ambient env for a test
// of a pure function. @convergekit/config/access-policy is deliberately left real:
// decorateFleetWithPolicy's actual policy-matching behavior is what these
// tests verify.
vi.mock('@convergekit/db', () => ({
  getFreshnessFleet: vi.fn(),
  getFreshnessIncidents: vi.fn(),
  getSchedulerHeartbeat: vi.fn(),
  summarizeCoverage: vi.fn(),
  getAnalyticsHealth: vi.fn(),
  getAnalyticsKpis: vi.fn(),
  getAnalyticsUtilization: vi.fn(),
  // Hardcoded rather than re-exported from the real module: importing the
  // real @convergekit/db here would trigger the live-client-at-load-time problem
  // this mock exists to avoid. Mirrors packages/db/src/queries/freshness-buckets.ts.
  RECHECKABLE_BUCKETS: [
    'failing',
    'not_checked_recently',
    'blocked_no_credentials',
    'blocked_remote_unreachable',
  ],
}))

// The route handler enqueues onto this at request time; stub it so no real
// Redis connection is required for a unit test of pure selection/response logic.
vi.mock('@convergekit/queues', () => ({
  incrementalQueue: { add: vi.fn() },
}))

import type { FreshnessFleetRow } from '@convergekit/types'

import {
  buildRecheckResponse,
  decorateFleetWithPolicy,
  RECHECK_CAP,
  selectRecheckTargets,
} from './admin-analytics.js'

const row = {
  repositoryId: 'r1',
  repositoryName: 'allowed',
  provider: 'github',
  cloneUrl: 'https://github.com/example-org/allowed.git',
  branchName: 'main',
  bucket: 'verified_current' as const,
  lastVerifiedAt: null,
  lastChangeIndexedAt: null,
  failureCode: null,
  failureReason: null,
}

describe('decorateFleetWithPolicy', () => {
  it('never leaks cloneUrl to the client', () => {
    const [decorated] = decorateFleetWithPolicy([row])
    expect(decorated).not.toHaveProperty('cloneUrl')
    expect(decorated).not.toHaveProperty('provider')
  })

  it('flags rows the access policy excludes without changing their bucket', () => {
    const excluded = {
      ...row,
      repositoryId: 'r2',
      cloneUrl: 'https://github.com/someone-else/x.git',
    }
    const decorated = decorateFleetWithPolicy([row, excluded])

    // The flag is orthogonal to freshness: a policy-excluded repo the scheduler
    // verified 3h ago is still verified_current. Demoting it would distort
    // coverage for a reason unrelated to staleness.
    expect(decorated[1].bucket).toBe('verified_current')
    expect(decorated[0].outsidePolicy).toBe(false)
    expect(decorated[1].outsidePolicy).toBe(true)
  })
})

const fleetRow = (over: Partial<FreshnessFleetRow>): FreshnessFleetRow => ({
  repositoryId: 'x',
  repositoryName: 'x',
  branchName: 'main',
  bucket: 'failing',
  lastVerifiedAt: null,
  lastChangeIndexedAt: null,
  failureCode: null,
  failureReason: null,
  outsidePolicy: false,
  ...over,
})

describe('selectRecheckTargets', () => {
  it('never enqueues a repo the UI marks non-actionable', () => {
    const { ids, totalEligible } = selectRecheckTargets(
      [
        fleetRow({ repositoryId: 'ok' }),
        fleetRow({ repositoryId: 'excluded', outsidePolicy: true }),
      ],
      RECHECK_CAP,
    )
    // The bulk button must target exactly the rows it claims to: an excluded
    // repo's Check now is disabled, so the batch must skip it too.
    expect(ids).toEqual(['ok'])
    expect(totalEligible).toBe(1)
  })

  it('skips buckets an incremental check cannot remedy', () => {
    const { ids } = selectRecheckTargets(
      [
        fleetRow({ repositoryId: 'failing' }),
        fleetRow({ repositoryId: 'paused', bucket: 'paused' }),
        fleetRow({ repositoryId: 'never', bucket: 'never_indexed' }),
        fleetRow({ repositoryId: 'ok', bucket: 'verified_current' }),
        fleetRow({ repositoryId: 'stuck', bucket: 'stuck_indexing' }),
      ],
      RECHECK_CAP,
    )
    expect(ids).toEqual(['failing'])
  })

  it('caps the batch', () => {
    const many = Array.from({ length: RECHECK_CAP + 5 }, (_, i) =>
      fleetRow({ repositoryId: `r${i}` }),
    )
    const { ids, totalEligible } = selectRecheckTargets(many, RECHECK_CAP)
    expect(ids).toHaveLength(RECHECK_CAP)
    expect(totalEligible).toBe(RECHECK_CAP + 5)
  })
})

describe('buildRecheckResponse', () => {
  it('caps the batch and reports the remainder', () => {
    expect(
      buildRecheckResponse({ accepted: RECHECK_CAP, totalEligible: RECHECK_CAP + 12 }),
    ).toEqual({
      accepted: RECHECK_CAP,
      skipped: 12,
      remaining: 12,
    })
  })

  it('reports nothing remaining when everything fit', () => {
    expect(buildRecheckResponse({ accepted: 8, totalEligible: 8 })).toEqual({
      accepted: 8,
      skipped: 0,
      remaining: 0,
    })
  })
})

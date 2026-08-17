import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../client.js'
import { branches, indexingRuns, repositories, user } from '../schema.js'
import { getFreshnessFleet, getFreshnessIncidents } from './freshness.js'

const USER_ID = 'freshness-test-user'
const created: string[] = []

async function makeRepo(
  name: string,
  status: 'pending' | 'processing' | 'done' | 'failed' = 'done',
) {
  const [repo] = await db
    .insert(repositories)
    .values({
      userId: USER_ID,
      name,
      cloneUrl: `https://example.invalid/${name}.git`,
      provider: 'github',
      status,
    })
    .returning()
  created.push(repo.id)
  return repo.id
}

beforeAll(async () => {
  await db
    .insert(user)
    .values({
      id: USER_ID,
      name: 'f',
      email: 'freshness@test.local',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing()
})

afterAll(async () => {
  for (const id of created) await db.delete(repositories).where(eq(repositories.id, id))
  await db.delete(user).where(eq(user.id, USER_ID))
})

describe('getFreshnessFleet', () => {
  it('emits exactly one row per repository even with duplicate branch rows', async () => {
    const dupRepo = await makeRepo('freshness-dup')
    // The production anomaly: two branch rows for one repository.
    await db.insert(branches).values([
      { repositoryId: dupRepo, name: 'master' },
      { repositoryId: dupRepo, name: 'master' },
    ])

    const fleet = await getFreshnessFleet(new Date())
    const matching = fleet.filter((r) => r.repositoryId === dupRepo)

    // A raw LEFT JOIN to branches would return 2 here and inflate the coverage
    // denominator above M.
    expect(matching).toHaveLength(1)
  })

  it('includes a repository that has no branch row at all', async () => {
    const bareRepo = await makeRepo('freshness-no-branch')

    const fleet = await getFreshnessFleet(new Date())
    const row = fleet.find((r) => r.repositoryId === bareRepo)

    // An inner join would drop this and the buckets would sum below M.
    expect(row).toBeDefined()
    expect(row?.bucket).toBe('never_indexed')
  })

  it('classifies a repo stuck pending for days as stuck_indexing', async () => {
    const stuckRepo = await makeRepo('freshness-stuck', 'pending')
    await db
      .update(repositories)
      .set({ updatedAt: new Date(Date.now() - 72 * 60 * 60 * 1000) })
      .where(eq(repositories.id, stuckRepo))

    const fleet = await getFreshnessFleet(new Date())
    expect(fleet.find((r) => r.repositoryId === stuckRepo)?.bucket).toBe('stuck_indexing')
  })
})

describe('lastVerifiedAt on the fleet row', () => {
  it('reports the last SUCCESS, not the last attempt', async () => {
    const repositoryId = await makeRepo('freshness-divergence')
    const [branch] = await db
      .insert(branches)
      .values({
        repositoryId,
        name: 'main',
        lastIndexedAt: new Date(),
        indexedCommitSha: 'abc123',
      })
      .returning()

    const success = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
    const failure = new Date(Date.now() - 60 * 60 * 1000)
    await db.insert(indexingRuns).values([
      {
        repositoryId,
        branchId: branch.id,
        kind: 'incremental',
        trigger: 'scheduled',
        status: 'completed_noop',
        createdAt: success,
        finishedAt: success,
      },
      {
        repositoryId,
        branchId: branch.id,
        kind: 'incremental',
        trigger: 'scheduled',
        status: 'failed',
        failureCode: 'provider_limit_exceeded',
        createdAt: failure,
        finishedAt: failure,
      },
    ])

    const row = (await getFreshnessFleet(new Date())).find((r) => r.repositoryId === repositoryId)

    // The newest run is the failure and it drives the bucket, but "Last
    // verified" must show the older success — that is the whole point of the
    // two-lookup split. A single lookup would show the failure's timestamp and
    // tell the operator the repo was verified an hour ago.
    expect(row?.bucket).toBe('failing')
    expect(row?.failureCode).toBe('provider_limit_exceeded')
    expect(row?.lastVerifiedAt).toBe(success.toISOString())
  })

  it('is null for a repository that has never succeeded', async () => {
    const repositoryId = await makeRepo('freshness-never-verified')
    const [branch] = await db
      .insert(branches)
      .values({
        repositoryId,
        name: 'main',
        lastIndexedAt: new Date(),
        indexedCommitSha: 'abc123',
      })
      .returning()
    await db.insert(indexingRuns).values({
      repositoryId,
      branchId: branch.id,
      kind: 'incremental',
      trigger: 'scheduled',
      status: 'failed',
      failureCode: 'git_auth_failed',
      finishedAt: new Date(),
    })

    const row = (await getFreshnessFleet(new Date())).find((r) => r.repositoryId === repositoryId)
    expect(row?.lastVerifiedAt).toBeNull()
  })
})

describe('getFreshnessIncidents', () => {
  const minsAgo = (m: number) => new Date(Date.now() - m * 60_000)

  // Each test uses its OWN failure code. Grouping is by code, and repos created
  // by an earlier test are not cleaned up until afterAll, so a shared code would
  // let the first test's rows leak into the second and mask a real failure.
  async function failThenMaybeRecover(name: string, failureCode: string, recover: boolean) {
    const repositoryId = await makeRepo(name)
    const [branch] = await db.insert(branches).values({ repositoryId, name: 'main' }).returning()
    await db.insert(indexingRuns).values({
      repositoryId,
      branchId: branch.id,
      kind: 'incremental',
      trigger: 'scheduled',
      status: 'failed',
      failureCode,
      createdAt: minsAgo(60),
      finishedAt: minsAgo(60),
    })
    if (recover) {
      await db.insert(indexingRuns).values({
        repositoryId,
        branchId: branch.id,
        kind: 'incremental',
        trigger: 'scheduled',
        status: 'completed_noop',
        createdAt: minsAgo(10),
        finishedAt: minsAgo(10),
      })
    }
    return repositoryId
  }

  it('is Recovered only when every affected repo succeeded after the incident', async () => {
    const code = 'test_all_recovered'
    await failThenMaybeRecover('incident-recovered-a', code, true)
    await failThenMaybeRecover('incident-recovered-b', code, true)

    const incidents = await getFreshnessIncidents(minsAgo(24 * 60))
    const incident = incidents.find((i) => i.failureCode === code)

    expect(incident?.recovered).toBe(true)
    expect(incident?.repositoryCount).toBe(2)
  })

  it('stays Active when only some affected repos recovered', async () => {
    // The partial case: one repo is still broken, so the incident is not over.
    // Reporting Recovered here would tell an operator to stop looking.
    const code = 'test_partial_recovery'
    await failThenMaybeRecover('incident-partial-ok', code, true)
    await failThenMaybeRecover('incident-partial-broken', code, false)

    const incidents = await getFreshnessIncidents(minsAgo(24 * 60))
    const incident = incidents.find((i) => i.failureCode === code)

    expect(incident?.recovered).toBe(false)
    expect(incident?.repositoryCount).toBe(2)
  })
})

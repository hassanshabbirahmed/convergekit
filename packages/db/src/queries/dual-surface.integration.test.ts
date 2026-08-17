import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '../client.js'
import { branches, indexingRuns, repositories, user } from '../schema.js'
import { getFreshnessFleet } from './freshness.js'
import { bucketToSummaryStatus, getIncrementalIndexingSummaries } from './indexing-runs.js'

const USER_ID = 'dual-surface-user'
const ids: string[] = []

async function seed(name: string, run: { status: string; failureCode?: string | null }) {
  const [repo] = await db
    .insert(repositories)
    .values({
      userId: USER_ID,
      name,
      cloneUrl: `https://example.invalid/${name}.git`,
      provider: 'github',
      status: 'done',
    })
    .returning()
  ids.push(repo.id)
  const [branch] = await db
    .insert(branches)
    .values({
      repositoryId: repo.id,
      name: 'main',
      lastIndexedAt: new Date(),
      indexedCommitSha: 'abc123',
    })
    .returning()
  await db.insert(indexingRuns).values({
    repositoryId: repo.id,
    branchId: branch.id,
    kind: 'incremental',
    trigger: 'scheduled',
    status: run.status as 'completed',
    failureCode: run.failureCode ?? null,
    finishedAt: new Date(),
  })
  return repo.id
}

beforeAll(async () => {
  await db
    .insert(user)
    .values({
      id: USER_ID,
      name: 'd',
      email: 'dual@test.local',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing()
})

afterAll(async () => {
  for (const id of ids) await db.delete(repositories).where(eq(repositories.id, id))
  await db.delete(user).where(eq(user.id, USER_ID))
})

describe('fleet and detail-page summary agree', () => {
  it.each([
    ['blocked', { status: 'skipped', failureCode: 'no_clone_credentials' }],
    ['unreachable', { status: 'skipped', failureCode: 'remote_unreachable' }],
    ['failed', { status: 'failed', failureCode: 'provider_limit_exceeded' }],
    ['failed-unknown-code', { status: 'failed', failureCode: 'code_from_the_future' }],
    ['superseded', { status: 'skipped', failureCode: 'superseded_by_full_reindex' }],
    ['healthy', { status: 'completed_noop', failureCode: null }],
  ])('for a %s repository', async (name, run) => {
    const repositoryId = await seed(`dual-${name}`, run)

    const fleet = await getFreshnessFleet(new Date())
    const bucket = fleet.find((r) => r.repositoryId === repositoryId)?.bucket
    const summaries = await getIncrementalIndexingSummaries([repositoryId])
    const status = summaries.get(repositoryId)?.status

    expect(bucket).toBeDefined()
    // The detail status must be exactly the projection of the fleet bucket.
    // Any divergence means one of the two query paths is feeding different
    // inputs into the shared classifier.
    expect(status).toBe(bucketToSummaryStatus(bucket!, { changedFileCount: 0 }))
  })

  it('ignores a bookkeeping skip layered on top of a recent success', async () => {
    // THE case that proves filter (a) exists. A superseded row alone yields
    // not_checked on both paths whether or not bookkeeping is filtered, so it
    // proves nothing. Stacking it on a fresh success separates them: with the
    // filter both surfaces stay healthy; without it the summary path takes the
    // skip as "newest run" and reports not_checked while the fleet says
    // verified_current.
    const [repo] = await db
      .insert(repositories)
      .values({
        userId: USER_ID,
        name: 'dual-superseded-stack',
        cloneUrl: 'https://example.invalid/s.git',
        provider: 'github',
        status: 'done',
      })
      .returning()
    ids.push(repo.id)
    const [branch] = await db
      .insert(branches)
      .values({
        repositoryId: repo.id,
        name: 'main',
        lastIndexedAt: new Date(),
        indexedCommitSha: 'abc123',
      })
      .returning()

    const success = new Date(Date.now() - 60 * 60 * 1000)
    const superseded = new Date(Date.now() - 5 * 60 * 1000)
    await db.insert(indexingRuns).values([
      {
        repositoryId: repo.id,
        branchId: branch.id,
        kind: 'incremental',
        trigger: 'scheduled',
        status: 'completed_noop',
        createdAt: success,
        finishedAt: success,
      },
      {
        repositoryId: repo.id,
        branchId: branch.id,
        kind: 'incremental',
        trigger: 'scheduled',
        status: 'skipped',
        failureCode: 'superseded_by_full_reindex',
        createdAt: superseded,
        finishedAt: superseded,
      },
    ])

    const fleet = await getFreshnessFleet(new Date())
    const summaries = await getIncrementalIndexingSummaries([repo.id])

    expect(fleet.find((r) => r.repositoryId === repo.id)?.bucket).toBe('verified_current')
    expect(summaries.get(repo.id)?.status).toBe('fresh')
  })

  it('never shows a healthy status for a blocked repository', async () => {
    const repositoryId = await seed('dual-blocked-guard', {
      status: 'skipped',
      failureCode: 'no_clone_credentials',
    })

    const summaries = await getIncrementalIndexingSummaries([repositoryId])
    // The original defect, asserted against the real query path.
    expect(summaries.get(repositoryId)?.status).not.toBe('fresh')
    expect(summaries.get(repositoryId)?.status).not.toBe('changes_indexed')
  })

  it('agrees on bucket/status when duplicate branch rows exist for a repository', async () => {
    // The production anomaly (data_privacy_layer/master has two branch rows),
    // reproduced with a twist: the two rows disagree about indexing state, so
    // picking a DIFFERENT branch on each surface is observable rather than
    // coincidentally harmless. The fleet query's one_branch CTE,
    // repo-check.ts's loadBranch, and buildIncrementalIndexingSummaries's
    // branchByRepo map must all resolve to the same row (oldest createdAt,
    // then id) or this repo shows a different bucket on the fleet than on the
    // detail page for the same repository at the same moment.
    const [repo] = await db
      .insert(repositories)
      .values({
        userId: USER_ID,
        name: 'dual-duplicate-branch',
        cloneUrl: 'https://example.invalid/dual-duplicate-branch.git',
        provider: 'github',
        status: 'done',
      })
      .returning()
    ids.push(repo.id)

    const older = new Date(Date.now() - 60 * 60 * 1000)
    const newer = new Date()
    const [olderBranch] = await db
      .insert(branches)
      .values([
        {
          repositoryId: repo.id,
          name: 'master',
          createdAt: older,
          lastIndexedAt: new Date(),
          indexedCommitSha: 'abc123',
        },
        {
          repositoryId: repo.id,
          name: 'master',
          createdAt: newer,
          lastIndexedAt: null,
          indexedCommitSha: null,
        },
      ])
      .returning()

    await db.insert(indexingRuns).values({
      repositoryId: repo.id,
      branchId: olderBranch.id,
      kind: 'incremental',
      trigger: 'scheduled',
      status: 'completed_noop',
      finishedAt: new Date(),
    })

    const fleet = await getFreshnessFleet(new Date())
    const bucket = fleet.find((r) => r.repositoryId === repo.id)?.bucket
    const summaries = await getIncrementalIndexingSummaries([repo.id])
    const status = summaries.get(repo.id)?.status

    expect(bucket).toBeDefined()
    expect(status).toBe(bucketToSummaryStatus(bucket!, { changedFileCount: 0 }))
  })

  it('agrees on a null finished_at success (raw null, not defaulted to now)', async () => {
    // Latent today (both writers always set finishedAt), but the two surfaces
    // must keep agreeing if that ever changes. buildIncrementalIndexingSummaries
    // used to default a null finishedAt to `now` — looking freshly verified —
    // while the fleet query always passed the raw null through unchanged,
    // which classifyFreshness treats as "can't confirm verified_current."
    const repositoryId = await seed('dual-null-finished-at', { status: 'completed_noop' })
    await db
      .update(indexingRuns)
      .set({ finishedAt: null })
      .where(eq(indexingRuns.repositoryId, repositoryId))

    const fleet = await getFreshnessFleet(new Date())
    const bucket = fleet.find((r) => r.repositoryId === repositoryId)?.bucket
    const summaries = await getIncrementalIndexingSummaries([repositoryId])
    const status = summaries.get(repositoryId)?.status

    expect(bucket).toBeDefined()
    expect(status).toBe(bucketToSummaryStatus(bucket!, { changedFileCount: 0 }))
  })
})

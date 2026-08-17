import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '../client.js'
import { branches, indexingRuns, repositories, user } from '../schema.js'
import { deleteExpiredIndexingRunBatch } from './indexing-run-retention.js'

const USER_ID = 'retention-test-user'
let repositoryId: string
let branchId: string

beforeAll(async () => {
  const now = new Date()
  await db
    .insert(user)
    .values({
      id: USER_ID,
      name: 'r',
      email: 'retention@test.local',
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
  const [repo] = await db
    .insert(repositories)
    .values({
      userId: USER_ID,
      name: 'retention-test',
      cloneUrl: 'https://example.invalid/r.git',
      provider: 'github',
    })
    .returning()
  repositoryId = repo.id
  const [branch] = await db.insert(branches).values({ repositoryId, name: 'main' }).returning()
  branchId = branch.id

  const old = (days: number) => sql`now() - (${days} * interval '1 day')`
  // A branch that has been failing for months: newest run is a failure, and the
  // last success is well outside the 90-day cutoff.
  await db.insert(indexingRuns).values([
    {
      repositoryId,
      branchId,
      kind: 'incremental',
      trigger: 'scheduled',
      status: 'completed',
      createdAt: sql`${old(200)}` as unknown as Date,
      finishedAt: sql`${old(200)}` as unknown as Date,
    },
    {
      repositoryId,
      branchId,
      kind: 'incremental',
      trigger: 'scheduled',
      status: 'completed_noop',
      createdAt: sql`${old(150)}` as unknown as Date,
      finishedAt: sql`${old(150)}` as unknown as Date,
    },
    {
      repositoryId,
      branchId,
      kind: 'incremental',
      trigger: 'scheduled',
      status: 'failed',
      failureCode: 'unknown',
      createdAt: sql`${old(120)}` as unknown as Date,
      finishedAt: sql`${old(120)}` as unknown as Date,
    },
  ])
})

afterAll(async () => {
  await db.delete(repositories).where(eq(repositories.id, repositoryId))
  await db.delete(user).where(eq(user.id, USER_ID))
})

describe('deleteExpiredIndexingRunBatch', () => {
  it('keeps both anchors and deletes the rest', async () => {
    await deleteExpiredIndexingRunBatch(90, 1000)

    const remaining = await db
      .select({ status: indexingRuns.status })
      .from(indexingRuns)
      .where(eq(indexingRuns.branchId, branchId))
    const statuses = remaining.map((r) => r.status).sort()

    // The 120d failure is the newest check outcome; the 150d noop is the newest
    // success. The 200d completed run is neither and must be gone.
    expect(statuses).toEqual(['completed_noop', 'failed'])
  })
})

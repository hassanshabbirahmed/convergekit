import { branches, db, repositories, schedulerSweeps, user } from '@convergekit/db'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runCheckReposJob } from './incremental.js'

const USER_ID = 'check-repos-integration-test-user'
const created: string[] = []

beforeAll(async () => {
  await db
    .insert(user)
    .values({
      id: USER_ID,
      name: 'check-repos test',
      email: 'check-repos-integration@test.local',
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

/**
 * A fully-indexed, enabled, private GitHub repo whose owner has no stored
 * GitHub OAuth token. `resolveAuthenticatedCloneUrl` returns null for this
 * shape, so `checkOneRepository` takes the `no_clone_credentials` skip path —
 * a terminal outcome reached without any network access, and the only branch
 * of `checkOneRepository` reachable without a real git remote.
 */
async function makeUncredentialedRepo(name: string): Promise<string> {
  const [repo] = await db
    .insert(repositories)
    .values({
      userId: USER_ID,
      name,
      cloneUrl: `https://example.invalid/${name}.git`,
      provider: 'github',
      isPrivate: true,
      status: 'done',
    })
    .returning()
  created.push(repo.id)
  await db.insert(branches).values({
    repositoryId: repo.id,
    name: 'main',
    lastIndexedAt: new Date(),
    indexedCommitSha: 'abc1234567',
  })
  return repo.id
}

describe('check-repos', () => {
  it('never advances the heartbeat for an empty list', async () => {
    const before = await db.select().from(schedulerSweeps)

    await runCheckReposJob({ repositoryIds: [] })

    const after = await db.select().from(schedulerSweeps)
    expect(after).toHaveLength(before.length)
  })

  it('never advances the heartbeat while genuinely checking a repository', async () => {
    // Load-bearing case: with a real id in the list, checkOneRepository actually
    // runs (loop body executes), unlike the empty-list case above which only
    // proves an *unconditional* sweep write would be caught.
    const repositoryId = await makeUncredentialedRepo('check-repos-heartbeat-guard')
    const before = await db.select().from(schedulerSweeps)

    await runCheckReposJob({ repositoryIds: [repositoryId] })

    const after = await db.select().from(schedulerSweeps)
    // A bulk re-check must not look like a scheduler sweep, or an operator
    // could mask a dead scheduler by clicking the button.
    expect(after).toHaveLength(before.length)
  })
})

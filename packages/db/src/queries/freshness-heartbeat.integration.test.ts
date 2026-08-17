import { inArray } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { db } from '../client.js'
import { schedulerSweeps } from '../schema.js'
import { getSchedulerHeartbeat } from './freshness.js'

const NOW = new Date()

// Fixtures are dated in the FUTURE, and cleanup deletes only the ids these
// tests inserted.
//
// Both details matter. `getSchedulerHeartbeat` reads the single newest row in
// scheduler_sweeps, so past-dated fixtures lose to any real sweep the local
// worker has written — these tests would pass only on an empty table. The
// original version got that emptiness by truncating the table in afterEach,
// which silently destroyed real local heartbeat history (observed: 12 rows of
// genuine sweep records wiped by one test run). Future-dating makes each
// fixture deterministically newest without touching anything else, and
// id-scoped cleanup leaves real rows alone.
const hoursFromNow = (h: number) => new Date(NOW.getTime() + h * 60 * 60 * 1000)

const inserted: string[] = []

async function seed(
  values: Array<{
    startedAt: Date
    finishedAt: Date | null
    checked?: number
    noop?: number
    skipped?: number
  }>,
) {
  const rows = await db.insert(schedulerSweeps).values(values).returning({ id: schedulerSweeps.id })
  inserted.push(...rows.map((r) => r.id))
}

afterEach(async () => {
  if (inserted.length === 0) return
  await db.delete(schedulerSweeps).where(inArray(schedulerSweeps.id, inserted))
  inserted.length = 0
})

describe('getSchedulerHeartbeat', () => {
  it('reports a finished sweep with its counts', async () => {
    await seed([
      {
        startedAt: hoursFromNow(1),
        finishedAt: hoursFromNow(1),
        checked: 3,
        noop: 140,
        skipped: 5,
      },
    ])
    const heartbeat = await getSchedulerHeartbeat(NOW)
    expect(heartbeat.lastSweepFinishedAt).not.toBeNull()
    expect(heartbeat.noop).toBe(140)
  })

  it('reports an unfinished sweep as started-but-not-finished', async () => {
    // A sweep that started and died. The old max(created_at) proxy could not
    // represent this state at all.
    await seed([{ startedAt: hoursFromNow(2), finishedAt: null }])
    const heartbeat = await getSchedulerHeartbeat(NOW)
    expect(heartbeat.lastSweepStartedAt).not.toBeNull()
    expect(heartbeat.lastSweepFinishedAt).toBeNull()
  })

  it('reports the newest sweep, not the first', async () => {
    await seed([
      { startedAt: hoursFromNow(1), finishedAt: hoursFromNow(1), checked: 1 },
      { startedAt: hoursFromNow(9), finishedAt: hoursFromNow(9), checked: 7 },
    ])
    expect((await getSchedulerHeartbeat(NOW)).checked).toBe(7)
  })

  it('always supplies nextCheckAt regardless of sweep history', async () => {
    await seed([{ startedAt: hoursFromNow(1), finishedAt: hoursFromNow(1) }])
    expect((await getSchedulerHeartbeat(NOW)).nextCheckAt).toBeTruthy()
  })

  // The "no sweep has ever run → nulls, which the UI renders as an amber
  // advisory rather than a red outage" case is NOT tested here: proving it
  // requires an empty scheduler_sweeps table, and this suite runs against a
  // developer's real database. It is covered by the pure-function test in
  // apps/web (isHeartbeatStale returns false for a null lastSweepStartedAt) and
  // by the query's own `sweep ? … : null` shape.
})

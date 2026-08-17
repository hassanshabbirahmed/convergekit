import { isAllowedAccessPolicyRepository } from '@convergekit/config/access-policy'
import {
  getAnalyticsHealth,
  getAnalyticsKpis,
  getAnalyticsUtilization,
  getFreshnessFleet,
  getFreshnessIncidents,
  getSchedulerHeartbeat,
  RECHECKABLE_BUCKETS,
  summarizeCoverage,
  type FleetQueryRow,
} from '@convergekit/db'
// Dedicated pure subpath, NOT the @convergekit/db barrel — the barrel loads the DB
// client (requires DATABASE_URL at import); this module has no imports and
// is exercised by a unit test that runs without a database.
import { readRetentionDays } from '@convergekit/db/retention-days'
import { incrementalQueue } from '@convergekit/queues'
import type { FreshnessFleetRow } from '@convergekit/types'
import { Hono } from 'hono'
import { z } from 'zod'

export const adminAnalyticsRoutes = new Hono()

// `/admin/*` is already gated by requireAuth + requireAdmin in app.ts — do NOT
// re-apply auth here.

const windowSchema = z.enum(['7d', '30d', '90d'])

function parseWindow(raw: string | undefined) {
  return windowSchema.parse(raw ?? '30d')
}

const WINDOW_DAYS: Record<'7d' | '30d' | '90d', number> = { '7d': 7, '30d': 30, '90d': 90 }

/**
 * Apply the access policy here, not in @convergekit/db — that package has no
 * dependency on @convergekit/config and should not gain one for a single boolean.
 * provider/cloneUrl are dropped: they are server-side inputs only.
 */
export function decorateFleetWithPolicy(rows: FleetQueryRow[]): FreshnessFleetRow[] {
  return rows.map(({ provider, cloneUrl, ...rest }) => ({
    ...rest,
    outsidePolicy: !isAllowedAccessPolicyRepository({ provider, cloneUrl }),
  }))
}

adminAnalyticsRoutes.get('/kpis', async (c) => {
  let window
  try {
    window = parseWindow(c.req.query('window'))
  } catch {
    return c.json({ error: 'Invalid window. Use 7d, 30d, or 90d.' }, 400)
  }
  try {
    return c.json(await getAnalyticsKpis(window))
  } catch (error) {
    console.error('[admin-analytics] kpis failed', error)
    return c.json({ error: 'Failed to load KPI metrics.' }, 500)
  }
})

adminAnalyticsRoutes.get('/health', async (c) => {
  let window
  try {
    window = parseWindow(c.req.query('window'))
  } catch {
    return c.json({ error: 'Invalid window. Use 7d, 30d, or 90d.' }, 400)
  }
  try {
    return c.json(await getAnalyticsHealth(window))
  } catch (error) {
    console.error('[admin-analytics] health failed', error)
    return c.json({ error: 'Failed to load health metrics.' }, 500)
  }
})

adminAnalyticsRoutes.get('/utilization', async (c) => {
  let window
  try {
    window = parseWindow(c.req.query('window'))
  } catch {
    return c.json({ error: 'Invalid window. Use 7d, 30d, or 90d.' }, 400)
  }
  try {
    return c.json(await getAnalyticsUtilization(window))
  } catch (error) {
    console.error('[admin-analytics] utilization failed', error)
    return c.json({ error: 'Failed to load utilization metrics.' }, 500)
  }
})

adminAnalyticsRoutes.get('/freshness', async (c) => {
  let window
  try {
    window = parseWindow(c.req.query('window'))
  } catch {
    return c.json({ error: 'Invalid window. Use 7d, 30d, or 90d.' }, 400)
  }
  try {
    const now = new Date()
    // The window governs incidents only — coverage, heartbeat, and the fleet
    // are snapshots of now, not windowed.
    const since = new Date(now.getTime() - WINDOW_DAYS[window] * 24 * 60 * 60 * 1000)
    const [rawFleet, heartbeat, incidents] = await Promise.all([
      getFreshnessFleet(now),
      getSchedulerHeartbeat(now),
      getFreshnessIncidents(since),
    ])
    const fleet = decorateFleetWithPolicy(rawFleet)
    return c.json({
      coverage: summarizeCoverage(fleet.map((r) => r.bucket)),
      heartbeat,
      fleet,
      incidents,
      outsidePolicyCount: fleet.filter((r) => r.outsidePolicy).length,
      // Read from env, never hardcoded — the footnote must match what the
      // pruner actually enforces. process.env directly (not @convergekit/config's
      // `env`) so this route doesn't trigger full-server-env validation —
      // see lib/retention-days.ts.
      retentionDays: readRetentionDays(),
    })
  } catch (error) {
    console.error('[admin-analytics] freshness failed', error)
    return c.json({ error: 'Failed to load freshness analytics' }, 500)
  }
})

/** 50 ls-remote calls is well inside what the 6-hourly sweep already does. */
export const RECHECK_CAP = 50

export function buildRecheckResponse(input: { accepted: number; totalEligible: number }) {
  const remaining = Math.max(0, input.totalEligible - input.accepted)
  return { accepted: input.accepted, skipped: remaining, remaining }
}

/**
 * Eligibility lives here, not in @convergekit/db, because it depends on the access
 * policy — and a bucket-only filter would enqueue exactly the repos the UI
 * greys out. Selecting from the DECORATED fleet keeps the button's targets
 * identical to the rows it claims to act on.
 */
export function selectRecheckTargets(fleet: FreshnessFleetRow[], cap: number) {
  const eligible = fleet.filter(
    (row) => !row.outsidePolicy && RECHECKABLE_BUCKETS.includes(row.bucket),
  )
  return { ids: eligible.slice(0, cap).map((r) => r.repositoryId), totalEligible: eligible.length }
}

adminAnalyticsRoutes.post('/freshness/recheck', async (c) => {
  try {
    const fleet = decorateFleetWithPolicy(await getFreshnessFleet(new Date()))
    const { ids, totalEligible } = selectRecheckTargets(fleet, RECHECK_CAP)
    if (ids.length > 0) {
      // check-repos, never 'sync': a sync job requires resolved commit SHAs and
      // the worker rejects anything else unrecoverably. The SHAs do not exist
      // until the check itself runs.
      await incrementalQueue.add('check-repos', { repositoryIds: ids })
    }
    return c.json(buildRecheckResponse({ accepted: ids.length, totalEligible }), 202)
  } catch (error) {
    console.error('[admin-analytics] freshness recheck failed', error)
    return c.json({ error: 'Failed to enqueue re-check' }, 500)
  }
})

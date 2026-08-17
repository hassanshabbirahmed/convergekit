'use client'

import { analyticsApi, ApiError } from '@/lib/api-client'
import {
  RECHECKABLE_BUCKETS,
  type AnalyticsWindow,
  type FreshnessBucket,
  type FreshnessResponse,
} from '@convergekit/types'
import { useState } from 'react'
import { Card } from './dashboard-primitives'
import { FreshnessFleetTable } from './freshness-fleet-table'
import { countInBuckets } from './freshness-format'
import { FreshnessIncidents } from './freshness-incidents'
import { FreshnessTopStrip } from './freshness-top-strip'

/**
 * Composes the coverage/heartbeat strip, the fleet table, and the incidents
 * card into one tab. This is the consumer of the fetched FreshnessResponse —
 * every field on `data` is rendered by one of the three children below; none
 * of it is discarded.
 */
export function FreshnessSection({
  data,
  window,
  onReload,
}: {
  data: FreshnessResponse
  window: AnalyticsWindow
  onReload: () => void
}) {
  const now = new Date()

  // Defaults to the WHOLE fleet, not the needs-attention subset.
  //
  // The subset was the original default, on the reasoning that an operator
  // should land on what's wrong. In practice it made a card titled "Fleet"
  // show fewer rows than the coverage headline counted — 3 rows under "2 / 5" —
  // which reads as missing data, and did so to two separate readers.
  //
  // It was also redundant: sortFleet already orders by severity descending, so
  // the rows that need attention are at the top whether or not the healthy ones
  // are hidden. The filter was concealing repositories to surface problems the
  // sort surfaces anyway. The coverage bar's segments remain the way to narrow
  // to one bucket deliberately.
  const [filter, setFilter] = useState<readonly FreshnessBucket[] | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkMessage, setBulkMessage] = useState<string | null>(null)

  // RECHECKABLE_BUCKETS, not NEEDS_ATTENTION_BUCKETS: this count drives the
  // bulk button's own label and confirm, so it must match what the server
  // will actually enqueue (admin-analytics.ts's selectRecheckTargets), not
  // the table's broader "needs attention" framing — the two are legitimately
  // different sets and conflating them overstates what the button does.
  const eligibleForBulk = countInBuckets(data.fleet, RECHECKABLE_BUCKETS)

  function handleTopStripFilter(bucket: FreshnessBucket | null) {
    setFilter(bucket === null ? null : [bucket])
  }

  async function handleRecheckAll() {
    if (eligibleForBulk === 0) return
    // globalThis, not the bare identifier: sibling code in this file shadows
    // `window` with the AnalyticsWindow prop, so `window.confirm` would not
    // resolve to the browser global.
    const confirmed = globalThis.confirm(
      `Check now for ${eligibleForBulk} ${
        eligibleForBulk === 1 ? 'repository' : 'repositories'
      } eligible for an incremental re-check?`,
    )
    if (!confirmed) return
    setBulkBusy(true)
    setBulkMessage(null)
    try {
      const result = await analyticsApi.recheck()
      setBulkMessage(
        result.skipped > 0
          ? `Queued ${result.accepted}, skipped ${result.skipped} (already running or ineligible).`
          : `Queued ${result.accepted}.`,
      )
      onReload()
    } catch (err) {
      setBulkMessage(err instanceof ApiError ? err.message : 'Failed to queue recheck')
    } finally {
      setBulkBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Card title="Coverage">
        <div className="flex flex-col gap-4">
          <FreshnessTopStrip data={data} now={now} onFilter={handleTopStripFilter} />
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-100 pt-3">
            <button
              onClick={() => void handleRecheckAll()}
              disabled={bulkBusy || eligibleForBulk === 0}
              className="rounded border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {bulkBusy ? 'Queuing…' : `Check now (${eligibleForBulk})`}
            </button>
            {bulkMessage ? <span className="text-xs text-neutral-500">{bulkMessage}</span> : null}
          </div>
        </div>
      </Card>

      <FreshnessFleetTable rows={data.fleet} filter={filter} now={now} onReload={onReload} />

      <FreshnessIncidents
        incidents={data.incidents}
        window={window}
        retentionDays={data.retentionDays}
        now={now}
      />
    </div>
  )
}

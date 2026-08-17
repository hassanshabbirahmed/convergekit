'use client'

import { FRESHNESS_BUCKETS, type FreshnessBucket, type FreshnessResponse } from '@convergekit/types'
import { BUCKET_LABELS, BUCKET_TONE, formatRelative, isHeartbeatStale } from './freshness-format'

export function FreshnessTopStrip({
  data,
  now,
  onFilter,
}: {
  data: FreshnessResponse
  now: Date
  onFilter: (bucket: FreshnessBucket | null) => void
}) {
  const { coverage, heartbeat, outsidePolicyCount } = data

  // M = 0 must render an empty state, never 0/0 or a division by zero.
  if (coverage.total === 0) {
    return <p className="text-sm text-neutral-500">No repositories yet.</p>
  }

  const segments = FRESHNESS_BUCKETS.filter((b) => coverage.counts[b] > 0)
  const stale = isHeartbeatStale(heartbeat, now)
  const incomplete = Boolean(heartbeat.lastSweepStartedAt && !heartbeat.lastSweepFinishedAt)

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-3">
        <span className="text-2xl font-semibold tabular-nums">
          {coverage.counts.verified_current} / {coverage.total}
        </span>
        <span className="text-sm text-neutral-500">verified current · now</span>
      </div>

      {/* The bar partitions the whole fleet, so its widths sum to 100% by
          construction — it audits the headline number visually. */}
      <div className="flex h-3 w-full overflow-hidden rounded-full">
        {segments.map((bucket) => (
          <button
            key={bucket}
            onClick={() => onFilter(bucket)}
            style={{ width: `${(coverage.counts[bucket] / coverage.total) * 100}%` }}
            className={`${BUCKET_TONE[bucket]} h-full`}
            title={`${BUCKET_LABELS[bucket]}: ${coverage.counts[bucket]}`}
            aria-label={`${BUCKET_LABELS[bucket]}: ${coverage.counts[bucket]}`}
          />
        ))}
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <button onClick={() => onFilter(null)} className="text-neutral-500 underline">
          Show all
        </button>
        {segments.map((bucket) => (
          <button key={bucket} onClick={() => onFilter(bucket)} className="text-neutral-600">
            <span className={`mr-1 inline-block h-2 w-2 rounded-full ${BUCKET_TONE[bucket]}`} />
            {BUCKET_LABELS[bucket]} {coverage.counts[bucket]}
          </button>
        ))}
      </div>

      {/* Three distinct states, deliberately. "Never ran" is NOT an outage —
          it is also what a freshly migrated database looks like, and a red
          alarm there would teach operators to ignore the red alarm. */}
      {heartbeat.lastSweepStartedAt === null ? (
        <p className="text-sm text-amber-700">
          No sweep recorded yet — the scheduler has not completed a pass since this was deployed.
          Expected by {new Date(heartbeat.nextCheckAt).toISOString().slice(11, 16)} UTC.
        </p>
      ) : stale ? (
        <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">
          Scheduler has not run in {formatRelative(heartbeat.lastSweepStartedAt, now)}.
        </div>
      ) : (
        <p className="text-sm text-neutral-500">
          Last sweep {formatRelative(heartbeat.lastSweepStartedAt, now)} · next at{' '}
          {new Date(heartbeat.nextCheckAt).toISOString().slice(11, 16)} UTC
          {incomplete ? ' · last sweep did not finish' : null}
        </p>
      )}

      {outsidePolicyCount > 0 ? (
        <p className="text-xs text-neutral-500">
          {outsidePolicyCount} {outsidePolicyCount === 1 ? 'repository is' : 'repositories are'}{' '}
          outside the access policy — indexed by the scheduler, not actionable here.
        </p>
      ) : null}
    </div>
  )
}

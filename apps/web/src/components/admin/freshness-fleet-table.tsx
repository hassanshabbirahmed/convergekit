'use client'

import { ApiError, repositoriesApi } from '@/lib/api-client'
import type { FreshnessBucket, FreshnessFleetRow } from '@convergekit/types'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useState } from 'react'
import { Card, SimpleTable } from './dashboard-primitives'
import {
  BUCKET_LABELS,
  BUCKET_TONE,
  describeCheckNowOutcome,
  describeFleetScope,
  formatRelative,
  gateCheckNow,
  isNeedsAttentionFilter,
  sortFleet,
} from './freshness-format'

function BucketPill({ bucket }: { bucket: FreshnessBucket }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-700">
      <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${BUCKET_TONE[bucket]}`} />
      {BUCKET_LABELS[bucket]}
    </span>
  )
}

type CheckState = 'idle' | 'checking' | 'reused' | 'error'

function disabledButton(label: string, title: string) {
  return (
    <button
      disabled
      title={title}
      className="cursor-not-allowed rounded border border-neutral-200 px-2 py-1 text-xs text-neutral-300"
    >
      {label}
    </button>
  )
}

/**
 * Per-row "Check now". Gated (via gateCheckNow, freshness-format.ts) on three
 * independent reasons a row is a dead end, evaluated in priority order:
 * policy exclusion (no API access at all), an in-flight check (needs
 * nothing, must never be told it needs a full re-index — see gateCheckNow's
 * doc comment for why this must outrank the next gate), and bucket (an
 * incremental check is structurally the wrong remedy for e.g. never_indexed
 * or stuck_indexing — those need a full re-index). Without the bucket gate
 * the button silently no-ops for exactly the rows an operator is most likely
 * to click, since they're in the default needs-attention filter.
 *
 * A resolved 'reused' outcome from a click is the same "in-flight" state as
 * the bucket-derived gate, just discovered after the fact instead of before —
 * both render "Already running", never an error. Every other outcome is
 * classified by describeCheckNowOutcome so nothing collapses into a plain
 * "idle" that looks identical to a successful trigger. The row's own
 * bucket/timestamps only settle once the parent reloads, via `onReload`.
 */
function CheckNowCell({ row, onReload }: { row: FreshnessFleetRow; onReload: () => void }) {
  const [state, setState] = useState<CheckState>('idle')
  const [message, setMessage] = useState<string | null>(null)

  const gate = gateCheckNow(row)

  if (gate === 'outsidePolicy') {
    return disabledButton('Check now', 'Outside the access policy — not actionable here')
  }
  if (gate === 'inProgress' || state === 'reused') {
    return disabledButton(
      'Already running',
      'A check is already running for this repository — nothing to do right now.',
    )
  }
  if (gate === 'notRecheckable') {
    return disabledButton(
      'Check now',
      'This bucket needs a full re-index, not an incremental check — not actionable here.',
    )
  }

  const busy = state === 'checking'
  const label = busy ? 'Checking…' : 'Check now'

  async function handleClick() {
    setState('checking')
    setMessage(null)
    try {
      const { outcome } = await repositoriesApi.checkIncrementalNow(row.repositoryId)
      const described = describeCheckNowOutcome(outcome)
      setState(described.reused ? 'reused' : 'idle')
      setMessage(described.message)
      onReload()
    } catch (err) {
      setState('error')
      setMessage(err instanceof ApiError ? err.message : 'Check failed')
    }
  }

  return (
    <div className="flex flex-col items-start gap-0.5">
      <button
        onClick={() => void handleClick()}
        disabled={busy}
        className="rounded border border-neutral-300 px-2 py-1 text-xs text-neutral-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {label}
      </button>
      {message ? (
        <span className={`text-xs ${state === 'error' ? 'text-red-600' : 'text-neutral-500'}`}>
          {message}
        </span>
      ) : null}
    </div>
  )
}

export function FreshnessFleetTable({
  rows,
  filter,
  now,
  onReload,
}: {
  rows: FreshnessFleetRow[]
  filter: readonly FreshnessBucket[] | null
  now: Date
  onReload: () => void
}) {
  const { locale } = useParams<{ locale: string }>()
  const visible = filter ? rows.filter((r) => filter.includes(r.bucket)) : rows
  const sorted = sortFleet(visible)

  // Deliberately no count here: this filter excludes verified_current,
  // in_progress, AND paused, so an empty result can be any mix of those three
  // buckets, not "all N verified" — the coverage bar above carries the counts.
  const empty = isNeedsAttentionFilter(filter)
    ? 'Nothing needs attention — see the coverage bar above for the breakdown.'
    : 'No repositories match this filter.'

  return (
    <Card title={describeFleetScope({ visible: sorted.length, total: rows.length, filter })}>
      <SimpleTable
        rows={sorted}
        empty={empty}
        rowKey={(row) => row.repositoryId}
        columns={[
          {
            header: 'Repository',
            cell: (row) =>
              row.outsidePolicy ? (
                <span className="inline-flex items-center gap-1.5">
                  <span title="Outside the access policy — not actionable here">
                    {row.repositoryName}
                  </span>
                  <span className="rounded-full bg-neutral-200 px-1.5 py-0.5 text-[10px] font-medium text-neutral-600">
                    Outside policy
                  </span>
                </span>
              ) : (
                <Link href={`/${locale}/repositories/${row.repositoryId}`} className="underline">
                  {row.repositoryName}
                </Link>
              ),
          },
          { header: 'Status', cell: (row) => <BucketPill bucket={row.bucket} /> },
          { header: 'Last verified', cell: (row) => formatRelative(row.lastVerifiedAt, now) },
          {
            header: 'Last change indexed',
            cell: (row) => formatRelative(row.lastChangeIndexedAt, now),
          },
          { header: 'Reason', cell: (row) => row.failureReason ?? row.failureCode ?? '—' },
          { header: '', cell: (row) => <CheckNowCell row={row} onReload={onReload} /> },
        ]}
      />
    </Card>
  )
}

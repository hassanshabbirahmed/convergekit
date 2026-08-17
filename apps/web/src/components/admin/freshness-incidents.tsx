'use client'

import type { AnalyticsWindow, FreshnessIncident } from '@convergekit/types'
import { useState } from 'react'
import { Card, SimpleTable } from './dashboard-primitives'
import { formatRelative } from './freshness-format'

function IncidentStatePill({ recovered }: { recovered: boolean }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
        recovered ? 'bg-neutral-200 text-neutral-600' : 'bg-red-100 text-red-700'
      }`}
    >
      {recovered ? 'Recovered' : 'Active'}
    </span>
  )
}

/** Repo count expands in place to the affected names — no separate navigation. */
function RepoCountCell({ incident }: { incident: FreshnessIncident }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <div>
      <button
        onClick={() => setExpanded((e) => !e)}
        aria-expanded={expanded}
        className="underline decoration-dotted underline-offset-2"
      >
        {incident.repositoryCount}
      </button>
      {expanded ? (
        <ul className="mt-1 space-y-0.5 text-xs font-normal text-neutral-500">
          {incident.repositoryNames.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export function FreshnessIncidents({
  incidents,
  window,
  retentionDays,
  now,
}: {
  incidents: FreshnessIncident[]
  window: AnalyticsWindow
  retentionDays: number
  now: Date
}) {
  return (
    <Card title={`Incidents · last ${window}`}>
      <SimpleTable
        rows={incidents}
        empty="No incidents in this window."
        rowKey={(i) => i.failureCode}
        columns={[
          { header: 'Code', cell: (i) => i.failureCode },
          { header: 'Repos', cell: (i) => <RepoCountCell incident={i} /> },
          { header: 'First seen', cell: (i) => formatRelative(i.firstSeen, now) },
          { header: 'Last seen', cell: (i) => formatRelative(i.lastSeen, now) },
          { header: 'State', cell: (i) => <IncidentStatePill recovered={i.recovered} /> },
        ]}
      />
      <p className="mt-3 text-xs text-neutral-500">Run history retained for {retentionDays} days</p>
    </Card>
  )
}

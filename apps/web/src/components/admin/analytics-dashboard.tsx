'use client'

import { analyticsApi } from '@/lib/api-client'
import type {
  AnalyticsWindow,
  FreshnessResponse,
  HealthResponse,
  KpiResponse,
  UtilizationResponse,
} from '@convergekit/types'
import { useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import { FreshnessSection } from './freshness-section'
import { HealthSection } from './health-section'
import { KpiStrip } from './kpi-strip'
import { UtilizationSection } from './utilization-section'

const WINDOWS: AnalyticsWindow[] = ['7d', '30d', '90d']

const TABS = ['overview', 'health', 'utilization', 'freshness'] as const
type Tab = (typeof TABS)[number]

const TAB_LABELS: Record<Tab, string> = {
  overview: 'Overview',
  health: 'Health',
  utilization: 'Utilization',
  freshness: 'Freshness',
}

// Module-scope loaders so their identity is stable across renders. Inline arrow
// wrappers would be re-created every render, churning the useCallback/useEffect
// below into an infinite refetch loop.
const loadKpis = (w: AnalyticsWindow) => analyticsApi.kpis(w)
const loadHealth = (w: AnalyticsWindow) => analyticsApi.health(w)
const loadUtilization = (w: AnalyticsWindow) => analyticsApi.utilization(w)
const loadFreshness = (w: AnalyticsWindow) => analyticsApi.freshness(w)

/** Reads/writes the active tab via the `?tab=` query param so a tab is a shareable URL. */
function useTabParam(): [Tab, (t: Tab) => void] {
  const router = useRouter()
  const params = useSearchParams()
  const raw = params.get('tab')
  const active: Tab = (TABS as readonly string[]).includes(raw ?? '') ? (raw as Tab) : 'overview'
  const setTab = useCallback(
    (tab: Tab) => {
      const next = new URLSearchParams(params.toString())
      next.set('tab', tab)
      router.replace(`?${next.toString()}`, { scroll: false })
    },
    [params, router],
  )
  return [active, setTab]
}

/**
 * Generic per-section async state so one failed fetch never blanks the page.
 * `enabled` gates the fetch so a tab that has never been activated does not
 * fire its request — see the `visited` tracking in AnalyticsDashboard below.
 */
function useSection<T>(
  load: (w: AnalyticsWindow) => Promise<T>,
  window: AnalyticsWindow,
  enabled: boolean,
) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const run = useCallback(() => {
    setLoading(true)
    setError(null)
    load(window)
      .then(setData)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Failed to load'))
      .finally(() => setLoading(false))
  }, [load, window])

  useEffect(() => {
    if (enabled) run()
  }, [enabled, run])

  return { data, error, loading, reload: run }
}

export function AnalyticsDashboard() {
  const [window, setWindow] = useState<AnalyticsWindow>('30d')
  const [activeTab, setActiveTab] = useTabParam()

  // Tabs mount lazily on first activation and then stay mounted — each section
  // below owns useSection fetch state, so unmounting on switch would discard
  // it and force a refetch + skeleton flash every time an operator tabs back.
  // Seed with the tab from the URL so a direct link/reload doesn't first mount
  // "overview" before swapping to the requested tab.
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set([activeTab]))
  useEffect(() => {
    setVisited((prev) => (prev.has(activeTab) ? prev : new Set(prev).add(activeTab)))
  }, [activeTab])

  const kpis = useSection<KpiResponse>(loadKpis, window, visited.has('overview'))
  const health = useSection<HealthResponse>(loadHealth, window, visited.has('health'))
  const utilization = useSection<UtilizationResponse>(
    loadUtilization,
    window,
    visited.has('utilization'),
  )
  const freshness = useSection<FreshnessResponse>(loadFreshness, window, visited.has('freshness'))

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-8 px-6 py-10">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Analytics</h1>
        <div className="flex gap-1 rounded-md border border-neutral-200 p-0.5">
          {WINDOWS.map((w) => (
            <button
              key={w}
              onClick={() => setWindow(w)}
              className={`rounded px-3 py-1 text-sm ${
                window === w ? 'bg-foreground text-background' : 'text-neutral-500'
              }`}
            >
              {w}
            </button>
          ))}
        </div>
      </header>

      <nav
        className="flex gap-1 rounded-md border border-neutral-200 p-0.5"
        aria-label="Analytics sections"
      >
        {TABS.map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            aria-current={activeTab === tab ? 'page' : undefined}
            className={`rounded px-3 py-1 text-sm ${
              activeTab === tab ? 'bg-foreground text-background' : 'text-neutral-500'
            }`}
          >
            {TAB_LABELS[tab]}
          </button>
        ))}
      </nav>

      {visited.has('overview') && (
        <div className={activeTab === 'overview' ? undefined : 'hidden'}>
          <SectionFrame title="Overview" state={kpis}>
            {(data) => <KpiStrip data={data} />}
          </SectionFrame>
        </div>
      )}

      {visited.has('health') && (
        <div className={activeTab === 'health' ? undefined : 'hidden'}>
          <SectionFrame title="Health" state={health}>
            {(data) => <HealthSection data={data} />}
          </SectionFrame>
        </div>
      )}

      {visited.has('utilization') && (
        <div className={activeTab === 'utilization' ? undefined : 'hidden'}>
          <SectionFrame title="Utilization" state={utilization}>
            {(data) => <UtilizationSection data={data} />}
          </SectionFrame>
        </div>
      )}

      {visited.has('freshness') && (
        <div className={activeTab === 'freshness' ? undefined : 'hidden'}>
          <SectionFrame title="Freshness" state={freshness}>
            {(data) => <FreshnessSection data={data} window={window} onReload={freshness.reload} />}
          </SectionFrame>
        </div>
      )}
    </div>
  )
}

/** Renders loading / error (with retry) / data states for a section. */
export function SectionFrame<T>({
  title,
  state,
  children,
}: {
  title: string
  state: { data: T | null; error: string | null; loading: boolean; reload: () => void }
  children: (data: T) => React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button onClick={state.reload} className="text-xs text-neutral-500 hover:text-neutral-900">
          Refresh
        </button>
      </div>
      {state.loading ? (
        <div className="h-24 animate-pulse rounded-lg bg-neutral-100" />
      ) : state.error ? (
        <div className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-700">
          {state.error}{' '}
          <button onClick={state.reload} className="underline">
            Retry
          </button>
        </div>
      ) : state.data ? (
        children(state.data)
      ) : null}
    </div>
  )
}

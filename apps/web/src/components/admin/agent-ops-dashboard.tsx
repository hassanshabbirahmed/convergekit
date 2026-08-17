'use client'

import { agentOpsApi } from '@/lib/api-client'
import { describeError, formatStartedAt, formatTokens, listStatusBadge, PILL_CLASS } from '@/lib/agent-run-format'
import type { AgentRunSummary } from '@convergekit/types'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'

const RefreshIcon = () => (
  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <path d="M21 3v6h-6" />
  </svg>
)
const ChevronRight = () => (
  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="m9 18 6-6-6-6" />
  </svg>
)
const InfoIcon = () => (
  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 16v-4M12 8h.01" strokeLinecap="round" />
  </svg>
)

function StatusPill({ status }: { status: string }) {
  const { label, tone } = listStatusBadge(status)
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${PILL_CLASS[tone]}`}>
      {status === 'running' && <span className="h-1.5 w-1.5 rounded-full bg-blue-500 motion-safe:animate-pulse" />}
      {label}
    </span>
  )
}

function ModePill({ mode }: { mode: string }) {
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
        mode === 'agentic' ? 'bg-indigo-50 text-indigo-700' : 'bg-neutral-100 text-neutral-600'
      }`}
    >
      {mode}
    </span>
  )
}

export function AgentOpsDashboard() {
  const router = useRouter()
  const params = useParams<{ locale: string }>()
  const searchParams = useSearchParams()
  const [mode, setMode] = useState<'linear' | 'agentic'>('linear')
  const [runs, setRuns] = useState<AgentRunSummary[]>([])
  const [repoFilter, setRepoFilter] = useState<string>('all')
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const runHref = useCallback(
    (runId: string) => `/${params.locale}/admin/agent-ops/${runId}`,
    [params.locale],
  )

  const load = useCallback(async () => {
    try {
      const [{ mode }, { runs }] = await Promise.all([agentOpsApi.getDefaultMode(), agentOpsApi.listRuns({ limit: 50 })])
      setMode(mode)
      setRuns(runs)
    } catch (err) {
      console.error('agent-ops: failed to load runs', err)
      setError(`Failed to load agent runs. ${describeError(err)}`)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // Legacy deep-link (?run=<id>, used by old settings-tab links) → the run detail page.
  useEffect(() => {
    const runId = searchParams.get('run')
    if (runId) router.replace(runHref(runId))
  }, [searchParams, router, runHref])

  // Poll while any run is in progress so status/progress columns stay live.
  const runsRef = useRef(runs)
  runsRef.current = runs
  useEffect(() => {
    const timer = setInterval(() => {
      if (runsRef.current.some((r) => r.status === 'running')) void load()
    }, 4000)
    return () => clearInterval(timer)
  }, [load])

  async function refresh() {
    setRefreshing(true)
    await load()
    setRefreshing(false)
  }

  async function changeDefault(next: 'linear' | 'agentic') {
    try {
      await agentOpsApi.setDefaultMode(next)
      setMode(next)
    } catch (err) {
      console.error('agent-ops: failed to update default mode', err)
      setError(`Failed to update the default mode. ${describeError(err)}`)
    }
  }

  const repoNames = [...new Set(runs.map((r) => r.repositoryName).filter((n): n is string => !!n))]
  const visible = repoFilter === 'all' ? runs : runs.filter((r) => r.repositoryName === repoFilter)

  return (
    <main className="min-h-[calc(100vh-4rem)] overflow-y-auto px-8 py-8">
      <div className="mx-auto max-w-5xl">
        <div className="flex items-end justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-neutral-400">Operations</p>
            <h1 className="mt-1 text-2xl font-semibold text-neutral-900">Agent Ops</h1>
            <p className="mt-1 text-sm text-neutral-500">All wiki generation runs. Open a trace to see agent activity per run.</p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={repoFilter}
              onChange={(e) => setRepoFilter(e.target.value)}
              className="rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-sm text-neutral-700"
            >
              <option value="all">All repositories</option>
              {repoNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <button
              onClick={() => void refresh()}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
            >
              <span className={refreshing ? 'motion-safe:animate-spin' : ''}>
                <RefreshIcon />
              </span>
              Refresh
            </button>
          </div>
        </div>

        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</div>
        )}

        {/* Default mode card */}
        <div className="mt-6 flex items-center justify-between rounded-xl border border-neutral-200 bg-white p-5">
          <div>
            <div className="font-medium text-neutral-900">Default wiki mode for new repositories</div>
            <div className="text-sm text-neutral-500">Existing per-repo overrides are preserved.</div>
          </div>
          <div className="flex rounded-lg border border-neutral-200 p-0.5">
            {(['linear', 'agentic'] as const).map((m) => (
              <button
                key={m}
                onClick={() => void changeDefault(m)}
                className={`rounded-md px-4 py-1.5 text-sm font-medium capitalize transition-colors ${
                  mode === m ? 'bg-white text-neutral-900 shadow-sm ring-1 ring-neutral-200' : 'text-neutral-500 hover:text-neutral-800'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {/* Runs card */}
        <div className="mt-6 rounded-xl border border-neutral-200 bg-white">
          <div className="border-b border-neutral-100 p-5">
            <div className="font-medium text-neutral-900">Runs · {visible.length}</div>
            <div className="text-sm text-neutral-500">Agentic runs keep full traces for 30 days; linear runs log phases only.</div>
          </div>

          {visible.length === 0 ? (
            <div className="p-8 text-center text-sm text-neutral-400">No runs yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs font-medium uppercase tracking-wide text-neutral-400">
                    <th className="px-5 py-3 font-medium">Run</th>
                    <th className="px-5 py-3 font-medium">Repository</th>
                    <th className="px-5 py-3 font-medium">Mode</th>
                    <th className="px-5 py-3 font-medium">Status</th>
                    <th className="px-5 py-3 font-medium">Sections</th>
                    <th className="px-5 py-3 font-medium">Tokens</th>
                    <th className="px-5 py-3 font-medium">Failures</th>
                    <th className="px-5 py-3 font-medium">Started</th>
                    <th className="px-5 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {visible.map((run) => {
                    const tokens = run.liveTokens || run.promptTokens + run.completionTokens
                    return (
                      <tr
                        key={run.id}
                        onClick={() => router.push(runHref(run.id))}
                        className="cursor-pointer border-t border-neutral-100 hover:bg-neutral-50/60"
                      >
                        <td className="px-5 py-3 font-mono text-xs text-neutral-700">{run.id.slice(0, 8)}</td>
                        <td className="px-5 py-3 font-medium text-neutral-900">{run.repositoryName ?? run.repositoryId.slice(0, 8)}</td>
                        <td className="px-5 py-3">
                          <ModePill mode={run.mode} />
                        </td>
                        <td className="px-5 py-3">
                          <StatusPill status={run.status} />
                        </td>
                        <td className="px-5 py-3 font-mono text-xs text-neutral-700">
                          {run.pagesTotal !== null ? `${run.pagesDone} / ${run.pagesTotal}` : '—'}
                        </td>
                        <td className="px-5 py-3 text-neutral-700">{tokens > 0 ? formatTokens(tokens) : '—'}</td>
                        <td className="px-5 py-3">
                          {run.failedSteps > 0 ? (
                            <span className="font-medium text-red-600">{run.failedSteps} ✕</span>
                          ) : (
                            <span className="text-neutral-400">—</span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-neutral-500">{formatStartedAt(run.startedAt)}</td>
                        <td className="px-5 py-3 text-right">
                          <span className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50">
                            Trace
                            <ChevronRight />
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <p className="mt-3 flex items-center gap-1.5 text-xs text-neutral-400">
          <InfoIcon />
          Traces stream live while a run is in progress and are retained for 30 days after completion.
        </p>
      </div>
    </main>
  )
}

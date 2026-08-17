'use client'

import { agentOpsApi, ApiError } from '@/lib/api-client'
import { describeError, formatOffset, formatTokens, PILL_CLASS, runStatusBadge } from '@/lib/agent-run-format'
import { buildRunTimeline, ORCHESTRATOR, type RunTimeline, type TimelineBar } from '@/lib/agent-timeline'
import type { AgentRunSummary, AgentStepSummary } from '@convergekit/types'
import { useParams, useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

type RunData = { run: AgentRunSummary; steps: AgentStepSummary[] }

// ─── Per-agent theming ────────────────────────────────────────────────────────
interface AgentTheme {
  dot: string
  bar: string
  cardTop: string
  icon: string
}
const AGENT_THEME: Record<string, AgentTheme> = {
  [ORCHESTRATOR]: { dot: 'bg-purple-500', bar: 'bg-purple-500', cardTop: 'border-t-purple-500', icon: 'bg-purple-50 text-purple-600' },
  'general-writer': { dot: 'bg-blue-500', bar: 'bg-blue-500', cardTop: 'border-t-blue-500', icon: 'bg-blue-50 text-blue-600' },
  'setup-writer': { dot: 'bg-teal-500', bar: 'bg-teal-600', cardTop: 'border-t-teal-500', icon: 'bg-teal-50 text-teal-600' },
  'api-writer': { dot: 'bg-orange-500', bar: 'bg-orange-500', cardTop: 'border-t-orange-500', icon: 'bg-orange-50 text-orange-600' },
  'diagram-writer': { dot: 'bg-emerald-600', bar: 'bg-emerald-600', cardTop: 'border-t-emerald-600', icon: 'bg-emerald-50 text-emerald-600' },
  'architecture-writer': { dot: 'bg-indigo-500', bar: 'bg-indigo-500', cardTop: 'border-t-indigo-500', icon: 'bg-indigo-50 text-indigo-600' },
  'data-model-writer': { dot: 'bg-cyan-600', bar: 'bg-cyan-600', cardTop: 'border-t-cyan-600', icon: 'bg-cyan-50 text-cyan-600' },
}
const FALLBACK_THEME: AgentTheme = { dot: 'bg-neutral-500', bar: 'bg-neutral-500', cardTop: 'border-t-neutral-500', icon: 'bg-neutral-100 text-neutral-600' }
const themeOf = (agent: string) => AGENT_THEME[agent] ?? FALLBACK_THEME

const HATCH = 'repeating-linear-gradient(45deg, transparent, transparent 4px, rgba(255,255,255,0.45) 4px, rgba(255,255,255,0.45) 8px)'

const durationLabel = (ms: number) => {
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
}
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

// ─── Small pieces ─────────────────────────────────────────────────────────────
function StatusDot({ status }: { status: string }) {
  const color = status === 'failed' || status === 'interrupted' ? 'bg-red-500' : status === 'running' ? 'bg-blue-500 motion-safe:animate-pulse' : 'bg-emerald-500'
  return <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${color}`} />
}

function FailBadge() {
  return (
    <span className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-red-500 text-[9px] font-bold text-white shadow">
      ✕
    </span>
  )
}

function RetryBadge() {
  return (
    <span className="absolute -left-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-[9px] font-bold text-white shadow">
      ↺
    </span>
  )
}

// ─── Timeline chart ───────────────────────────────────────────────────────────
function Bar({
  bar,
  totalMs,
  selected,
  onSelect,
}: {
  bar: TimelineBar
  totalMs: number
  selected: boolean
  onSelect: (id: string) => void
}) {
  const left = (bar.startMs / totalMs) * 100
  const width = Math.max(((bar.endMs - bar.startMs) / totalMs) * 100, 1.5)
  const theme = themeOf(bar.agent)
  const failed = bar.status === 'failed' || bar.status === 'interrupted'
  const running = bar.status === 'running'
  const base = failed
    ? 'border border-red-400 bg-red-100 text-red-700'
    : running
      ? 'bg-blue-500 text-white'
      : `${theme.bar} text-white`
  return (
    <button
      onClick={() => onSelect(bar.stepId)}
      title={`${bar.summary} · ${durationLabel(bar.endMs - bar.startMs)}`}
      style={{
        left: `${left}%`,
        width: `${width}%`,
        top: `${bar.track * 48 + 24}px`,
        backgroundImage: failed || running || bar.retry ? HATCH : undefined,
        backgroundSize: running ? '24px 24px' : undefined,
        animation: running ? 'agentops-barber 0.8s linear infinite' : undefined,
      }}
      className={`absolute h-7 -translate-y-1/2 truncate rounded-md px-2 text-left font-mono text-[11px] leading-7 shadow-sm transition-shadow ${base} ${
        selected ? 'ring-2 ring-neutral-900 ring-offset-1' : 'hover:shadow-md'
      }`}
    >
      {failed && <FailBadge />}
      {bar.retry && !failed && <RetryBadge />}
      {bar.label}
      {bar.retry && ' · retry'}
      {running && ' …'}
    </button>
  )
}

function TimelineCard({
  tl,
  selectedId,
  onSelect,
}: {
  tl: RunTimeline
  selectedId: string | null
  onSelect: (id: string) => void
}) {
  return (
    <div className="mt-6 rounded-xl border border-neutral-200 bg-white">
      <div className="flex items-center justify-between border-b border-neutral-100 px-5 py-4">
        <div>
          <div className="font-medium text-neutral-900">Run timeline</div>
          <div className="text-sm text-neutral-500">One lane per agent · bar length = wall-clock time · click a bar to inspect.</div>
        </div>
        <div className="flex items-center gap-4 text-xs text-neutral-500">
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-neutral-700" /> done</span>
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-red-500" /> failed</span>
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-blue-500" /> running</span>
        </div>
      </div>

      <div className="flex p-5">
        {/* Lane labels */}
        <div className="w-48 shrink-0 pr-4 pt-8">
          {tl.lanes.map((lane) => (
            <div key={lane.agent} style={{ height: lane.tracks * 48 }} className="flex items-center gap-2">
              <span className={`h-2 w-2 shrink-0 rounded-full ${themeOf(lane.agent).dot}`} />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 truncate font-mono text-xs font-semibold text-neutral-800">
                  {lane.agent}
                  {lane.failedCount > 0 && (
                    <span className="rounded bg-red-50 px-1 py-0.5 text-[10px] font-bold text-red-600">{lane.failedCount} ✕</span>
                  )}
                </div>
                <div className="truncate text-[11px] text-neutral-400">{lane.subtitle}</div>
              </div>
            </div>
          ))}
        </div>

        {/* Chart */}
        <div className="relative min-w-0 flex-1">
          {/* Round headers + tick labels */}
          <div className="relative h-8">
            {tl.rounds.map((r) => (
              <span
                key={r.round}
                style={{ left: `${(r.startMs / tl.totalMs) * 100}%` }}
                className="absolute top-0 pl-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-400"
              >
                Round {r.round}
              </span>
            ))}
            {tl.ticks.map((t) => (
              <span key={t} style={{ left: `${(t / tl.totalMs) * 100}%` }} className="absolute bottom-0 -translate-x-1/2 text-[10px] text-neutral-400">
                {Math.round(t / 1000)}s
              </span>
            ))}
          </div>

          <div className="relative">
            {/* Tick gridlines */}
            {tl.ticks.map((t) => (
              <span key={t} style={{ left: `${(t / tl.totalMs) * 100}%` }} className="absolute inset-y-0 border-l border-neutral-100" />
            ))}
            {/* Repair-round dividers */}
            {tl.rounds.filter((r) => r.round > 0).map((r) => (
              <span key={r.round} style={{ left: `${(r.startMs / tl.totalMs) * 100}%` }} className="absolute inset-y-0 border-l border-dashed border-neutral-300" />
            ))}
            {/* Now cursor */}
            {tl.nowMs !== null && (
              <span style={{ left: `${(tl.nowMs / tl.totalMs) * 100}%` }} className="absolute -bottom-5 inset-y-0 z-10 border-l-2 border-blue-400">
                <span className="absolute -bottom-0.5 left-1/2 -translate-x-1/2 rounded bg-blue-50 px-1 text-[10px] font-medium text-blue-600">now</span>
              </span>
            )}
            {/* Lanes */}
            {tl.lanes.map((lane) => (
              <div key={lane.agent} style={{ height: lane.tracks * 48 }} className="relative border-b border-neutral-50 last:border-b-0">
                {lane.bars.map((bar) => (
                  <Bar key={bar.stepId} bar={bar} totalMs={tl.totalMs} selected={selectedId === bar.stepId} onSelect={onSelect} />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
      <style>{`@keyframes agentops-barber { from { background-position: 0 0; } to { background-position: 24px 0; } }`}</style>
    </div>
  )
}

// ─── Failures ledger ──────────────────────────────────────────────────────────
function FailuresCard({ tl }: { tl: RunTimeline }) {
  if (tl.failures.length === 0) return null
  const recovered = tl.failures.filter((f) => f.resolution.kind === 'recovered').length
  const retrying = tl.failures.filter((f) => f.resolution.kind === 'retrying').length
  const summary = [recovered > 0 ? `${recovered} recovered` : null, retrying > 0 ? `${retrying} retrying` : null]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="mt-6 rounded-xl border border-red-200 bg-red-50/40">
      <div className="flex items-center justify-between border-b border-red-100 px-5 py-3">
        <div className="flex items-center gap-2 font-medium text-neutral-900">
          <svg viewBox="0 0 24 24" className="h-4 w-4 text-red-500" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
            <path d="M12 9v4M12 17h.01" />
          </svg>
          Failures · {tl.failures.length}
        </div>
        {summary && <div className="text-sm text-red-600">{summary}</div>}
      </div>
      <ul>
        {tl.failures.map((f, i) => (
          <li key={`${f.slug}-${i}`} className="flex items-center gap-3 px-5 py-2.5 text-sm">
            <span className="w-10 shrink-0 font-mono text-xs text-neutral-500">{formatOffset(f.atMs)}</span>
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />
            <span className="shrink-0 font-mono text-xs font-semibold text-neutral-800">{f.slug}</span>
            <span className="min-w-0 flex-1 truncate text-red-600">{f.message}</span>
            {f.resolution.kind === 'recovered' && (
              <span className="shrink-0 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200">
                ↺ recovered {formatOffset(f.resolution.afterMs)}
              </span>
            )}
            {f.resolution.kind === 'retrying' && (
              <span className="shrink-0 rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700 ring-1 ring-blue-200">↺ retrying…</span>
            )}
            {f.resolution.kind === 'unresolved' && (
              <span className="shrink-0 rounded-full bg-neutral-100 px-2.5 py-0.5 text-xs font-medium text-neutral-600">unresolved</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

// ─── Agent cards ──────────────────────────────────────────────────────────────
function AgentCards({ tl }: { tl: RunTimeline }) {
  return (
    <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
      {tl.cards.map((card) => {
        const theme = themeOf(card.agent)
        return (
          <div key={card.agent} className={`rounded-xl border border-neutral-200 border-t-4 bg-white p-4 ${theme.cardTop}`}>
            <div className="flex items-center gap-2.5">
              <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${theme.icon}`}>
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  {card.agent === ORCHESTRATOR ? (
                    <path d="M12 2 2 7l10 5 10-5-10-5ZM2 17l10 5 10-5M2 12l10 5 10-5" />
                  ) : (
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6ZM14 2v6h6M16 13H8M16 17H8M10 9H8" />
                  )}
                </svg>
              </span>
              <div className="min-w-0">
                <div className="truncate font-mono text-xs font-semibold text-neutral-900">{card.agent}</div>
                <div className="flex items-center gap-1.5 text-[11px] text-neutral-500">
                  {card.working ? (
                    <>
                      <span className="h-1.5 w-1.5 rounded-full bg-blue-500 motion-safe:animate-pulse" /> working
                    </>
                  ) : (
                    'idle'
                  )}
                </div>
              </div>
            </div>
            <div className="mt-3 flex items-center gap-2 text-xs text-neutral-600">
              <span className="font-semibold text-neutral-900">{card.steps}</span> steps
              <span className="font-semibold text-neutral-900">{formatTokens(card.tokens)}</span> tok
              {card.failedCount > 0 && <span className="font-semibold text-red-600">{card.failedCount} failed</span>}
            </div>
            <ul className="mt-2.5 space-y-1.5">
              {card.pages.map((p) => (
                <li key={p.label} className="flex items-center gap-2 font-mono text-[11px] text-neutral-700">
                  <StatusDot status={p.status} />
                  <span className="truncate">
                    {p.label}
                    {p.retry && <span className="text-neutral-400"> · retry</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </div>
  )
}

// ─── Inspector ────────────────────────────────────────────────────────────────
function Inspector({ bar, onClose }: { bar: TimelineBar; onClose: () => void }) {
  const theme = themeOf(bar.agent)
  const detail = (bar.detail ?? {}) as { toolCalls?: Array<{ toolName: string; argKeys: string[] }> }
  const toolCalls = detail.toolCalls ?? []
  const [verb, ...rest] = bar.summary.split(' ')
  const statusLabel = bar.status === 'done' ? 'done' : bar.status
  const statusTone =
    bar.status === 'done' ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' : bar.status === 'running' ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-200' : 'bg-red-50 text-red-700 ring-1 ring-red-200'
  return (
    <aside className="sticky top-0 h-screen w-[340px] shrink-0 overflow-y-auto border-l border-neutral-200 bg-white p-5">
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-2">
          <span className={`h-2 w-2 rounded-full ${theme.dot}`} />
          <span className="font-mono text-sm font-semibold text-neutral-900">{bar.agent}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusTone}`}>{statusLabel}</span>
          <button onClick={onClose} className="text-neutral-400 hover:text-neutral-600" aria-label="Close inspector">
            ✕
          </button>
        </div>
      </div>

      <div className="mt-4 text-lg text-neutral-900">
        {verb} <span className="font-mono font-semibold">{rest.join(' ')}</span>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2">
        {[
          { value: formatTokens(bar.tokens), label: 'tokens' },
          { value: formatOffset(bar.startMs), label: 'started' },
          { value: durationLabel(bar.endMs - bar.startMs), label: 'duration' },
        ].map((s) => (
          <div key={s.label}>
            <div className="text-lg font-semibold text-neutral-900">{s.value}</div>
            <div className="text-[10px] font-medium uppercase tracking-wide text-neutral-400">{s.label}</div>
          </div>
        ))}
      </div>

      <div className="mt-6">
        <div className="text-xs font-medium uppercase tracking-wide text-neutral-400">Tool calls · {toolCalls.length}</div>
        {toolCalls.length === 0 ? (
          <div className="mt-2 text-sm text-neutral-400">No tool calls recorded.</div>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {toolCalls.map((tc, i) => (
              <li key={i} className="flex items-center gap-2 rounded-lg border border-neutral-200 px-3 py-2 font-mono text-xs">
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-neutral-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6ZM14 2v6h6" />
                </svg>
                <span className="font-semibold text-neutral-800">{tc.toolName}</span>
                <span className="text-neutral-400">({tc.argKeys.join(', ')})</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {bar.detail != null && (
        <details className="mt-5">
          <summary className="cursor-pointer text-sm font-medium text-neutral-700">Raw payload</summary>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-neutral-50 p-3 text-[11px] leading-relaxed text-neutral-600">
            {JSON.stringify(bar.detail, null, 2)}
          </pre>
        </details>
      )}
    </aside>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────
export function AgentRunDetail() {
  const router = useRouter()
  const params = useParams<{ locale: string; runId: string }>()
  const [data, setData] = useState<RunData | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const listHref = `/${params.locale}/admin/agent-ops`

  const load = useCallback(async () => {
    try {
      const next = await agentOpsApi.getRun(params.runId)
      // A 200 with a malformed/empty body must surface as an error, not an eternal loading state.
      if (!next?.run) {
        setError('The run response was empty — try refreshing.')
        return
      }
      setData(next)
      setNow(Date.now())
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setError('This run no longer exists (pruned or cleared).')
        return
      }
      console.error('agent-ops: failed to load run', err)
      setError(`Failed to load the run. ${describeError(err)}`)
    }
  }, [params.runId])

  useEffect(() => {
    void load()
  }, [load])

  // Live: poll while running so bars grow, retries appear, and the now-cursor advances.
  const runningRef = useRef(false)
  runningRef.current = data?.run.status === 'running'
  useEffect(() => {
    const timer = setInterval(() => {
      if (runningRef.current) void load()
    }, 3000)
    return () => clearInterval(timer)
  }, [load])

  const tl = useMemo(() => (data ? buildRunTimeline(data.run, data.steps, now) : null), [data, now])
  const selectedBar = useMemo(
    () => tl?.lanes.flatMap((l) => l.bars).find((b) => b.stepId === selectedId) ?? null,
    [tl, selectedId],
  )

  if (error) {
    return (
      <main className="p-8">
        <button onClick={() => router.push(listHref)} className="text-sm text-neutral-500 hover:text-neutral-800">
          ‹ All runs
        </button>
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</div>
      </main>
    )
  }
  if (!data || !tl) {
    return <main className="p-8 text-sm text-neutral-400">Loading run…</main>
  }

  const { run } = data
  const statusBadge = runStatusBadge(run.status)
  const progress = tl.progress.total !== null ? ` · ${tl.progress.done} of ${tl.progress.total} pages complete` : ''

  return (
    <div className="flex min-h-[calc(100vh-4rem)]">
      <main className="min-w-0 flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto max-w-6xl">
          <button onClick={() => router.push(listHref)} className="flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800">
            ‹ All runs
          </button>

          {/* Header */}
          <div className="mt-4 flex items-start justify-between gap-6">
            <div>
              <p className="font-mono text-xs font-semibold uppercase tracking-wider text-neutral-400">
                Run {run.id.slice(0, 8)} · {run.mode}
              </p>
              <h1 className="mt-1 text-3xl font-semibold text-neutral-900">{run.repositoryName ?? run.repositoryId.slice(0, 8)}</h1>
              <p className="mt-1 text-sm text-neutral-500">
                Agentic wiki generation · started {clock(run.startedAt)} ·{' '}
                <span className={`font-medium ${PILL_CLASS[statusBadge.tone].split(' ').pop()}`}>{statusBadge.label.toLowerCase()}</span>
                {progress}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-6">
              {[
                { value: String(tl.stats.agents), label: 'agents', tone: 'text-neutral-900' },
                { value: String(tl.stats.steps), label: 'steps', tone: 'text-neutral-900' },
                { value: formatTokens(tl.stats.tokens), label: 'tokens', tone: 'text-neutral-900' },
                { value: String(tl.stats.failed), label: 'failed', tone: tl.stats.failed > 0 ? 'text-red-600' : 'text-neutral-900' },
              ].map((s) => (
                <div key={s.label} className="text-center">
                  <div className={`text-xl font-semibold ${s.tone}`}>{s.value}</div>
                  <div className="text-[10px] font-medium uppercase tracking-wide text-neutral-400">{s.label}</div>
                </div>
              ))}
              {tl.running && (
                <span title="Run cancellation ships next — the run continues to completion.">
                  <button disabled className="cursor-not-allowed rounded-lg border border-red-300 px-4 py-1.5 text-sm font-medium text-red-500 opacity-60">
                    Stop run
                  </button>
                </span>
              )}
            </div>
          </div>

          <TimelineCard tl={tl} selectedId={selectedId} onSelect={(id) => setSelectedId(id === selectedId ? null : id)} />
          <FailuresCard tl={tl} />
          <AgentCards tl={tl} />

          <p className="mt-4 flex items-center gap-1.5 text-xs text-neutral-400">
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <circle cx="12" cy="12" r="10" />
              <path d="M12 16v-4M12 8h.01" strokeLinecap="round" />
            </svg>
            Failed bars carry a ✕ badge and hatch; their retries carry ↺. The ledger tracks every failure to resolution. Full step detail opens
            in the inspector.
          </p>
        </div>
      </main>

      {selectedBar && <Inspector bar={selectedBar} onClose={() => setSelectedId(null)} />}
    </div>
  )
}

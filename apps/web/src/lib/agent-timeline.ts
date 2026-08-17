import type { AgentRunSummary, AgentStepSummary } from '@convergekit/types'

/**
 * Pure timeline engine for the agent-run visualization. Derives Gantt lanes, bar geometry,
 * repair-round boundaries, retry links, and the failure ledger from raw trace steps.
 *
 * Geometry rules (how step rows encode time):
 *  - `subagent` steps are written via tracer.begin/complete: createdAt IS the start, and
 *    latencyMs is filled on completion (0 while in flight → the bar extends to `now`).
 *  - Every other node records post-hoc via tracer.step/traceNode: createdAt is the END and
 *    latencyMs the duration, so start = createdAt - latencyMs.
 */

export type BarStatus = 'done' | 'failed' | 'running' | 'interrupted'

export interface TimelineBar {
  stepId: string
  seq: number
  agent: string
  /** Page slug for writer steps; null for orchestrator steps. */
  slug: string | null
  /** Bar text: the page slug for writers, the node name for orchestrator steps. */
  label: string
  startMs: number
  endMs: number
  status: BarStatus
  /** Vertical sub-track within the lane (concurrent same-agent bars must not overlap). */
  track: number
  /** A prior attempt at the same page failed — this bar is its retry. */
  retry: boolean
  round: number | null
  tokens: number
  summary: string
  detail: unknown
}

export interface TimelineLane {
  agent: string
  subtitle: string
  failedCount: number
  /** Number of vertical sub-tracks needed to render this lane without overlaps. */
  tracks: number
  bars: TimelineBar[]
}

export interface FailureEntry {
  slug: string
  atMs: number
  message: string
  resolution: { kind: 'recovered'; afterMs: number } | { kind: 'retrying' } | { kind: 'unresolved' }
}

export interface AgentCardPage {
  label: string
  status: BarStatus
  retry: boolean
}

export interface AgentCard {
  agent: string
  subtitle: string
  working: boolean
  steps: number
  tokens: number
  failedCount: number
  pages: AgentCardPage[]
}

export interface RunTimeline {
  lanes: TimelineLane[]
  /** Repair-round boundaries: [{ round: 0, startMs: 0 }, { round: 1, startMs: … }]. */
  rounds: Array<{ round: number; startMs: number }>
  /** Axis: total span of the chart and evenly spaced tick positions (ms). */
  totalMs: number
  ticks: number[]
  failures: FailureEntry[]
  cards: AgentCard[]
  stats: { agents: number; steps: number; tokens: number; failed: number }
  progress: { done: number; total: number | null }
  running: boolean
  /** Position of the `now` cursor while running (ms from run start). */
  nowMs: number | null
}

export const ORCHESTRATOR = 'orchestrator'

export const AGENT_SUBTITLES: Record<string, string> = {
  [ORCHESTRATOR]: 'plans & re-routes',
  'architecture-writer': 'architecture & design',
  'api-writer': 'API surfaces',
  'data-model-writer': 'data models',
  'setup-writer': 'setup & config',
  'diagram-writer': 'mermaid & flows',
  'general-writer': 'general pages',
}

export function agentOf(node: string): string {
  return node.startsWith('specialist:') ? node.slice('specialist:'.length) : ORCHESTRATOR
}

interface StepDetail {
  slug?: string
  round?: number
  error?: string
}

function detailOf(step: AgentStepSummary): StepDetail {
  return step.detail && typeof step.detail === 'object' ? (step.detail as StepDetail) : {}
}

function slugOf(step: AgentStepSummary): string | null {
  return detailOf(step).slug ?? null
}

const stepTokens = (s: AgentStepSummary) => (s.promptTokens || 0) + (s.completionTokens || 0)

/** Pick a tick interval giving at most `maxTicks` divisions of the span. */
export function niceTicks(totalMs: number, maxTicks = 5): number[] {
  const candidatesSec = [5, 10, 15, 20, 30, 60, 90, 120, 180, 300, 600, 1200]
  const stepSec = candidatesSec.find((c) => totalMs / (c * 1000) <= maxTicks) ?? 1800
  const ticks: number[] = []
  for (let t = 0; t <= totalMs; t += stepSec * 1000) ticks.push(t)
  return ticks
}

export function buildRunTimeline(
  run: Pick<AgentRunSummary, 'startedAt' | 'status'>,
  steps: AgentStepSummary[],
  now: number,
): RunTimeline {
  const runStart = new Date(run.startedAt).getTime()
  const running = run.status === 'running'
  const ordered = [...steps].sort((a, b) => a.seq - b.seq)

  // Slugs whose earlier attempt failed — later attempts at the same slug render as retries.
  const failedSlugSeq = new Map<string, number>()
  for (const s of ordered) {
    const slug = slugOf(s)
    if (slug && s.summary.startsWith('failed') && !failedSlugSeq.has(slug)) failedSlugSeq.set(slug, s.seq)
  }

  const bars: TimelineBar[] = ordered.map((s) => {
    const at = new Date(s.createdAt).getTime() - runStart
    const isSubagent = s.kind === 'subagent'
    const inFlight = isSubagent && s.latencyMs === 0 && s.summary.startsWith('writing')
    const startMs = Math.max(0, isSubagent ? at : at - (s.latencyMs || 0))
    const endMs = isSubagent ? (inFlight ? Math.max(startMs, now - runStart) : startMs + s.latencyMs) : at
    const slug = slugOf(s)
    let status: BarStatus = 'done'
    if (s.summary.startsWith('failed')) status = 'failed'
    else if (inFlight) status = running ? 'running' : 'interrupted'
    return {
      stepId: s.id,
      seq: s.seq,
      agent: agentOf(s.node),
      slug,
      label: slug ?? s.node,
      startMs,
      endMs: Math.max(endMs, startMs),
      status,
      track: 0,
      retry: slug !== null && (failedSlugSeq.get(slug) ?? Infinity) < s.seq,
      round: detailOf(s).round ?? null,
      tokens: stepTokens(s),
      summary: s.summary,
      detail: s.detail,
    }
  })

  // Lanes: orchestrator first, then specialists in order of first appearance. Concurrent bars in
  // the same lane (fan-out runs several pages per agent at once) are packed onto vertical
  // sub-tracks via greedy interval partitioning so they never hide each other.
  const laneOrder: string[] = [ORCHESTRATOR]
  for (const b of bars) if (!laneOrder.includes(b.agent)) laneOrder.push(b.agent)
  const lanes: TimelineLane[] = laneOrder.map((agent) => {
    const laneBars = bars.filter((b) => b.agent === agent)
    const trackEnds: number[] = []
    for (const b of [...laneBars].sort((a, x) => a.startMs - x.startMs)) {
      const t = trackEnds.findIndex((end) => end <= b.startMs)
      if (t === -1) {
        b.track = trackEnds.length
        trackEnds.push(b.endMs)
      } else {
        b.track = t
        trackEnds[t] = b.endMs
      }
    }
    return {
      agent,
      subtitle: AGENT_SUBTITLES[agent] ?? '',
      failedCount: laneBars.filter((b) => b.status === 'failed').length,
      tracks: Math.max(trackEnds.length, 1),
      bars: laneBars,
    }
  })

  // Repair-round boundaries from writer bars (round 0 always starts at 0).
  const roundNumbers = [...new Set(bars.map((b) => b.round).filter((r): r is number => r !== null))].sort(
    (a, b) => a - b,
  )
  const rounds = roundNumbers.map((round) => ({
    round,
    startMs: round === 0 ? 0 : Math.min(...bars.filter((b) => b.round === round).map((b) => b.startMs)),
  }))

  // Failure ledger: every failed writer step, tracked to its resolution. Slug + error come from
  // the bar's own fields — no positional lookups back into the step array.
  const failures: FailureEntry[] = bars
    .filter((b): b is TimelineBar & { slug: string } => b.status === 'failed' && b.slug !== null)
    .map((f) => {
      const later = bars.filter((b) => b.slug === f.slug && b.seq > f.seq)
      const recovered = later.find((b) => b.summary.startsWith('wrote'))
      const retrying = later.find((b) => b.status === 'running')
      const error = (f.detail as StepDetail | null)?.error
      const message = (error ?? f.summary).replace(/^Error:\s*/, '')
      // Clamped: a sibling agent can finish the same page BEFORE this attempt fails (concurrent
      // fan-out), which would read as a negative recovery time.
      if (recovered) return { slug: f.slug, atMs: f.endMs, message, resolution: { kind: 'recovered', afterMs: Math.max(0, recovered.endMs - f.endMs) } }
      if (retrying) return { slug: f.slug, atMs: f.endMs, message, resolution: { kind: 'retrying' } }
      return { slug: f.slug, atMs: f.endMs, message, resolution: { kind: 'unresolved' } }
    })

  // Agent summary cards: latest status per page, plus lane totals.
  const cards: AgentCard[] = lanes.map((lane) => {
    const bySlug = new Map<string, AgentCardPage>()
    for (const b of lane.bars) bySlug.set(b.label, { label: b.label, status: b.status, retry: b.retry })
    return {
      agent: lane.agent,
      subtitle: lane.subtitle,
      working: lane.bars.some((b) => b.status === 'running'),
      steps: lane.bars.length,
      tokens: lane.bars.reduce((sum, b) => sum + b.tokens, 0),
      failedCount: lane.failedCount,
      pages: [...bySlug.values()],
    }
  })

  const spanEnd = Math.max(...bars.map((b) => b.endMs), running ? now - runStart : 0, 1)
  const totalMs = spanEnd * 1.05

  const doneSlugs = new Set(
    ordered.filter((s) => s.kind === 'subagent' && s.summary.startsWith('wrote')).map((s) => slugOf(s)),
  )
  doneSlugs.delete(null)
  const routerStep = ordered.find((s) => s.node === 'router')
  const routes = routerStep && (detailOf(routerStep) as { routes?: unknown[] }).routes
  const total = Array.isArray(routes) ? routes.length : null

  return {
    lanes,
    rounds,
    totalMs,
    ticks: niceTicks(totalMs),
    failures,
    cards,
    stats: {
      agents: lanes.length,
      steps: steps.length,
      tokens: bars.reduce((sum, b) => sum + b.tokens, 0),
      failed: bars.filter((b) => b.status === 'failed').length,
    },
    progress: { done: doneSlugs.size, total },
    running,
    nowMs: running ? now - runStart : null,
  }
}

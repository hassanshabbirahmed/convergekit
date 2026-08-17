import { describe, expect, it } from 'vitest'
import type { AgentStepSummary } from '@convergekit/types'
import { agentOf, buildRunTimeline, niceTicks, ORCHESTRATOR } from './agent-timeline.js'

const T0 = Date.parse('2026-07-04T19:00:00.000Z')
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
const run = (status = 'running') => ({ startedAt: at(0), status }) as never

let seq = 0
function step(partial: Partial<AgentStepSummary> & { node: string; summary: string }): AgentStepSummary {
  return {
    id: `s${seq}`,
    seq: seq++,
    kind: partial.node.startsWith('specialist:') ? 'subagent' : 'orchestrate',
    detail: null,
    promptTokens: 0,
    completionTokens: 0,
    latencyMs: 0,
    createdAt: at(0),
    ...partial,
  } as AgentStepSummary
}

function reset() {
  seq = 0
}

describe('agentOf', () => {
  it('maps specialist nodes to their agent and everything else to the orchestrator', () => {
    expect(agentOf('specialist:api-writer')).toBe('api-writer')
    expect(agentOf('planner')).toBe(ORCHESTRATOR)
    expect(agentOf('preflight')).toBe(ORCHESTRATOR)
  })
})

describe('buildRunTimeline geometry', () => {
  it('post-hoc steps end at createdAt and start latencyMs earlier', () => {
    reset()
    const tl = buildRunTimeline(run(), [step({ node: 'planner', summary: 'planned 4 pages', createdAt: at(10), latencyMs: 4000 })], T0 + 20_000)
    const bar = tl.lanes[0].bars[0]
    expect(bar).toMatchObject({ agent: ORCHESTRATOR, startMs: 6000, endMs: 10_000, status: 'done' })
  })

  it('subagent steps start at createdAt; completed ones span their latency', () => {
    reset()
    const tl = buildRunTimeline(
      run(),
      [step({ node: 'specialist:diagram-writer', summary: 'wrote architecture', createdAt: at(12), latencyMs: 23_000, detail: { slug: 'architecture', round: 0 } })],
      T0 + 60_000,
    )
    const bar = tl.lanes.find((l) => l.agent === 'diagram-writer')!.bars[0]
    expect(bar).toMatchObject({ startMs: 12_000, endMs: 35_000, status: 'done', label: 'architecture', round: 0 })
  })

  it('in-flight writer bars extend to now while the run is running', () => {
    reset()
    const tl = buildRunTimeline(
      run('running'),
      [step({ node: 'specialist:api-writer', summary: 'writing public-api', createdAt: at(40), latencyMs: 0, detail: { slug: 'public-api', round: 1 } })],
      T0 + 55_000,
    )
    const bar = tl.lanes.find((l) => l.agent === 'api-writer')!.bars[0]
    expect(bar).toMatchObject({ startMs: 40_000, endMs: 55_000, status: 'running' })
    expect(tl.nowMs).toBe(55_000)
    expect(tl.running).toBe(true)
  })

  it('marks still-writing bars as interrupted once the run is terminal', () => {
    reset()
    const tl = buildRunTimeline(
      run('failed'),
      [step({ node: 'specialist:api-writer', summary: 'writing public-api', createdAt: at(40), latencyMs: 0, detail: { slug: 'public-api', round: 0 } })],
      T0 + 90_000,
    )
    expect(tl.lanes.find((l) => l.agent === 'api-writer')!.bars[0].status).toBe('interrupted')
    expect(tl.nowMs).toBeNull()
  })
})

describe('buildRunTimeline lanes, rounds, retries', () => {
  it('orders lanes orchestrator-first then by first appearance, with subtitles', () => {
    reset()
    const tl = buildRunTimeline(
      run(),
      [
        step({ node: 'ingest', summary: 'loaded mind map', createdAt: at(1), latencyMs: 500 }),
        step({ node: 'specialist:setup-writer', summary: 'wrote getting-started', createdAt: at(5), latencyMs: 2000, detail: { slug: 'getting-started', round: 0 } }),
        step({ node: 'specialist:api-writer', summary: 'wrote public-api', createdAt: at(6), latencyMs: 2000, detail: { slug: 'public-api', round: 0 } }),
      ],
      T0 + 30_000,
    )
    expect(tl.lanes.map((l) => l.agent)).toEqual([ORCHESTRATOR, 'setup-writer', 'api-writer'])
    expect(tl.lanes[1].subtitle).toBe('setup & config')
  })

  it('flags later attempts at a previously-failed page as retries and computes round boundaries', () => {
    reset()
    const steps = [
      step({ node: 'specialist:api-writer', summary: 'failed internal-api', createdAt: at(4), latencyMs: 21_000, detail: { slug: 'internal-api', round: 0, error: 'Error: Wiki generation returned empty content' } }),
      step({ node: 'specialist:api-writer', summary: 'wrote internal-api', createdAt: at(48), latencyMs: 4000, detail: { slug: 'internal-api', round: 1 } }),
    ]
    const tl = buildRunTimeline(run(), steps, T0 + 60_000)
    const lane = tl.lanes.find((l) => l.agent === 'api-writer')!
    expect(lane.bars[0].retry).toBe(false)
    expect(lane.bars[1].retry).toBe(true)
    expect(lane.failedCount).toBe(1)
    expect(tl.rounds).toEqual([
      { round: 0, startMs: 0 },
      { round: 1, startMs: 48_000 },
    ])
  })
})

describe('failure ledger', () => {
  it('tracks a failure to recovery with the elapsed time, stripping the Error: prefix', () => {
    reset()
    const tl = buildRunTimeline(
      run(),
      [
        step({ node: 'specialist:api-writer', summary: 'failed internal-api', createdAt: at(0), latencyMs: 4000, detail: { slug: 'internal-api', round: 0, error: 'Error: Wiki generation returned empty content' } }),
        step({ node: 'specialist:api-writer', summary: 'wrote internal-api', createdAt: at(50), latencyMs: 2000, detail: { slug: 'internal-api', round: 1 } }),
      ],
      T0 + 60_000,
    )
    expect(tl.failures).toEqual([
      {
        slug: 'internal-api',
        atMs: 4000,
        message: 'Wiki generation returned empty content',
        resolution: { kind: 'recovered', afterMs: 48_000 },
      },
    ])
  })

  it('reports retrying while a new attempt is in flight, unresolved otherwise', () => {
    reset()
    const failing = step({ node: 'specialist:api-writer', summary: 'failed public-api', createdAt: at(10), latencyMs: 1000, detail: { slug: 'public-api', round: 0 } })
    const retrying = step({ node: 'specialist:api-writer', summary: 'writing public-api', createdAt: at(30), latencyMs: 0, detail: { slug: 'public-api', round: 1 } })
    expect(buildRunTimeline(run('running'), [failing, retrying], T0 + 40_000).failures[0].resolution).toEqual({ kind: 'retrying' })
    reset()
    const failedOnly = step({ node: 'specialist:api-writer', summary: 'failed public-api', createdAt: at(10), latencyMs: 1000, detail: { slug: 'public-api', round: 0 } })
    expect(buildRunTimeline(run('failed'), [failedOnly], T0 + 40_000).failures[0].resolution).toEqual({ kind: 'unresolved' })
  })
})

describe('stats, cards, progress, ticks', () => {
  it('aggregates stats, per-agent cards (latest page status), and router-based progress', () => {
    reset()
    const steps = [
      step({ node: 'router', summary: 'routed 3 pages', createdAt: at(3), latencyMs: 1000, detail: { routes: [{ slug: 'a' }, { slug: 'b' }, { slug: 'c' }] } }),
      step({ node: 'specialist:general-writer', summary: 'wrote a', createdAt: at(5), latencyMs: 2000, detail: { slug: 'a', round: 0 }, promptTokens: 100, completionTokens: 50 }),
      step({ node: 'specialist:general-writer', summary: 'failed b', createdAt: at(6), latencyMs: 2000, detail: { slug: 'b', round: 0 } }),
      step({ node: 'specialist:general-writer', summary: 'writing b', createdAt: at(20), latencyMs: 0, detail: { slug: 'b', round: 1 } }),
      // the same page written twice (round 0 + repair) still counts once toward progress
      step({ node: 'specialist:general-writer', summary: 'wrote a', createdAt: at(25), latencyMs: 1000, detail: { slug: 'a', round: 1 } }),
    ]
    const tl = buildRunTimeline(run('running'), steps, T0 + 30_000)
    expect(tl.stats).toMatchObject({ agents: 2, steps: 5, failed: 1, tokens: 150 })
    expect(tl.progress).toEqual({ done: 1, total: 3 })
    const card = tl.cards.find((c) => c.agent === 'general-writer')!
    expect(card.working).toBe(true)
    expect(card.failedCount).toBe(1)
    expect(card.pages).toEqual([
      { label: 'a', status: 'done', retry: false },
      { label: 'b', status: 'running', retry: true },
    ])
  })

  it('packs concurrent same-agent bars onto separate sub-tracks, reusing freed tracks', () => {
    reset()
    const steps = [
      // two concurrent api-writer pages (0–24s and 4–25s) must not overlap visually
      step({ node: 'specialist:api-writer', summary: 'wrote public-api', createdAt: at(0), latencyMs: 24_000, detail: { slug: 'public-api', round: 0 } }),
      step({ node: 'specialist:api-writer', summary: 'failed internal-api', createdAt: at(4), latencyMs: 21_000, detail: { slug: 'internal-api', round: 0 } }),
      // starts after the first bar ended → reuses track 0
      step({ node: 'specialist:api-writer', summary: 'wrote salary', createdAt: at(28), latencyMs: 10_000, detail: { slug: 'salary', round: 0 } }),
    ]
    const lane = buildRunTimeline(run(), steps, T0 + 60_000).lanes.find((l) => l.agent === 'api-writer')!
    expect(lane.tracks).toBe(2)
    expect(lane.bars.map((b) => b.track)).toEqual([0, 1, 0])
  })

  it('picks tick intervals that keep at most five divisions', () => {
    expect(niceTicks(94_500)).toEqual([0, 20_000, 40_000, 60_000, 80_000])
    expect(niceTicks(9_000)).toEqual([0, 5000])
  })
})

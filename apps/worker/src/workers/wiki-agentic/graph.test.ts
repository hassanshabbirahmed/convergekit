import { beforeEach, describe, expect, it, vi } from 'vitest'

// ingest reads the mind map + file tree from @convergekit/db — mock them (no DB).
// vi.mock is hoisted above top-level consts, so define the mock fns via vi.hoisted.
const { getDocumentByPath, getDocumentPaths } = vi.hoisted(() => ({
  getDocumentByPath: vi.fn(),
  getDocumentPaths: vi.fn(),
}))
vi.mock('@convergekit/db', () => ({ getDocumentByPath, getDocumentPaths }))

import { AgentTracer, BudgetGuard, createLimiter, type TracePort } from '@convergekit/agents'
import type { NewWikiPage } from '@convergekit/db'
import { buildWikiGraph } from './graph.js'

let stepCounter = 0
const noopPort: TracePort = {
  createRun: async () => 'run',
  appendStep: async () => `step-${stepCounter++}`,
  updateStep: async () => {},
  finishRun: async () => {},
  markInterrupted: async () => {},
}

beforeEach(() => {
  getDocumentByPath.mockResolvedValue({ content: JSON.stringify({ name: 'repo', children: [{ name: 'A' }] }) })
  getDocumentPaths.mockResolvedValue([{ path: 'src/a.ts', programmingLanguage: 'ts' }])
})

describe('agentic wiki graph', () => {
  it('runs the repair loop, terminates at the cap, and publishes once', async () => {
    // Planner → one section + one content page; router → general-writer.
    const structured = vi.fn(async ({ role }: { role: string }) => {
      if (role === 'planner') {
        return {
          object: { sections: [{ slug: 'sec', title: 'Sec', summary: '', requiredTopic: true, pages: [{ slug: 'a', title: 'A', summary: '', intent: '', requiredTopic: false, candidatePaths: [] }] }] },
          usage: { promptTokens: 1, completionTokens: 1 },
        }
      }
      return { object: { routes: [{ slug: 'a', specialists: ['general-writer'], rationale: '' }] }, usage: { promptTokens: 1, completionTokens: 1 } }
    })

    // First writer attempt emits a thin stub (QA thin-page → repair); later attempts are clean.
    // (Repair is only triggered by deterministically-fixable issues — empty/thin pages, D4.)
    let writerCalls = 0
    const toolLoop = vi.fn(async ({ role }: { role: string }) => {
      if (role === 'writer') {
        writerCalls++
        const text = writerCalls === 1 ? '# A\n\nstub' : '# A\n\nClean body grounded in `src/a.ts`.'
        return { text, usage: { promptTokens: 1, completionTokens: 1 }, toolCalls: [], stepCount: 0 }
      }
      return { text: 'merged', usage: { promptTokens: 1, completionTokens: 1 }, toolCalls: [], stepCount: 0 }
    })

    // The tracer must be started before nodes call tracer.step() (which throws otherwise).
    const tracer = new AgentTracer(noopPort)
    await tracer.start({ repositoryId: 'r', branchId: 'b', kind: 'wiki-generation', mode: 'agentic' })

    const persisted: NewWikiPage[][] = []
    const graph = buildWikiGraph({
      repositoryId: 'r',
      tracer,
      budget: new BudgetGuard({ maxLlmCalls: 999, maxTokens: 9_999_999, maxWallClockMs: 9_999_999 }, () => 0, 0),
      limiter: createLimiter(4),
      usage: { prompt: 0, completion: 0 },
      subAgentMaxSteps: 3,
      repairCap: 2,
      floorPct: 0.7,
      minPageChars: 20,
      persist: async (rows) => {
        persisted.push(rows)
      },
      // Stubbed: the real default hits searchChunks via @convergekit/db, which this test mocks away.
      seedContext: async () => '',
      structured: structured as never,
      toolLoop: toolLoop as never,
    })

    const final = await graph.invoke(
      { repositoryId: 'r', branchId: 'b', commitSha: undefined, mindMap: '', fileTree: [], plan: [], routes: {}, contributions: [], pages: [], qaIssues: [], repairRound: 0, repairSlugs: [], status: undefined },
      { configurable: { thread_id: 't' } },
    )

    // Repair happened (thin page) and stayed bounded by the cap.
    expect(writerCalls).toBeGreaterThanOrEqual(2)
    expect(final.repairRound).toBeLessThanOrEqual(2)
    // Published exactly once; section row is nav-only.
    expect(persisted).toHaveLength(1)
    const bySlug = Object.fromEntries(persisted[0].map((r) => [r.slug, r]))
    expect(bySlug.sec.content).toBe('')
    // The REPAIRED (clean) body is what got published — not the first thin stub.
    expect(bySlug.a.content).toContain('Clean body')
    expect(bySlug.a.content).not.toContain('stub')
    expect(bySlug.a.status).toBe('done')
    // The thin-page warning for 'a' is gone from the final QA pass.
    expect(final.qaIssues.some((i) => i.pageSlug === 'a' && i.type === 'thin-page')).toBe(false)
    expect(final.status).not.toBe('failed')
  })
})

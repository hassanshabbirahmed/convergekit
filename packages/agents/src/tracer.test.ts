import { describe, expect, it } from 'vitest'
import { AgentTracer, type RunFinish, type RunInit, type StepPatch, type StepRecord, type TracePort } from './tracer.js'

class FakePort implements TracePort {
  runs: RunInit[] = []
  steps: Array<{ runId: string; step: StepRecord }> = []
  updates: Array<{ stepId: string; patch: StepPatch }> = []
  finishes: Array<{ runId: string; finish: RunFinish }> = []
  interrupted: string[] = []
  async createRun(init: RunInit) {
    this.runs.push(init)
    return 'run-1'
  }
  async appendStep(runId: string, step: StepRecord) {
    this.steps.push({ runId, step })
    return `step-${this.steps.length}`
  }
  async updateStep(stepId: string, patch: StepPatch) {
    this.updates.push({ stepId, patch })
  }
  async finishRun(runId: string, finish: RunFinish) {
    this.finishes.push({ runId, finish })
  }
  async markInterrupted(jobId: string) {
    this.interrupted.push(jobId)
  }
}

const init: RunInit = {
  repositoryId: 'r1',
  branchId: 'b1',
  kind: 'wiki-generation',
  mode: 'agentic',
  jobId: 'job-1',
  attempt: 2,
}

describe('AgentTracer', () => {
  it('marks prior runs interrupted, assigns sequential steps, and redacts detail', async () => {
    const port = new FakePort()
    const tracer = new AgentTracer(port)
    const runId = await tracer.start(init)
    expect(runId).toBe('run-1')
    expect(port.interrupted).toEqual(['job-1'])

    await tracer.step({ node: 'router', kind: 'route', summary: 'ok', detail: { content: 'secret code' } })
    await tracer.step({ node: 'publish', kind: 'publish', summary: 'done' })

    expect(port.steps.map((s) => s.step.seq)).toEqual([0, 1])
    expect((port.steps[0].step.detail as Record<string, unknown>).content).toBe('[REDACTED]')

    await tracer.finish({ status: 'succeeded', pageCount: 12 })
    expect(port.finishes[0].finish.status).toBe('succeeded')
  })

  it('throws if step/finish are called before start', async () => {
    const tracer = new AgentTracer(new FakePort())
    await expect(tracer.step({ node: 'x', kind: 'qa', summary: 's' })).rejects.toThrow()
  })

  it('traceNode records latency + summary on success', async () => {
    const port = new FakePort()
    let clock = 100
    const tracer = new AgentTracer(port, () => clock)
    await tracer.start(init)
    const result = await tracer.traceNode(
      'planner',
      'orchestrate',
      async () => {
        clock = 350
        return { pages: 7 }
      },
      (r) => ({ summary: `planned ${r.pages}`, promptTokens: 5 }),
    )
    expect(result).toEqual({ pages: 7 })
    expect(port.steps[0].step).toMatchObject({ node: 'planner', summary: 'planned 7', latencyMs: 250, promptTokens: 5 })
  })

  it('begin writes an in-flight step immediately; complete fills latency from the begin timestamp', async () => {
    const port = new FakePort()
    let clock = 1000
    const tracer = new AgentTracer(port, () => clock)
    await tracer.start(init)
    const id = await tracer.begin({ node: 'specialist:x', kind: 'subagent', summary: 'writing intro' })
    expect(port.steps[0].step).toMatchObject({ node: 'specialist:x', summary: 'writing intro', latencyMs: 0, seq: 0 })
    clock = 4200
    await tracer.complete(id, { summary: 'wrote intro', promptTokens: 10, completionTokens: 20 })
    expect(port.updates[0]).toEqual({
      stepId: id,
      patch: expect.objectContaining({ summary: 'wrote intro', latencyMs: 3200, promptTokens: 10, completionTokens: 20 }),
    })
  })

  it('complete redacts summary and detail like step does', async () => {
    const port = new FakePort()
    const tracer = new AgentTracer(port, () => 0)
    await tracer.start(init)
    const id = await tracer.begin({ node: 'n', kind: 'subagent', summary: 'writing x' })
    await tracer.complete(id, { summary: 'done', detail: { content: 'raw page text' } })
    expect((port.updates[0].patch.detail as Record<string, unknown>).content).toBe('[REDACTED]')
  })

  it('traceNode records an error step and rethrows', async () => {
    const port = new FakePort()
    const tracer = new AgentTracer(port, () => 0)
    await tracer.start(init)
    await expect(
      tracer.traceNode('router', 'route', async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(port.steps[0].step.summary).toContain('error: boom')
  })
})

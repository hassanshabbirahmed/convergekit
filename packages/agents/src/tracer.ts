import { sanitizeDetail, scrubSecrets } from './redact.js'

export type RunKind = 'wiki-generation' | 'deep-qa'
export type RunMode = 'linear' | 'agentic'
export type StepKind =
  | 'orchestrate'
  | 'route'
  | 'subagent'
  | 'merge'
  | 'assemble'
  | 'qa'
  | 'repair'
  | 'publish'

export interface RunInit {
  repositoryId: string
  branchId: string
  kind: RunKind
  mode: RunMode
  jobId?: string
  attempt?: number
}

export interface StepRecord {
  seq: number
  node: string
  kind: StepKind
  summary: string
  detail?: unknown
  promptTokens?: number
  completionTokens?: number
  latencyMs?: number
}

export interface RunFinish {
  status: 'succeeded' | 'partial' | 'failed'
  repairRounds?: number
  pageCount?: number
  issueCount?: number
  promptTokens?: number
  completionTokens?: number
  model?: string
  error?: string
}

export interface StepPatch {
  summary?: string
  detail?: unknown
  promptTokens?: number
  completionTokens?: number
  latencyMs?: number
}

export interface TracePort {
  createRun(init: RunInit): Promise<string>
  /** Returns the persisted step id (used by begin/complete for in-flight updates). */
  appendStep(runId: string, step: StepRecord): Promise<string>
  updateStep(stepId: string, patch: StepPatch): Promise<void>
  finishRun(runId: string, finish: RunFinish): Promise<void>
  /** Mark any prior `running` rows for this jobId as failed (retry supersedes). */
  markInterrupted(jobId: string): Promise<void>
}

export class AgentTracer {
  private seq = 0
  private runId: string | null = null
  private readonly inFlight = new Map<string, number>()

  /** `now` is injected so latency is deterministic in tests; production defaults to Date.now. */
  constructor(private readonly port: TracePort, private readonly now: () => number = () => Date.now()) {}

  async start(init: RunInit): Promise<string> {
    if (init.jobId) await this.port.markInterrupted(init.jobId)
    this.runId = await this.port.createRun(init)
    return this.runId
  }

  async step(step: Omit<StepRecord, 'seq'>): Promise<void> {
    if (!this.runId) throw new Error('AgentTracer.step called before start()')
    await this.port.appendStep(this.runId, {
      ...step,
      seq: this.seq++,
      summary: scrubSecrets(step.summary),
      detail: step.detail === undefined ? undefined : sanitizeDetail(step.detail),
    })
  }

  /** Insert an in-flight step immediately — visible in the trace UI while the node runs (D7). */
  async begin(step: Omit<StepRecord, 'seq' | 'latencyMs'>): Promise<string> {
    if (!this.runId) throw new Error('AgentTracer.begin called before start()')
    const id = await this.port.appendStep(this.runId, {
      ...step,
      seq: this.seq++,
      summary: scrubSecrets(step.summary),
      detail: step.detail === undefined ? undefined : sanitizeDetail(step.detail),
      latencyMs: 0,
    })
    this.inFlight.set(id, this.now())
    return id
  }

  /** Complete an in-flight step: fill summary/detail/tokens and the measured latency. */
  async complete(stepId: string, patch: Omit<StepPatch, 'latencyMs'>): Promise<void> {
    const startedAt = this.inFlight.get(stepId)
    this.inFlight.delete(stepId)
    await this.port.updateStep(stepId, {
      ...patch,
      summary: patch.summary === undefined ? undefined : scrubSecrets(patch.summary),
      detail: patch.detail === undefined ? undefined : sanitizeDetail(patch.detail),
      latencyMs: startedAt === undefined ? undefined : this.now() - startedAt,
    })
  }

  /**
   * Wrap a node's execution: time it, record a step (with latency), and on error
   * record a failure step before rethrowing. `summarize` derives the step summary/
   * detail/token counts from the node's result. This is the "wraps node execution"
   * behaviour the spec calls for; nodes can also call `step()` directly.
   */
  async traceNode<T>(
    node: string,
    kind: StepKind,
    fn: () => Promise<T>,
    summarize?: (result: T) => { summary: string; detail?: unknown; promptTokens?: number; completionTokens?: number },
  ): Promise<T> {
    const startedAt = this.now()
    try {
      const result = await fn()
      const meta = summarize?.(result)
      await this.step({
        node,
        kind,
        summary: meta?.summary ?? node,
        detail: meta?.detail,
        promptTokens: meta?.promptTokens,
        completionTokens: meta?.completionTokens,
        latencyMs: this.now() - startedAt,
      })
      return result
    } catch (err) {
      await this.step({
        node,
        kind,
        summary: `error: ${err instanceof Error ? err.message : String(err)}`,
        latencyMs: this.now() - startedAt,
      })
      throw err
    }
  }

  async finish(finish: RunFinish): Promise<void> {
    if (!this.runId) throw new Error('AgentTracer.finish called before start()')
    await this.port.finishRun(this.runId, {
      ...finish,
      error: finish.error ? scrubSecrets(finish.error) : undefined,
    })
  }
}

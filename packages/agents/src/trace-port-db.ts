import { db } from '@convergekit/db'
import { agentRuns, agentSteps } from '@convergekit/db/schema'
import { and, eq } from 'drizzle-orm'
import type { RunFinish, RunInit, StepPatch, StepRecord, TracePort } from './tracer.js'

export const dbTracePort: TracePort = {
  async createRun(init: RunInit): Promise<string> {
    const [row] = await db
      .insert(agentRuns)
      .values({
        repositoryId: init.repositoryId,
        branchId: init.branchId,
        kind: init.kind,
        mode: init.mode,
        jobId: init.jobId ?? null,
        attempt: init.attempt ?? 1,
        status: 'running',
      })
      .returning({ id: agentRuns.id })
    return row.id
  },

  async appendStep(runId: string, step: StepRecord): Promise<string> {
    const [row] = await db
      .insert(agentSteps)
      .values({
        runId,
        seq: step.seq,
        node: step.node,
        kind: step.kind,
        summary: step.summary,
        detail: step.detail ?? null,
        promptTokens: step.promptTokens ?? 0,
        completionTokens: step.completionTokens ?? 0,
        latencyMs: step.latencyMs ?? 0,
      })
      .returning({ id: agentSteps.id })
    return row.id
  },

  async updateStep(stepId: string, patch: StepPatch): Promise<void> {
    const set: Record<string, unknown> = {}
    if (patch.summary !== undefined) set.summary = patch.summary
    if (patch.detail !== undefined) set.detail = patch.detail
    if (patch.promptTokens !== undefined) set.promptTokens = patch.promptTokens
    if (patch.completionTokens !== undefined) set.completionTokens = patch.completionTokens
    if (patch.latencyMs !== undefined) set.latencyMs = patch.latencyMs
    if (Object.keys(set).length === 0) return
    await db.update(agentSteps).set(set).where(eq(agentSteps.id, stepId))
  },

  async finishRun(runId: string, finish: RunFinish): Promise<void> {
    await db
      .update(agentRuns)
      .set({
        status: finish.status,
        repairRounds: finish.repairRounds ?? 0,
        pageCount: finish.pageCount ?? 0,
        issueCount: finish.issueCount ?? 0,
        promptTokens: finish.promptTokens ?? 0,
        completionTokens: finish.completionTokens ?? 0,
        model: finish.model ?? null,
        error: finish.error ?? null,
        finishedAt: new Date(),
      })
      .where(eq(agentRuns.id, runId))
  },

  async markInterrupted(jobId: string): Promise<void> {
    // Guard: jobId is nullable in the schema. A falsy value would match all running rows
    // with a NULL job_id, so never run the update without a concrete jobId.
    if (!jobId) return
    await db
      .update(agentRuns)
      .set({ status: 'failed', error: 'superseded by retry', finishedAt: new Date() })
      .where(and(eq(agentRuns.jobId, jobId), eq(agentRuns.status, 'running')))
  },
}

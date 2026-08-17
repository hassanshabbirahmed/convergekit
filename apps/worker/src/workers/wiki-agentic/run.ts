import type { Job } from 'bullmq'
import { UnrecoverableError } from 'bullmq'
import type { WikiGenerationJobData } from '@convergekit/queues'
import { AgentTracer, BudgetGuard, createLimiter, dbTracePort } from '@convergekit/agents'
import { db, getBranchByRepositoryId, type NewWikiPage } from '@convergekit/db'
import { wikiPages } from '@convergekit/db/schema'
import { eq } from 'drizzle-orm'
import { getEmbeddingOptionsFromModelOptions, getModelOptionsForRepo, getStoredEmbeddingProfile } from '../../lib/ai.js'
import { logger } from '../../logger.js'
import { agenticConfig } from './config.js'
import { buildWikiGraph } from './graph.js'
import { isFatalProviderError } from '../../lib/fatal-error.js'
import { runPreflight } from './preflight.js'
import { selectPersist } from './publish-mode.js'

/** Real persistence seam: single-transaction replace of the repo's wiki pages. */
async function persistWikiPages(rows: NewWikiPage[], repositoryId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(wikiPages).where(eq(wikiPages.repositoryId, repositoryId))
    if (rows.length > 0) await tx.insert(wikiPages).values(rows)
  })
}

export async function runAgenticWiki(job: Job<WikiGenerationJobData>): Promise<void> {
  const { repositoryId, branchId, commitSha } = job.data
  const modelOptions = await getModelOptionsForRepo(repositoryId)
  const currentEmbeddingOptions = getEmbeddingOptionsFromModelOptions(modelOptions)
  const tracer = new AgentTracer(dbTracePort)
  await tracer.start({
    repositoryId,
    branchId,
    kind: 'wiki-generation',
    mode: 'agentic',
    jobId: String(job.id),
    attempt: job.attemptsMade + 1,
  })

  const smoke = agenticConfig.AGENTIC_WIKI_SMOKE
  if (smoke) logger.info({ repositoryId }, 'Agentic wiki running in SMOKE mode (tiny plan, no repair)')

  const startedAt = Date.now()
  const budget = new BudgetGuard(
    {
      maxLlmCalls: smoke ? 20 : agenticConfig.AGENTIC_WIKI_MAX_LLM_CALLS,
      maxTokens: smoke ? 200_000 : agenticConfig.AGENTIC_WIKI_MAX_TOKENS,
      maxWallClockMs: smoke ? 300_000 : agenticConfig.AGENTIC_WIKI_MAX_WALLCLOCK_MS,
    },
    () => Date.now(),
    startedAt,
  )
  const usage = { prompt: 0, completion: 0 }

  try {
    await job.updateProgress(5)
    // Fail-fast gate (spec addendum D2): embedding-profile compatibility + structured-output
    // canary. A bad configuration surfaces here in seconds as a traced step + terminal failure,
    // instead of minutes into the fan-out.
    const branch = await getBranchByRepositoryId(repositoryId)
    const preflight = await tracer.traceNode(
      'preflight',
      'orchestrate',
      () =>
        runPreflight({
          storedProfile: getStoredEmbeddingProfile(branch),
          currentEmbeddingOptions,
          modelOptions,
        }),
      (r) => ({
        summary: 'preflight ok',
        promptTokens: r.canaryUsage.promptTokens,
        completionTokens: r.canaryUsage.completionTokens,
      }),
    )
    budget.record(preflight.canaryUsage.promptTokens + preflight.canaryUsage.completionTokens)
    usage.prompt += preflight.canaryUsage.promptTokens
    usage.completion += preflight.canaryUsage.completionTokens

    const graph = buildWikiGraph({
      repositoryId,
      modelOptions,
      // searchDocs embeds queries with the profile the branch was indexed with (pinned above).
      embeddingOptions: preflight.embeddingOptions,
      tracer,
      budget,
      limiter: createLimiter(agenticConfig.AGENTIC_WIKI_FANOUT_CONCURRENCY),
      usage,
      repairCap: smoke ? 0 : agenticConfig.AGENTIC_WIKI_REPAIR_ROUNDS,
      floorPct: agenticConfig.AGENTIC_WIKI_FLOOR_PCT,
      minPageChars: agenticConfig.AGENTIC_WIKI_MIN_PAGE_CHARS,
      subAgentMaxSteps: agenticConfig.AGENTIC_WIKI_SUBAGENT_MAX_STEPS,
      planCaps: smoke ? { sections: 2, pagesPerSection: 2 } : undefined,
      persist: selectPersist({
        smoke,
        real: persistWikiPages,
        onDryRun: (rowCount) =>
          logger.info({ repositoryId, rows: rowCount }, 'SMOKE mode: publish dry-run — skipping wiki replace'),
      }),
    })

    await job.updateProgress(10)
    const final = await graph.invoke(
      { repositoryId, branchId, commitSha, mindMap: '', fileTree: [], plan: [], routes: {}, contributions: [], pages: [], qaIssues: [], repairRound: 0, repairSlugs: [], status: undefined },
      // thread_id required by the MemorySaver checkpointer; scope it to this attempt.
      // Use the same attempt number as the trace (attemptsMade + 1) so trace ↔ checkpoint correlate.
      { configurable: { thread_id: `${job.id}:${job.attemptsMade + 1}` } },
    )
    const pageCount = final.plan.filter((p) => p.parentSlug !== null).length
    const issueCount = final.qaIssues.filter((i) => i.severity === 'error' || i.severity === 'warning').length
    await tracer.finish({
      status: final.status ?? 'failed',
      repairRounds: final.repairRound,
      pageCount,
      issueCount,
      promptTokens: usage.prompt,
      completionTokens: usage.completion,
    })
    await job.updateProgress(100)
  } catch (err) {
    logger.error({ repositoryId, err }, 'Agentic wiki run failed')
    await tracer.finish({ status: 'failed', error: err instanceof Error ? err.message : String(err) })
    if (isFatalProviderError(err)) {
      throw new UnrecoverableError('Fatal provider error (credit/quota/auth) — not retrying')
    }
    throw err
  }
}

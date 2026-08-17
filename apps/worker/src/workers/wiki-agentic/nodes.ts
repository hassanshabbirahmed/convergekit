import { isDocumentLike, sanitizeGeneratedWikiContent, stripLeadingPreamble } from '../../lib/wiki-markdown.js'
import { logger } from '../../logger.js'
import { getDocumentByPath, getDocumentPaths, type NewWikiPage } from '@convergekit/db'
import type {
  AgentTracer,
  BudgetGuard,
  runStructured} from '@convergekit/agents';
import {
  createRepoTools,
  type Limiter,
  makeStructuredNode,
  repoToolbelt,
  runToolLoop,
} from '@convergekit/agents'
import type { EmbeddingModelOptions, ModelOptions } from '@convergekit/ai'
import { Send } from '@langchain/langgraph'
import { normalizePlannerShape, plannerSchema, routerSchema, type PlannerOutput, type RouterOutput } from './schemas.js'
import {
  MERGE_SYSTEM,
  PLANNER_SYSTEM,
  ROUTER_SYSTEM,
  SPECIALIST_SYSTEM,
  buildPlannerPrompt,
  buildRouterPrompt,
  buildWriterPrompt,
} from './prompts.js'
import { buildWikiPageRows, decideStatus, evaluatePublishFloor, runQa, selectRepairSlugs, selectWinningContributions } from './qa.js'
import { buildSeedContext } from './seed.js'
import { splitRelatedPagesSection } from './related-section.js'
import { isFatalProviderError } from '../../lib/fatal-error.js'
import type { PageDraft, PlannedPage, SpecialistKey, SpecialistPayload, WikiState } from './state.js'

const MINDMAP_PATH = '__mindmap__'

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export interface GraphDeps {
  repositoryId: string
  modelOptions?: ModelOptions
  /** Embedding provider/model for searchDocs query embedding — must match how the repo was indexed. */
  embeddingOptions?: EmbeddingModelOptions
  tracer: AgentTracer
  budget: BudgetGuard
  /** Caps concurrent specialist LLM calls (spec §203). */
  limiter: Limiter
  usage: { prompt: number; completion: number }
  subAgentMaxSteps: number
  repairCap: number
  floorPct: number
  minPageChars: number
  /** Smoke-mode plan caps: forces a tiny wiki for cheap end-to-end validation (D8). */
  planCaps?: { sections: number; pagesPerSection: number }
  /** Testability seam: pre-retrieves grounding context for a page (defaults to real search). */
  seedContext?: (page: PlannedPage) => Promise<string>
  /** Transactional replace of the repo's wikiPages. Injectable so graph tests avoid the DB. */
  persist: (rows: NewWikiPage[], repositoryId: string) => Promise<void>
  // test seams (default to the real runners)
  structured?: typeof runStructured
  toolLoop?: typeof runToolLoop
}

const specialistInput = (
  page: PlannedPage,
  specialist: SpecialistKey,
  mindMap: string,
  round: number,
  feedback: string[] = [],
): SpecialistPayload => ({ page, specialist, mindMap, round, feedback })

export function makeNodes(deps: GraphDeps) {
  const runTools = deps.toolLoop ?? runToolLoop

  // Pre-seeded grounding (quality parity with the linear pipeline): retrieve each page's most
  // relevant chunks up front and inject them into the writer prompt, so grounding is guaranteed
  // even when the model never calls a tool. Tools remain available for follow-up reads.
  const repoTools = createRepoTools(deps.repositoryId, deps.embeddingOptions, {
    onDegrade: (info) => logger.warn(info, 'seed search degraded to keyword-only'),
  })
  const seedContext =
    deps.seedContext ?? ((page: PlannedPage) => buildSeedContext((q, o) => repoTools.searchDocs(q, o), page))
  const track = (usage: { promptTokens: number; completionTokens: number }) => {
    deps.budget.record(usage.promptTokens + usage.completionTokens)
    deps.usage.prompt += usage.promptTokens
    deps.usage.completion += usage.completionTokens
  }

  async function ingest(): Promise<Partial<WikiState>> {
    const mm = await getDocumentByPath(deps.repositoryId, MINDMAP_PATH)
    if (!mm) throw new Error(`Mindmap not found for repo ${deps.repositoryId} — run mind-map job first`)
    const paths = await getDocumentPaths(deps.repositoryId)
    await deps.tracer.step({ node: 'ingest', kind: 'orchestrate', summary: `loaded mind map + ${paths.length} paths` })
    return { mindMap: mm.content, fileTree: paths.map((p) => p.path).filter((p) => p !== MINDMAP_PATH) }
  }

  // Planner + router REUSE the Phase 0 generic structured-node builder (one abstraction,
  // applied twice — the learning goal). A budget-guard wrapper skips the LLM call once a cap
  // is hit; `onResult` records usage + a trace step.
  const plannerSystem = deps.planCaps
    ? `${PLANNER_SYSTEM}\n- SMOKE MODE OVERRIDE: produce EXACTLY ${deps.planCaps.sections} sections with EXACTLY ${deps.planCaps.pagesPerSection} pages each — ignore the 6-to-12 guidance above.`
    : PLANNER_SYSTEM
  const plannerBuilt = makeStructuredNode<WikiState, PlannerOutput>({
    role: 'planner',
    system: plannerSystem,
    schema: plannerSchema,
    buildPrompt: (s) => buildPlannerPrompt(s.mindMap, s.fileTree),
    options: () => deps.modelOptions,
    // Recovery-ladder normalizer: absorbs the observed { metadata, toc } top-level drift.
    normalize: normalizePlannerShape,
    apply: (_s, object) => {
      const plan: PlannedPage[] = []
      let order = 0
      for (const sec of object.sections) {
        plan.push({ slug: sec.slug, title: sec.title, parentSlug: null, orderIndex: order++, summary: sec.summary, intent: '', requiredTopic: true, candidatePaths: [] })
        for (const p of sec.pages) {
          plan.push({ slug: p.slug, title: p.title, parentSlug: sec.slug, orderIndex: order++, summary: p.summary, intent: p.intent, requiredTopic: p.requiredTopic, candidatePaths: p.candidatePaths })
        }
      }
      return { plan }
    },
    onResult: async ({ usage, output }) => {
      track(usage)
      const pageCount = output.sections.reduce((n, s) => n + s.pages.length, 0)
      await deps.tracer.step({ node: 'planner', kind: 'orchestrate', summary: `planned ${pageCount} pages`, detail: { sections: output.sections.length }, promptTokens: usage.promptTokens, completionTokens: usage.completionTokens })
    },
    runner: deps.structured,
  })
  const planner = (state: WikiState): Promise<Partial<WikiState>> =>
    deps.budget.exceeded ? Promise.resolve({}) : plannerBuilt(state)

  const routerBuilt = makeStructuredNode<WikiState, RouterOutput>({
    role: 'router',
    system: ROUTER_SYSTEM,
    schema: routerSchema,
    buildPrompt: (s) => buildRouterPrompt(s.plan.filter((p) => p.parentSlug !== null), s.mindMap),
    options: () => deps.modelOptions,
    apply: (state, object) => {
      const routes: Record<string, SpecialistKey[]> = {}
      for (const r of object.routes) routes[r.slug] = r.specialists
      for (const p of state.plan) if (p.parentSlug !== null && !routes[p.slug]) routes[p.slug] = ['general-writer']
      return { routes }
    },
    onResult: async ({ usage, output }) => {
      track(usage)
      await deps.tracer.step({ node: 'router', kind: 'route', summary: `routed ${output.routes.length} pages`, detail: { routes: output.routes }, promptTokens: usage.promptTokens, completionTokens: usage.completionTokens })
    },
    runner: deps.structured,
  })
  const router = (state: WikiState): Promise<Partial<WikiState>> =>
    deps.budget.exceeded ? Promise.resolve({}) : routerBuilt(state)

  async function specialist(input: SpecialistPayload): Promise<Partial<WikiState>> {
    const { page, specialist, mindMap, round, feedback } = input
    const fail = (): Partial<WikiState> => ({ contributions: [{ slug: page.slug, specialist, content: '', round }] })
    if (deps.budget.exceeded) return fail()
    // Concurrency-capped (spec §203): at most N specialists hit the model at once. The
    // budget is re-checked INSIDE the slot, so siblings' usage is already recorded — this
    // is what makes the cap actually short-circuit fan-out.
    return deps.limiter(async () => {
      if (deps.budget.exceeded) return fail()
      // In-flight step (D7): the row appears as `writing <slug>` the moment the writer starts, so
      // a hang is visible in the trace UI instead of reading as silence; complete() fills it in.
      const stepId = await deps.tracer.begin({
        node: `specialist:${specialist}`,
        kind: 'subagent',
        summary: `writing ${page.slug}`,
        detail: { slug: page.slug, specialist, round },
      })
      // Hoisted so a post-call failure (e.g. empty content after a successful call) still reports
      // the tokens spent — those were counted via track() before the throw. If runTools itself
      // throws, usage stays {0,0} (nothing was returned to count), which is the correct report.
      let usage = { promptTokens: 0, completionTokens: 0 }
      try {
        // Guaranteed grounding; a failed seed degrades to empty (the writer still has its tools).
        const seeded = await seedContext(page).catch(() => '')
        const res = await runTools({
          role: 'writer',
          system: SPECIALIST_SYSTEM[specialist],
          prompt: buildWriterPrompt(page, mindMap, seeded, feedback),
          tools: repoToolbelt(deps.repositoryId, deps.embeddingOptions, {
            onDegrade: (info) => logger.warn(info, 'searchDocs degraded to keyword-only'),
          }),
          maxSteps: deps.subAgentMaxSteps,
          options: deps.modelOptions,
        })
        usage = res.usage
        track(usage)
        const content = sanitizeGeneratedWikiContent(res.text)
        // A writer that exhausts its tool-step budget mid-exploration returns narration, not a
        // page ("Let me get the full embeddings file..."). It is non-empty, so without this it
        // would publish as a ~60-char "page"; fail it instead so repair can retry the slug.
        if (!isDocumentLike(content)) {
          throw new Error(`Writer returned narration, not a document (${content.length} chars, no heading)`)
        }
        await deps.tracer.complete(stepId, {
          summary: `wrote ${page.slug}`,
          detail: { slug: page.slug, specialist, round, toolCalls: res.toolCalls },
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
        })
        return { contributions: [{ slug: page.slug, specialist, content, round }] }
      } catch (err) {
        // Fatal provider errors (credit/quota/auth) must abort the whole run — rethrow so
        // graph.invoke() propagates to run.ts (terminal + non-retryable). Non-fatal errors
        // degrade into an empty (flagged) contribution.
        if (isFatalProviderError(err)) throw err
        // Best-effort trace: a tracer/DB hiccup here must not escalate a soft page failure into an
        // aborted run — the page still degrades to an empty (flagged) contribution below.
        await deps.tracer
          .complete(stepId, {
            summary: `failed ${page.slug}`,
            detail: { slug: page.slug, specialist, round, error: String(err) },
            promptTokens: usage.promptTokens,
            completionTokens: usage.completionTokens,
          })
          .catch((traceErr) => {
            // Keep the run alive, but surface a persistently broken tracer/DB to operators.
            logger.warn({ err: traceErr, node: `specialist:${specialist}`, slug: page.slug }, 'tracer step failed (non-fatal)')
          })
        return fail()
      }
    })
  }

  async function merge(state: WikiState): Promise<Partial<WikiState>> {
    // Group by slug, keeping the newest round that produced content so a failed/empty repair
    // pass never shadows (deletes) good content from an earlier round.
    const bySlug = selectWinningContributions(state.contributions)
    const pages: PageDraft[] = []
    for (const [slug, contribs] of bySlug) {
      const nonEmpty = contribs.filter((c) => c.content.trim().length > 0)
      if (nonEmpty.length <= 1) {
        pages.push({ slug, merged: nonEmpty[0]?.content ?? '', sourceFiles: [], failed: nonEmpty.length === 0 })
        continue
      }
      const combined = nonEmpty.map((c) => `<!-- ${c.specialist} -->\n${c.content}`).join('\n\n')
      if (deps.budget.exceeded) {
        pages.push({ slug, merged: combined, sourceFiles: [] })
        continue
      }
      const { text, usage } = await runTools({
        role: 'merge',
        system: MERGE_SYSTEM,
        prompt: combined,
        tools: {},
        maxSteps: 1,
        options: deps.modelOptions,
      })
      track(usage)
      // The merge model can narrate too. If its output is not a document, keep the raw combined
      // contributions — duplicated prose beats replacing real pages with commentary.
      const mergedText = stripLeadingPreamble(text || '')
      pages.push({ slug, merged: isDocumentLike(mergedText) ? mergedText : combined, sourceFiles: [] })
    }
    await deps.tracer.step({ node: 'merge', kind: 'merge', summary: `merged ${pages.length} pages` })
    return { pages }
  }

  function assemble(state: WikiState): Partial<WikiState> {
    const titleToSlug = new Map(state.plan.map((p) => [p.title, p.slug]))
    // Longest-first + boundary-aware: only replace EXACT known titles, and never inside an
    // existing markdown link. The negative lookbehind `(?<!\[)` skips a title that is already
    // link text (e.g. "API" inside "[API Auth](...)"); the lookahead `(?!\]\()` skips
    // titles already turned into links. This avoids the substring-mangling of a naive replaceAll.
    const titlesLongestFirst = [...titleToSlug.keys()].sort((a, b) => b.length - a.length)
    const linked = state.pages.map((d) => {
      const idx = d.merged.lastIndexOf('## Related Pages')
      if (idx === -1) return d
      const head = d.merged.slice(0, idx)
      // Only the list itself is linkified. A merged page can carry a diagram contribution below
      // Related Pages; linking that trailing content turned every Mermaid line into
      // `[line](slug)` and broke the diagram ("Parse error on line 2") in published wikis.
      const [rawList, trailing] = splitRelatedPagesSection(d.merged.slice(idx))
      let list = rawList
      for (const title of titlesLongestFirst) {
        const re = new RegExp(`(?<!\\[)${escapeRegExp(title)}(?!\\]\\()`, 'g')
        list = list.replace(re, `[${title}](${titleToSlug.get(title)!})`)
      }
      return { ...d, merged: head + list + (trailing ? `\n${trailing}` : '') }
    })
    return { pages: linked }
  }

  async function qa(state: WikiState): Promise<Partial<WikiState>> {
    const issues = runQa({ plan: state.plan, drafts: state.pages, fileTree: state.fileTree, mindMapRaw: state.mindMap, minPageChars: deps.minPageChars })
    await deps.tracer.step({ node: 'qa', kind: 'qa', summary: `${issues.length} issues`, detail: { issues } })
    return { qaIssues: issues, repairSlugs: selectRepairSlugs(issues) }
  }

  async function publish(state: WikiState): Promise<Partial<WikiState>> {
    const floor = evaluatePublishFloor({ plan: state.plan, drafts: state.pages, floorPct: deps.floorPct })
    const status = decideStatus({ floorMet: floor.meets, issues: state.qaIssues, budgetExceededBeforeFloor: deps.budget.exceeded && !floor.meets })
    // Redaction-safe content metrics (numbers only) so even a REFUSED publish tells us what the
    // drafts looked like — refused runs persist nothing, and were previously unmeasurable.
    const nonEmpty = state.pages.filter((d) => d.merged.trim().length > 0)
    const contentStats = {
      pages: state.pages.length,
      nonEmpty: nonEmpty.length,
      avgChars: nonEmpty.length ? Math.round(nonEmpty.reduce((s, d) => s + d.merged.length, 0) / nonEmpty.length) : 0,
      mermaidBlocks: state.pages.reduce((s, d) => s + (d.merged.split('```mermaid').length - 1), 0),
      citations: state.pages.reduce((s, d) => s + (d.merged.split(']()').length - 1), 0),
    }
    if (status === 'failed') {
      await deps.tracer.step({ node: 'publish', kind: 'publish', summary: `not published: ${floor.reasons.join('; ')}`, detail: { contentStats } })
      return { status }
    }
    const rows = buildWikiPageRows(state.plan, state.pages, { repositoryId: state.repositoryId, branchId: state.branchId, commitSha: state.commitSha })
    await deps.persist(rows, state.repositoryId)
    await deps.tracer.step({ node: 'publish', kind: 'publish', summary: `published ${rows.length} pages (${status})`, detail: { contentStats } })
    return { status }
  }

  return { ingest, planner, router, specialist, merge, assemble, qa, publish }
}

/** Conditional-edge fan-out: one Send per (content page × specialist). Optionally filter to repair slugs. */
export function fanOut(state: WikiState, only?: string[]): Send[] {
  const pages = state.plan.filter((p) => p.parentSlug !== null && (!only || only.includes(p.slug)))
  const sends: Send[] = []
  for (const page of pages) {
    // On repair passes, hand each writer the QA feedback for its page (spec §117). On the
    // first pass qaIssues is empty → feedback is []. `state.repairRound` stamps the round.
    const feedback = state.qaIssues.filter((i) => i.pageSlug === page.slug).map((i) => `[${i.severity}] ${i.message}`)
    for (const specialist of state.routes[page.slug] ?? ['general-writer']) {
      sends.push(new Send('specialist', specialistInput(page, specialist, state.mindMap, state.repairRound, feedback)))
    }
  }
  return sends
}

import type { NewWikiPage } from '@convergekit/db'
import type { Contribution, PageDraft, PlannedPage, QaIssue, RunStatus } from './state.js'

const contentPages = (plan: PlannedPage[]) => plan.filter((p) => p.parentSlug !== null)
const draftBySlug = (drafts: PageDraft[]) => new Map(drafts.map((d) => [d.slug, d]))
const contentOf = (d: PageDraft | undefined) => (d?.merged ?? '').trim()

const INTERNAL_LINK_RE = /\[[^\]]+\]\(([^)]+)\)/g
const CODE_PATH_RE = /`([\w./-]+\.[a-zA-Z0-9]+)(?::\d+)?`/g
const HEADING_RE = /^#{1,6}\s/m
const MERMAID_BLOCK_RE = /```mermaid\s*\n([\s\S]*?)```/g
const MERMAID_LINK_RE = /\]\([^)]*\)/
/** Mermaid diagram kinds we generate; the first non-empty line must declare one of them. */
const MERMAID_KIND_RE =
  /^(graph|flowchart|sequenceDiagram|classDiagram|erDiagram|stateDiagram(?:-v2)?|journey|gantt|pie|mindmap|timeline|gitGraph|quadrantChart|C4Context)\b/
/** Openers of tool-loop narration a model emits instead of the document ("Let me read the file"). */
const NARRATION_RE =
  /^(now\s+(i|let|that)|let\s+me|let's|i'?ll\s|i\s+(will|need|have|can|should)|perfect[!.]|great[!.]|okay[,!.]|ok[,!.]|first,?\s+let|based\s+on\s+(my|the)\s+(search|analysis)|here'?s\s+what)/i

/** Internal markdown links whose target slug is not a known page/section slug. */
export function brokenLinkIssues(plan: PlannedPage[], drafts: PageDraft[]): QaIssue[] {
  const slugs = new Set(plan.map((p) => p.slug))
  const issues: QaIssue[] = []
  for (const d of drafts) {
    const content = contentOf(d)
    for (const m of content.matchAll(INTERNAL_LINK_RE)) {
      const target = m[1].trim()
      if (/^[a-z]+:\/\//i.test(target) || target.startsWith('#') || target.startsWith('/')) continue
      const slug = target.split('#')[0]
      if (slug && !slugs.has(slug)) {
        issues.push({ pageSlug: d.slug, type: 'broken-link', severity: 'error', message: `broken link → ${slug}` })
      }
    }
  }
  return issues
}

/** Backticked code paths that don't resolve against the indexed file tree. */
export function deadRefIssues(drafts: PageDraft[], fileTree: string[]): QaIssue[] {
  const files = new Set(fileTree)
  const issues: QaIssue[] = []
  for (const d of drafts) {
    for (const m of contentOf(d).matchAll(CODE_PATH_RE)) {
      const path = m[1]
      if (!files.has(path)) {
        issues.push({ pageSlug: d.slug, type: 'dead-ref', severity: 'error', message: `dead code reference → ${path}` })
      }
    }
  }
  return issues
}

/** Empty content pages (error) and too-short ones (warning). */
export function thinPageIssues(drafts: PageDraft[], minChars: number): QaIssue[] {
  const issues: QaIssue[] = []
  for (const d of drafts) {
    const len = contentOf(d).length
    if (len === 0) issues.push({ pageSlug: d.slug, type: 'empty-page', severity: 'error', message: 'empty content page' })
    else if (len < minChars)
      issues.push({ pageSlug: d.slug, type: 'thin-page', severity: 'warning', message: `thin page (${len} chars)` })
  }
  return issues
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')

interface MindNode {
  name?: string
  children?: MindNode[]
}

function parseMindMap(raw: string): MindNode | null {
  try {
    return JSON.parse(raw) as MindNode
  } catch {
    return null
  }
}

/** Mind-map topics with no covering page. Root's immediate children = required (error); deeper = minor (warning). */
export function coverageIssues(mindMapRaw: string, plan: PlannedPage[]): QaIssue[] {
  const root = parseMindMap(mindMapRaw)
  if (!root?.children) return []
  const covered = new Set(plan.map((p) => norm(p.title)))
  const issues: QaIssue[] = []
  const visit = (node: MindNode, required: boolean) => {
    const name = node.name ?? ''
    if (name && !covered.has(norm(name))) {
      issues.push({
        pageSlug: '(coverage)',
        type: 'coverage-gap',
        severity: required ? 'error' : 'warning',
        message: `uncovered ${required ? 'required' : 'minor'} topic → ${name}`,
      })
    }
    for (const child of node.children ?? []) visit(child, false)
  }
  for (const child of root.children) visit(child, true)
  return issues
}

/** Content pages not referenced by any internal link in any other page. */
export function orphanIssues(plan: PlannedPage[], drafts: PageDraft[]): QaIssue[] {
  const linked = new Set<string>()
  for (const d of drafts) {
    for (const m of contentOf(d).matchAll(INTERNAL_LINK_RE)) linked.add(m[1].split('#')[0])
  }
  return contentPages(plan)
    .filter((p) => !linked.has(p.slug))
    .map((p) => ({ pageSlug: p.slug, type: 'orphan', severity: 'warning' as const, message: 'page not linked from any other page' }))
}

/** Sections with no non-empty content child. */
export function emptySectionIssues(plan: PlannedPage[], drafts: PageDraft[]): QaIssue[] {
  const byParent = new Map<string, PlannedPage[]>()
  for (const p of contentPages(plan)) {
    const list = byParent.get(p.parentSlug!) ?? []
    list.push(p)
    byParent.set(p.parentSlug!, list)
  }
  const map = draftBySlug(drafts)
  return plan
    .filter((p) => p.parentSlug === null)
    .filter((s) => !(byParent.get(s.slug) ?? []).some((c) => contentOf(map.get(c.slug)).length > 0))
    .map((s) => ({ pageSlug: s.slug, type: 'empty-section', severity: 'error' as const, message: 'section has no content pages' }))
}

/**
 * Pages that are model narration rather than a document. A writer that exhausts its tool budget
 * mid-exploration returns its own commentary ("Let me get the full embeddings file..."), and the
 * merge step can do the same. Such a page is non-empty, so no other check catches it.
 */
export function narrationIssues(drafts: PageDraft[]): QaIssue[] {
  const issues: QaIssue[] = []
  for (const d of drafts) {
    const content = contentOf(d)
    if (!content) continue
    if (!HEADING_RE.test(content)) {
      issues.push({
        pageSlug: d.slug,
        type: 'narration',
        severity: 'error',
        message: `page is not a document — no Markdown heading (${content.length} chars)`,
      })
      continue
    }
    const firstLine = content.split('\n').find((l) => l.trim().length > 0)?.trim() ?? ''
    if (!firstLine.startsWith('#') && NARRATION_RE.test(firstLine)) {
      issues.push({
        pageSlug: d.slug,
        type: 'narration',
        severity: 'error',
        message: `page opens with model narration: "${firstLine.slice(0, 60)}"`,
      })
    }
  }
  return issues
}

/**
 * Mermaid blocks that will fail to render. Catches the corruption where Related-Pages linking
 * rewrote diagram lines into `[line](slug)`, plus empty blocks and missing diagram-kind headers.
 */
export function brokenDiagramIssues(drafts: PageDraft[]): QaIssue[] {
  const issues: QaIssue[] = []
  for (const d of drafts) {
    const content = contentOf(d)
    for (const match of content.matchAll(MERMAID_BLOCK_RE)) {
      const body = match[1]
      const lines = body.split('\n').filter((l) => l.trim().length > 0)
      const flag = (message: string) =>
        issues.push({ pageSlug: d.slug, type: 'broken-diagram', severity: 'error' as const, message })

      if (lines.length === 0) {
        flag('empty mermaid block')
        continue
      }
      if (MERMAID_LINK_RE.test(body)) {
        flag('mermaid source contains markdown links — the diagram will not parse')
        continue
      }
      if (!MERMAID_KIND_RE.test(lines[0].trim())) {
        flag(`mermaid block does not declare a diagram kind: "${lines[0].trim().slice(0, 40)}"`)
      }
    }
  }
  return issues
}

export interface RunQaArgs {
  plan: PlannedPage[]
  drafts: PageDraft[]
  fileTree: string[]
  mindMapRaw: string
  minPageChars: number
}

export function runQa(a: RunQaArgs): QaIssue[] {
  return [
    ...brokenLinkIssues(a.plan, a.drafts),
    ...deadRefIssues(a.drafts, a.fileTree),
    ...thinPageIssues(a.drafts, a.minPageChars),
    ...narrationIssues(a.drafts),
    ...brokenDiagramIssues(a.drafts),
    ...coverageIssues(a.mindMapRaw, a.plan),
    ...orphanIssues(a.plan, a.drafts),
    ...emptySectionIssues(a.plan, a.drafts),
  ]
}

export interface FloorArgs {
  plan: PlannedPage[]
  drafts: PageDraft[]
  floorPct: number
}

/** All floor conditions must hold to replace the wiki. Sections (nav-only) are exempt. */
export function evaluatePublishFloor(a: FloorArgs): { meets: boolean; reasons: string[] } {
  const reasons: string[] = []
  const pages = contentPages(a.plan)
  const map = draftBySlug(a.drafts)
  const nonEmpty = pages.filter((p) => contentOf(map.get(p.slug)).length > 0)

  if (pages.length === 0 || nonEmpty.length === 0) reasons.push('no non-empty content pages')
  if (pages.length > 0 && nonEmpty.length / pages.length < a.floorPct)
    reasons.push(`below ${Math.round(a.floorPct * 100)}% non-empty (${nonEmpty.length}/${pages.length})`)
  if (emptySectionIssues(a.plan, a.drafts).length > 0) reasons.push('one or more empty sections')
  const sectionSlugs = new Set(a.plan.filter((p) => p.parentSlug === null).map((p) => p.slug))
  if (pages.some((p) => !sectionSlugs.has(p.parentSlug!))) reasons.push('a page has an unresolved parent section')

  return { meets: reasons.length === 0, reasons }
}

export interface StatusArgs {
  floorMet: boolean
  issues: QaIssue[]
  budgetExceededBeforeFloor: boolean
}

export function decideStatus(a: StatusArgs): RunStatus {
  if (!a.floorMet || a.budgetExceededBeforeFloor) return 'failed'
  return a.issues.some((i) => i.severity === 'error') ? 'partial' : 'succeeded'
}

/**
 * Control-flow gate after QA. Repair only when ALL hold:
 *  - there are deterministically-fixable pages (empty/thin — see selectRepairSlugs),
 *  - we are under the repair cap, and
 *  - the budget is not exhausted.
 * Everything else (links/refs/coverage/orphans/info) never triggers repair — it only
 * affects the final status. This guarantees `fanOut(state, repairSlugs)` is
 * non-empty whenever this returns 'repair', so the loop can't spin on empty work.
 */
export function decideAfterQa(
  issues: QaIssue[],
  repairRound: number,
  cap: number,
  budgetExceeded: boolean,
): 'repair' | 'publish' {
  if (budgetExceeded || repairRound >= cap) return 'publish'
  return selectRepairSlugs(issues).length > 0 ? 'repair' : 'publish'
}

/**
 * Distinct page slugs to re-dispatch. Only DETERMINISTICALLY-FIXABLE issues trigger repair —
 * an empty/thin page is plausibly fixed by a rewrite. Link/ref/coverage/orphan findings are
 * report-only: writers cannot reliably fix them, and smoke testing showed repair rounds driven
 * by them cost ~40% of a run for zero or negative quality movement (spec addendum D4).
 */
// narration + broken-diagram join empty/thin as deterministically-fixable: in every case a rewrite
// of that one page plausibly resolves it, which is the bar for spending a repair round (D4).
const REPAIRABLE_TYPES = new Set(['empty-page', 'thin-page', 'narration', 'broken-diagram'])

export function selectRepairSlugs(issues: QaIssue[]): string[] {
  return [...new Set(issues.filter((i) => REPAIRABLE_TYPES.has(i.type)).map((i) => i.pageSlug))]
}

/**
 * Per slug, choose the contributions from the NEWEST round that produced non-empty content,
 * falling back to the newest round when no round produced any. This is what `merge` groups on.
 *
 * Why not simply "newest round": a repair pass can emit empty contributions (e.g. a specialist
 * short-circuits with an empty result when the budget is exhausted mid-repair). Grouping on the
 * newest round alone lets those empties SHADOW good content from an earlier round, silently
 * deleting pages. Preferring the newest content-bearing round makes repair strictly additive.
 */
export function selectWinningContributions(contributions: Contribution[]): Map<string, Contribution[]> {
  const bySlug = new Map<string, Contribution[]>()
  for (const c of contributions) {
    const arr = bySlug.get(c.slug) ?? []
    arr.push(c)
    bySlug.set(c.slug, arr)
  }
  const winners = new Map<string, Contribution[]>()
  for (const [slug, contribs] of bySlug) {
    const contentRounds = contribs.filter((c) => c.content.trim().length > 0).map((c) => c.round)
    const chosenRound =
      contentRounds.length > 0
        ? Math.max(...contentRounds)
        : Math.max(...contribs.map((c) => c.round))
    winners.set(
      slug,
      contribs.filter((c) => c.round === chosenRound),
    )
  }
  return winners
}

/**
 * Build the `wikiPages` rows to publish. Pure so it's unit-tested without a DB:
 * section rows (parentSlug === null) are nav-only with empty content; content pages
 * carry their merged text and are marked 'failed' when empty.
 */
export function buildWikiPageRows(
  plan: PlannedPage[],
  pages: PageDraft[],
  ctx: { repositoryId: string; branchId: string; commitSha?: string },
): NewWikiPage[] {
  const bySlug = draftBySlug(pages)
  return plan.map((p) => {
    const content = p.parentSlug === null ? '' : (bySlug.get(p.slug)?.merged ?? '')
    return {
      repositoryId: ctx.repositoryId,
      branchId: ctx.branchId,
      slug: p.slug,
      title: p.title,
      parentSlug: p.parentSlug,
      orderIndex: p.orderIndex,
      summary: p.summary,
      content,
      status: p.parentSlug !== null && content.length === 0 ? 'failed' : 'done',
      generatedAt: new Date(),
      commitSha: ctx.commitSha ?? null,
    }
  })
}

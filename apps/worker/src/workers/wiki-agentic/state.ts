import { Annotation } from '@langchain/langgraph'

export type SpecialistKey =
  | 'architecture-writer'
  | 'api-writer'
  | 'data-model-writer'
  | 'setup-writer'
  | 'diagram-writer'
  | 'general-writer'

export interface PlannedPage {
  slug: string
  title: string
  parentSlug: string | null // null → nav-only section row
  orderIndex: number
  summary: string
  intent: string
  requiredTopic: boolean
  candidatePaths: string[]
}

/**
 * One specialist's output for a page, tagged with the repair round that produced it.
 * `round` lets `merge` keep only the newest attempt per slug, so repaired pages
 * replace (not accumulate) their stale content.
 */
export interface Contribution {
  slug: string
  specialist: SpecialistKey
  content: string
  round: number
}

/** A merged, ready-to-publish page (output of merge/assemble). */
export interface PageDraft {
  slug: string
  merged: string
  sourceFiles: string[]
  failed?: boolean
}

export type QaSeverity = 'error' | 'warning' | 'info'

export interface QaIssue {
  pageSlug: string
  type: string
  severity: QaSeverity
  message: string
}

export type RunStatus = 'succeeded' | 'partial' | 'failed'

const replace = <T>(_a: T, b: T): T => b

export const WikiAgentState = Annotation.Root({
  repositoryId: Annotation<string>,
  branchId: Annotation<string>,
  commitSha: Annotation<string | undefined>,
  mindMap: Annotation<string>({ reducer: replace, default: () => '' }),
  fileTree: Annotation<string[]>({ reducer: replace, default: () => [] }),
  plan: Annotation<PlannedPage[]>({ reducer: replace, default: () => [] }),
  routes: Annotation<Record<string, SpecialistKey[]>>({
    reducer: (a, b) => ({ ...a, ...b }),
    default: () => ({}),
  }),
  // APPEND channel: parallel specialists each append one round-tagged contribution.
  contributions: Annotation<Contribution[]>({
    reducer: (a, b) => a.concat(b),
    default: () => [],
  }),
  // REPLACE channel: merge/assemble write the finished page set (no accumulation).
  pages: Annotation<PageDraft[]>({ reducer: replace, default: () => [] }),
  qaIssues: Annotation<QaIssue[]>({ reducer: replace, default: () => [] }),
  repairRound: Annotation<number>({ reducer: replace, default: () => 0 }),
  repairSlugs: Annotation<string[]>({ reducer: replace, default: () => [] }),
  status: Annotation<RunStatus | undefined>({ reducer: replace, default: () => undefined }),
})

export type WikiState = typeof WikiAgentState.State

/** Payload delivered to each `specialist` node via Send (not the full graph state). */
export interface SpecialistPayload {
  page: PlannedPage
  specialist: SpecialistKey
  mindMap: string
  /** Current repair round — stamped onto the produced contribution. */
  round: number
  /** QA feedback for this page on repair passes; empty on the first pass. */
  feedback: string[]
}

/** Annotation describing the specialist node's private input (matches SpecialistPayload). */
export const SpecialistInput = Annotation.Root({
  page: Annotation<PlannedPage>,
  specialist: Annotation<SpecialistKey>,
  mindMap: Annotation<string>,
  round: Annotation<number>,
  feedback: Annotation<string[]>,
})

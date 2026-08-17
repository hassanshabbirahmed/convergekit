// Shared domain types — expanded as the schema is defined in packages/db

export type Provider = 'github' | 'gitlab' | 'bitbucket'

export type JobStatus = 'pending' | 'processing' | 'done' | 'failed'

export type QueueName =
  | 'repository-analysis'
  | 'incremental-update'
  | 'translation'
  | 'mind-map'

export interface RepositoryJob {
  repositoryId: string
  branchId: string
  cloneUrl: string
  provider: Provider
}

export interface TranslationJob {
  documentId: string
  targetLanguage: string
}

export interface MindMapJob {
  repositoryId: string
  branchId: string
}

// ─── Agent ops (agentic wiki observability) ───────────────────────────────────

export interface AgentRunSummary {
  id: string
  repositoryId: string
  /** Human-readable repo name (joined); null if the repository was deleted. */
  repositoryName: string | null
  kind: string
  mode: string
  status: 'running' | 'succeeded' | 'partial' | 'failed'
  repairRounds: number
  pageCount: number
  issueCount: number
  promptTokens: number
  completionTokens: number
  startedAt: string
  finishedAt: string | null
  /** Planned content pages (from the router step); null until the router has run. */
  pagesTotal: number | null
  /** Distinct pages written so far (live, from trace steps). */
  pagesDone: number
  /** Token total summed from trace steps — live while running (run counters land at finish). */
  liveTokens: number
  /** Failed writer steps so far (live, from trace steps). */
  failedSteps: number
}

export interface AgentStepSummary {
  id: string
  seq: number
  node: string
  kind: string
  summary: string
  /** Redaction-compliant blob: routing decisions, tool metadata, QA issues (no raw content). */
  detail: unknown
  promptTokens: number
  completionTokens: number
  latencyMs: number
  createdAt: string
}

export interface WikiDefaultModeResponse {
  mode: 'linear' | 'agentic'
}

export * from './schemas.js'
export * from './analytics.js'

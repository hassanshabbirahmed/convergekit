import type { RepoSearchHit } from '@convergekit/agents'

export type SeedSearch = (query: string, opts?: { limit?: number }) => Promise<RepoSearchHit[]>

export interface SeedPage {
  title: string
  summary: string
  intent: string
}

const SEED_LIMIT_PER_QUERY = 6
const SEED_MAX_CHUNKS = 10

/**
 * Pre-retrieve grounding context for a page (quality parity with the linear pipeline's RAG step):
 * two searches (title, summary+intent), deduped by chunk identity, capped, and formatted the same
 * way the linear pipeline injects chunks. Pure orchestration over an injected search function so
 * it unit-tests without any DB.
 */
export async function buildSeedContext(searchDocs: SeedSearch, page: SeedPage): Promise<string> {
  const intentQuery = `${page.summary} ${page.intent}`.trim() || page.title
  const [byTitle, byIntent] = await Promise.all([
    searchDocs(page.title, { limit: SEED_LIMIT_PER_QUERY }),
    searchDocs(intentQuery, { limit: SEED_LIMIT_PER_QUERY }),
  ])
  const seen = new Map<string, RepoSearchHit>()
  for (const hit of [...byTitle, ...byIntent]) seen.set(`${hit.path}:${hit.startLine}`, hit)
  return [...seen.values()]
    .slice(0, SEED_MAX_CHUNKS)
    .map((c) => `### ${c.path}:${c.startLine}-${c.endLine} (${c.chunkType})\n\`\`\`\n${c.content}\n\`\`\``)
    .join('\n\n')
}

import { getDocumentByPath, getDocumentPaths, searchChunks, searchChunksKeyword } from '@convergekit/db'
import type { EmbeddingModelOptions } from '@convergekit/ai'
import { tool } from 'ai'
import { z } from 'zod'

export interface RepoSearchHit {
  path: string
  startLine: number
  endLine: number
  chunkType: string
  content: string
}

export interface RepoTools {
  searchDocs(query: string, opts?: { limit?: number }): Promise<RepoSearchHit[]>
  readFile(path: string): Promise<{ path: string; content: string } | null>
  getStructure(prefix?: string): Promise<Array<{ path: string; programmingLanguage: string | null }>>
}

const DEFAULT_SEARCH_LIMIT = 8

const MAX_TOOL_CONTENT = 4000
const MAX_STRUCTURE_PATHS = 400

function truncate(s: string): string {
  return s.length > MAX_TOOL_CONTENT ? s.slice(0, MAX_TOOL_CONTENT) : s
}

/**
 * Plain async functions any node can call directly (repository-scoped). Content is bounded HERE
 * so callers that bypass the AI-SDK tool layer can't write unbounded content into graph state.
 */
export interface RepoToolsOptions {
  /** Notified when a tool degrades (e.g. semantic search falls back to keyword-only). */
  onDegrade?: (info: { tool: string; query: string; error: string }) => void
}

export function createRepoTools(
  repositoryId: string,
  embeddingOptions?: EmbeddingModelOptions,
  opts: RepoToolsOptions = {},
): RepoTools {
  return {
    async searchDocs(query, o) {
      // Embed the query with the SAME provider/model that indexed the chunks (from the repo's
      // AI settings). Without this, embedQuery falls back to a default model whose dimensions
      // won't match the stored vectors — the pgvector distance op then errors and search fails.
      const limit = o?.limit ?? DEFAULT_SEARCH_LIMIT
      try {
        const results = await searchChunks(repositoryId, query, { limit, embeddingOptions })
        return results.map((r) => ({
          path: r.path,
          startLine: r.startLine,
          endLine: r.endLine,
          chunkType: r.chunkType,
          content: truncate(r.content),
        }))
      } catch (err) {
        // Semantic lane failed (embedding provider down / transient). Degrade to the keyword lane
        // instead of failing the writer's tool loop — reduced grounding beats empty pages.
        opts.onDegrade?.({ tool: 'searchDocs', query, error: String(err) })
        const rows = await searchChunksKeyword(repositoryId, query, limit)
        return rows.map((r) => ({
          path: r.documentPath,
          startLine: r.startLine,
          endLine: r.endLine,
          chunkType: r.chunkType,
          content: truncate(r.content),
        }))
      }
    },
    async readFile(path) {
      const doc = await getDocumentByPath(repositoryId, path)
      return doc ? { path: doc.path, content: truncate(doc.content) } : null
    },
    async getStructure(prefix) {
      return (await getDocumentPaths(repositoryId, prefix)).slice(0, MAX_STRUCTURE_PATHS)
    },
  }
}

/** AI-SDK `tool()` versions for use inside sub-agent tool-loops (content already bounded by createRepoTools). */
export function repoToolbelt(
  repositoryId: string,
  embeddingOptions?: EmbeddingModelOptions,
  opts: RepoToolsOptions = {},
) {
  const t = createRepoTools(repositoryId, embeddingOptions, opts)
  return {
    searchDocs: tool({
      description:
        'Hybrid semantic + keyword search over the repository. Returns matching chunks with file path and line range.',
      inputSchema: z.object({
        query: z.string().min(1),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      execute: async ({ query, limit }) => t.searchDocs(query, { limit }),
    }),
    readFile: tool({
      description: 'Read a file by path. Returns bounded content or an error if not found.',
      inputSchema: z.object({ path: z.string().min(1) }),
      execute: async ({ path }) => {
        const doc = await t.readFile(path)
        return doc ?? { error: `File not found: ${path}` }
      },
    }),
    getStructure: tool({
      description: 'List repository file paths, optionally filtered by a path prefix.',
      inputSchema: z.object({ prefix: z.string().optional() }),
      execute: async ({ prefix }) => t.getStructure(prefix),
    }),
  }
}

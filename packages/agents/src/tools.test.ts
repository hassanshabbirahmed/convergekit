import { beforeEach, describe, expect, it, vi } from 'vitest'

// vi.mock is hoisted above top-level consts, so define the mock fns via vi.hoisted.
const { searchChunks, searchChunksKeyword, getDocumentByPath, getDocumentPaths } = vi.hoisted(() => ({
  searchChunks: vi.fn(),
  searchChunksKeyword: vi.fn(),
  getDocumentByPath: vi.fn(),
  getDocumentPaths: vi.fn(),
}))

vi.mock('@convergekit/db', () => ({ searchChunks, searchChunksKeyword, getDocumentByPath, getDocumentPaths }))

import { createRepoTools } from './tools.js'

beforeEach(() => {
  searchChunks.mockReset()
  searchChunksKeyword.mockReset()
  getDocumentByPath.mockReset()
  getDocumentPaths.mockReset()
})

describe('createRepoTools', () => {
  it('maps searchChunks results to the toolbelt shape and passes repositoryId + limit', async () => {
    searchChunks.mockResolvedValue([
      { path: 'a.ts', startLine: 1, endLine: 9, chunkType: 'function', content: 'x', score: 0.5 },
    ])
    const tools = createRepoTools('repo-1')
    const out = await tools.searchDocs('auth', { limit: 3 })
    expect(searchChunks).toHaveBeenCalledWith('repo-1', 'auth', { limit: 3, embeddingOptions: undefined })
    expect(out).toEqual([{ path: 'a.ts', startLine: 1, endLine: 9, chunkType: 'function', content: 'x' }])
  })

  it('threads the repo embedding options into searchChunks (match the indexed model)', async () => {
    searchChunks.mockResolvedValue([])
    const embeddingOptions = {
      provider: 'openrouter' as const,
      apiKey: 'k',
      openrouterEmbeddingModel: 'openai/text-embedding-3-large',
    }
    const tools = createRepoTools('repo-1', embeddingOptions)
    await tools.searchDocs('auth')
    expect(searchChunks).toHaveBeenCalledWith('repo-1', 'auth', { limit: 8, embeddingOptions })
  })

  it('falls back to keyword search when semantic search fails, and reports the degradation', async () => {
    searchChunks.mockRejectedValue(new Error('expected 1536 dimensions, not 3072'))
    searchChunksKeyword.mockResolvedValue([
      { documentPath: 'a.ts', startLine: 1, endLine: 5, chunkType: 'function', content: 'x' },
    ])
    const onDegrade = vi.fn()
    const tools = createRepoTools('repo-1', undefined, { onDegrade })
    const out = await tools.searchDocs('auth')
    expect(searchChunksKeyword).toHaveBeenCalledWith('repo-1', 'auth', 8)
    expect(out).toEqual([{ path: 'a.ts', startLine: 1, endLine: 5, chunkType: 'function', content: 'x' }])
    expect(onDegrade).toHaveBeenCalledWith(expect.objectContaining({ tool: 'searchDocs', query: 'auth' }))
  })

  it('returns null from readFile when the document is missing', async () => {
    getDocumentByPath.mockResolvedValue(null)
    const tools = createRepoTools('repo-1')
    expect(await tools.readFile('missing.ts')).toBeNull()
    expect(getDocumentByPath).toHaveBeenCalledWith('repo-1', 'missing.ts')
  })

  it('delegates getStructure to getDocumentPaths', async () => {
    getDocumentPaths.mockResolvedValue([{ path: 'a.ts', programmingLanguage: 'ts' }])
    const tools = createRepoTools('repo-1')
    expect(await tools.getStructure('src/')).toEqual([{ path: 'a.ts', programmingLanguage: 'ts' }])
    expect(getDocumentPaths).toHaveBeenCalledWith('repo-1', 'src/')
  })
})

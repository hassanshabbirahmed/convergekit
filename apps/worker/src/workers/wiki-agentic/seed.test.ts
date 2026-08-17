import { describe, expect, it, vi } from 'vitest'
import { buildSeedContext } from './seed.js'

const hit = (path: string, startLine: number, content = 'code') => ({
  path,
  startLine,
  endLine: startLine + 8,
  chunkType: 'function',
  content,
})

const page = { title: 'Authentication', summary: 'How auth works', intent: 'sessions' }

describe('buildSeedContext', () => {
  it('fans out title + summary/intent searches, dedupes by chunk identity, and formats like the linear context block', async () => {
    const searchDocs = vi.fn(async (query: string) =>
      query === 'Authentication'
        ? [hit('a.ts', 1), hit('b.ts', 10)]
        : [hit('a.ts', 1, 'dupe wins nothing'), hit('c.ts', 5)],
    )
    const out = await buildSeedContext(searchDocs, page)
    expect(searchDocs).toHaveBeenCalledWith('Authentication', { limit: 6 })
    expect(searchDocs).toHaveBeenCalledWith('How auth works sessions', { limit: 6 })
    // a.ts:1 appears once despite being returned by both searches
    expect(out.match(/### a\.ts:1-9/g)).toHaveLength(1)
    expect(out).toContain('### b.ts:10-18 (function)')
    expect(out).toContain('### c.ts:5-13 (function)')
    expect(out).toContain('```\ncode\n```')
  })

  it('caps the seed at 10 chunks', async () => {
    const many = Array.from({ length: 9 }, (_, i) => hit(`t${i}.ts`, i))
    const others = Array.from({ length: 9 }, (_, i) => hit(`s${i}.ts`, i))
    const searchDocs = vi.fn(async (q: string) => (q === 'Authentication' ? many : others))
    const out = await buildSeedContext(searchDocs, page)
    expect(out.match(/### /g)).toHaveLength(10)
  })

  it('falls back to the title when summary+intent are empty, and returns "" with no hits', async () => {
    const searchDocs = vi.fn(async () => [])
    const out = await buildSeedContext(searchDocs, { title: 'X', summary: '', intent: '' })
    expect(searchDocs).toHaveBeenNthCalledWith(2, 'X', { limit: 6 })
    expect(out).toBe('')
  })
})

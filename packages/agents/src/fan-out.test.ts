import { describe, expect, it } from 'vitest'
import { buildFanOutGraph } from './fan-out.js'

describe('buildFanOutGraph (LangGraph Send fan-out)', () => {
  it('fans out over N items and fans results back in', async () => {
    const graph = buildFanOutGraph()
    const result = await graph.invoke({ items: [2, 3, 4], results: [] })
    // each worker returns item*item; order is not guaranteed, so compare as sets
    expect([...result.results].sort((a, b) => a - b)).toEqual([4, 9, 16])
  })

  it('handles an empty fan-out without error', async () => {
    const graph = buildFanOutGraph()
    const result = await graph.invoke({ items: [], results: [] })
    expect(result.results).toEqual([])
  })
})

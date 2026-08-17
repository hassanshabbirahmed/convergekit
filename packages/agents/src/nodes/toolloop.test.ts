import { describe, expect, it, vi } from 'vitest'
import { makeToolLoopNode } from './toolloop.js'

interface S {
  slug: string
  content?: string
}

describe('makeToolLoopNode', () => {
  it('passes maxSteps + tools, applies returned text, and surfaces usage + toolCalls via onResult', async () => {
    const runner = vi
      .fn()
      .mockResolvedValue({ text: '# Page', usage: { promptTokens: 2, completionTokens: 3 }, toolCalls: [{ toolName: 'searchDocs', argKeys: ['query'] }], stepCount: 1 })
    const onResult = vi.fn()
    const node = makeToolLoopNode<S>({
      role: 'writer',
      system: 'write docs',
      maxSteps: 5,
      tools: () => ({}),
      buildPrompt: (s) => `Write ${s.slug}`,
      apply: (_s, text) => ({ content: text }),
      onResult,
      runner,
    })
    const patch = await node({ slug: 'auth' })
    expect(runner).toHaveBeenCalledWith(expect.objectContaining({ role: 'writer', maxSteps: 5, prompt: 'Write auth' }))
    expect(patch).toEqual({ content: '# Page' })
    expect(onResult).toHaveBeenCalledWith({
      usage: { promptTokens: 2, completionTokens: 3 },
      text: '# Page',
      toolCalls: [{ toolName: 'searchDocs', argKeys: ['query'] }],
    })
  })
})

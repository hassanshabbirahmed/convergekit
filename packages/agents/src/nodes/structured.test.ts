import { describe, expect, it, vi } from 'vitest'
import { makeStructuredNode } from './structured.js'

interface S {
  question: string
  answer?: string
}

describe('makeStructuredNode', () => {
  it('calls the runner, applies the output, and surfaces usage via onResult', async () => {
    const runner = vi.fn().mockResolvedValue({ object: { answer: '42' }, usage: { promptTokens: 1, completionTokens: 2 } })
    const onResult = vi.fn()
    const node = makeStructuredNode<S, { answer: string }>({
      role: 'planner',
      system: 'sys',
      schema: {} as never,
      buildPrompt: (s) => `Q: ${s.question}`,
      apply: (_s, out) => ({ answer: out.answer }),
      onResult,
      runner,
    })
    const patch = await node({ question: 'meaning?' })
    expect(runner).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'planner', system: 'sys', prompt: 'Q: meaning?' }),
    )
    expect(patch).toEqual({ answer: '42' })
    expect(onResult).toHaveBeenCalledWith({ usage: { promptTokens: 1, completionTokens: 2 }, output: { answer: '42' } })
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

const { generateObject, generateText, stepCountIs } = vi.hoisted(() => ({
  generateObject: vi.fn(),
  generateText: vi.fn(),
  stepCountIs: vi.fn(() => 'stop-condition'),
}))
vi.mock('ai', () => ({ generateObject, generateText, stepCountIs, tool: (x: unknown) => x }))
vi.mock('@convergekit/ai', () => ({ getModel: vi.fn(() => ({ id: 'stub-model' })) }))

import { readUsage, runStructured, runToolLoop, tierFor } from './model.js'

beforeEach(() => {
  generateObject.mockReset()
  generateText.mockReset()
})

describe('tierFor', () => {
  it('routes writers and merge to the capable chat tier', () => {
    expect(tierFor('writer')).toBe('chat')
    expect(tierFor('merge')).toBe('chat')
  })
  it('routes planner/router/critic to the cheap mindmap tier', () => {
    expect(tierFor('planner')).toBe('mindmap')
    expect(tierFor('router')).toBe('mindmap')
    expect(tierFor('critic')).toBe('mindmap')
  })
})

describe('readUsage', () => {
  it('reads AI SDK v5 input/output token fields', () => {
    expect(readUsage({ inputTokens: 3, outputTokens: 5 })).toEqual({ promptTokens: 3, completionTokens: 5 })
  })
  it('falls back to older prompt/completion token fields', () => {
    expect(readUsage({ promptTokens: 2, completionTokens: 4 })).toEqual({ promptTokens: 2, completionTokens: 4 })
  })
  it('defaults to zero when usage is missing', () => {
    expect(readUsage(undefined)).toEqual({ promptTokens: 0, completionTokens: 0 })
  })
})

describe('runStructured', () => {
  const noObjectError = (usage?: { inputTokens: number; outputTokens: number }) =>
    Object.assign(new Error('No object generated: response did not match schema.'), {
      name: 'AI_NoObjectGeneratedError',
      usage,
    })

  it('calls generateObject and normalizes usage', async () => {
    generateObject.mockResolvedValue({ object: { plan: 'x' }, usage: { inputTokens: 3, outputTokens: 5 } })
    const res = await runStructured({ role: 'planner', system: 'sys', prompt: 'p', schema: {} as never })
    expect(generateObject).toHaveBeenCalledWith(expect.objectContaining({ system: 'sys', prompt: 'p' }))
    expect(res).toEqual({ object: { plan: 'x' }, usage: { promptTokens: 3, completionTokens: 5 } })
  })

  it('bounds every call with a timeout signal and an output cap', async () => {
    generateObject.mockResolvedValue({ object: { plan: 'x' }, usage: {} })
    await runStructured({ role: 'planner', system: 's', prompt: 'p', schema: {} as never })
    expect(generateObject).toHaveBeenCalledWith(
      expect.objectContaining({ maxOutputTokens: 16_384, abortSignal: expect.any(AbortSignal) }),
    )
  })

  it('honors caller-supplied timeoutMs and maxOutputTokens overrides', async () => {
    generateObject.mockResolvedValue({ object: { plan: 'x' }, usage: {} })
    await runStructured({
      role: 'planner',
      system: 's',
      prompt: 'p',
      schema: {} as never,
      timeoutMs: 5_000,
      maxOutputTokens: 512,
    })
    expect(generateObject).toHaveBeenCalledWith(expect.objectContaining({ maxOutputTokens: 512 }))
  })

  it('retries once on a transient NoObjectGeneratedError, accumulating the wasted tokens', async () => {
    generateObject
      .mockRejectedValueOnce(noObjectError({ inputTokens: 1, outputTokens: 0 }))
      .mockResolvedValueOnce({ object: { plan: 'y' }, usage: { inputTokens: 3, outputTokens: 5 } })
    const res = await runStructured({ role: 'planner', system: 'sys', prompt: 'p', schema: {} as never })
    expect(generateObject).toHaveBeenCalledTimes(2)
    expect(res).toEqual({ object: { plan: 'y' }, usage: { promptTokens: 4, completionTokens: 5 } })
  })

  it('salvages a recoverable failure from err.text without a second call (rung 1)', async () => {
    const schema = z.object({ plan: z.string() })
    generateObject.mockRejectedValueOnce(
      Object.assign(new Error('No object generated'), {
        name: 'AI_NoObjectGeneratedError',
        text: '```json\n{"plan":"x"}\n```',
        usage: { inputTokens: 2, outputTokens: 3 },
      }),
    )
    const res = await runStructured({ role: 'planner', system: 's', prompt: 'p', schema })
    expect(generateObject).toHaveBeenCalledTimes(1)
    expect(res).toEqual({ object: { plan: 'x' }, usage: { promptTokens: 2, completionTokens: 3 } })
  })

  it('re-prompts with the validation failure when salvage fails (rung 2)', async () => {
    const schema = z.object({ plan: z.string() })
    generateObject
      .mockRejectedValueOnce(noObjectError({ inputTokens: 1, outputTokens: 0 }))
      .mockResolvedValueOnce({ object: { plan: 'y' }, usage: { inputTokens: 3, outputTokens: 5 } })
    await runStructured({ role: 'planner', system: 's', prompt: 'base', schema })
    const secondPrompt = (generateObject.mock.calls[1][0] as { prompt: string }).prompt
    expect(secondPrompt).toContain('base')
    expect(secondPrompt).toContain('rejected')
  })

  it('throws with the observed top-level keys after exhausting the ladder', async () => {
    const schema = z.object({ sections: z.array(z.unknown()) })
    generateObject.mockRejectedValue(
      Object.assign(new Error('No object generated'), {
        name: 'AI_NoObjectGeneratedError',
        text: '{"metadata":{},"toc":"not-an-array"}',
      }),
    )
    await expect(runStructured({ role: 'planner', system: 's', prompt: 'p', schema })).rejects.toThrow(
      'top-level keys [metadata, toc]',
    )
  })

  it('retries safely when the transient error carries no usage (readUsage tolerates undefined)', async () => {
    generateObject
      .mockRejectedValueOnce(noObjectError()) // no `usage` property on the error
      .mockResolvedValueOnce({ object: { plan: 'z' }, usage: { inputTokens: 2, outputTokens: 4 } })
    const res = await runStructured({ role: 'planner', system: 'sys', prompt: 'p', schema: {} as never })
    expect(res).toEqual({ object: { plan: 'z' }, usage: { promptTokens: 2, completionTokens: 4 } })
  })

  it('does NOT retry non-structured errors (auth/quota/network)', async () => {
    generateObject.mockRejectedValue(Object.assign(new Error('boom'), { name: 'AI_APICallError' }))
    await expect(runStructured({ role: 'planner', system: 'sys', prompt: 'p', schema: {} as never })).rejects.toThrow('boom')
    expect(generateObject).toHaveBeenCalledTimes(1)
  })

  it('gives up and throws after exhausting the default 2 attempts', async () => {
    generateObject.mockRejectedValue(noObjectError())
    await expect(runStructured({ role: 'planner', system: 'sys', prompt: 'p', schema: {} as never })).rejects.toThrow(
      'No object generated',
    )
    expect(generateObject).toHaveBeenCalledTimes(2)
  })
})

describe('runToolLoop', () => {
  it('falls back to reasoningText when text is empty, and aggregates redaction-safe tool metadata across steps', async () => {
    generateText.mockResolvedValue({
      text: '',
      reasoningText: 'from reasoning',
      // result.toolCalls is the FINAL step's calls only — the loop ends on a text step, so it's empty.
      toolCalls: [],
      steps: [
        { toolCalls: [{ toolName: 'searchDocs', input: { query: 'auth', limit: 5 } }] },
        { toolCalls: [{ toolName: 'readFile', input: { path: 'a.ts' } }] },
        { toolCalls: [] },
      ],
      usage: { inputTokens: 1, outputTokens: 2 },
    })
    const res = await runToolLoop({ role: 'writer', system: 'sys', prompt: 'p', tools: {}, maxSteps: 5 })
    expect(res.text).toBe('from reasoning')
    expect(res.usage).toEqual({ promptTokens: 1, completionTokens: 2 })
    expect(res.toolCalls).toEqual([
      { toolName: 'searchDocs', argKeys: ['query', 'limit'] },
      { toolName: 'readFile', argKeys: ['path'] },
    ])
    expect(res.stepCount).toBe(3)
  })

  it('bounds the tool loop with a timeout signal and an output cap', async () => {
    generateText.mockResolvedValue({ text: 'x', toolCalls: [], steps: [], usage: {} })
    await runToolLoop({ role: 'writer', system: 's', prompt: 'p', tools: {}, maxSteps: 3 })
    expect(generateText).toHaveBeenCalledWith(
      expect.objectContaining({ maxOutputTokens: 8_192, abortSignal: expect.any(AbortSignal) }),
    )
  })

  it('prefers text over reasoningText and tolerates no tool calls', async () => {
    generateText.mockResolvedValue({ text: '# Page', reasoningText: undefined, toolCalls: [], steps: [{}], usage: {} })
    const res = await runToolLoop({ role: 'writer', system: 'sys', prompt: 'p', tools: {}, maxSteps: 3 })
    expect(res.text).toBe('# Page')
    expect(res.toolCalls).toEqual([])
    expect(res.usage).toEqual({ promptTokens: 0, completionTokens: 0 })
  })
})

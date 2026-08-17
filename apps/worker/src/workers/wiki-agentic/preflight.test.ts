import { describe, expect, it, vi } from 'vitest'
import { PreflightError, runPreflight } from './preflight.js'

const storedOpenrouter = {
  provider: 'openrouter' as const,
  model: 'openai/text-embedding-3-large',
  dimensions: 3072,
  endpoint: 'https://openrouter.ai/api/v1',
}
const currentOpenrouter = { provider: 'openrouter' as const, apiKey: 'k' }

describe('runPreflight', () => {
  it('passes with pinned embedding options and records canary usage', async () => {
    const structured = vi
      .fn()
      .mockResolvedValue({ object: { ok: true }, usage: { promptTokens: 20, completionTokens: 5 } })
    const res = await runPreflight({
      storedProfile: storedOpenrouter,
      currentEmbeddingOptions: currentOpenrouter,
      structured: structured as never,
    })
    expect(res.embeddingOptions).toMatchObject({ openrouterEmbeddingModel: 'openai/text-embedding-3-large' })
    expect(res.canaryUsage).toEqual({ promptTokens: 20, completionTokens: 5 })
  })

  it('throws a terminal PreflightError on embedding provider drift, naming the fix', async () => {
    const structured = vi.fn()
    await expect(
      runPreflight({
        storedProfile: { provider: 'lmstudio', model: 'nomic-embed-code', dimensions: 3584, endpoint: null },
        currentEmbeddingOptions: currentOpenrouter,
        structured: structured as never,
      }),
    ).rejects.toThrow(/indexed with nomic-embed-code.*switch back to lmstudio or reindex/i)
    expect(structured).not.toHaveBeenCalled()
  })

  it('wraps a canary schema failure in PreflightError (model cannot do structured output)', async () => {
    const structured = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('No object generated'), { name: 'AI_NoObjectGeneratedError' }))
    await expect(
      runPreflight({ storedProfile: null, currentEmbeddingOptions: currentOpenrouter, structured: structured as never }),
    ).rejects.toBeInstanceOf(PreflightError)
  })

  it('propagates non-schema canary errors untouched (quota/auth/timeout keep their classification)', async () => {
    const quota = Object.assign(new Error('Key limit exceeded'), { statusCode: 403 })
    const structured = vi.fn().mockRejectedValue(quota)
    await expect(
      runPreflight({ storedProfile: null, currentEmbeddingOptions: currentOpenrouter, structured: structured as never }),
    ).rejects.toBe(quota)
  })
})

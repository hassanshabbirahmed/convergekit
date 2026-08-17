import { describe, expect, it } from 'vitest'
import { buildEmbeddingOptionsFromStoredProfile } from './embedding-profile.js'

const current = {
  provider: 'openrouter' as const,
  apiKey: 'k',
  openrouterEmbeddingModel: 'openai/text-embedding-3-small',
}

describe('buildEmbeddingOptionsFromStoredProfile', () => {
  it('pins the stored model + endpoint when the provider matches', () => {
    const out = buildEmbeddingOptionsFromStoredProfile(
      {
        provider: 'openrouter',
        model: 'openai/text-embedding-3-large',
        dimensions: 3072,
        endpoint: 'https://openrouter.ai/api/v1',
      },
      current,
    )
    expect(out).toMatchObject({
      provider: 'openrouter',
      apiKey: 'k',
      openrouterEmbeddingModel: 'openai/text-embedding-3-large',
      openrouterEndpoint: 'https://openrouter.ai/api/v1',
    })
  })

  it('returns current settings unchanged when no profile is stored (never indexed)', () => {
    expect(buildEmbeddingOptionsFromStoredProfile(null, current)).toBe(current)
  })

  it('returns null on provider drift — the caller must fail fast with a reindex message', () => {
    expect(
      buildEmbeddingOptionsFromStoredProfile(
        { provider: 'lmstudio', model: 'nomic-embed-code', dimensions: 3584, endpoint: null },
        current,
      ),
    ).toBeNull()
    expect(
      buildEmbeddingOptionsFromStoredProfile(
        { provider: 'openrouter', model: 'x', dimensions: 1, endpoint: null },
        undefined,
      ),
    ).toBeNull()
  })
})

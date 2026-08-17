import type { EmbeddingModelOptions, EmbeddingProfile } from '@convergekit/ai'

/**
 * Build the embedding options searchDocs must use: the branch's STORED profile (how the chunks
 * were actually indexed), never the user's current settings — those drift independently when
 * models are switched. Returns:
 *  - options pinned to the stored model when the stored provider matches the current one,
 *  - the current options unchanged when the branch has no captured profile yet,
 *  - null when the providers differ (we cannot authenticate against the stored provider) —
 *    callers fail fast with a "switch back or reindex" message (PreflightError).
 */
export function buildEmbeddingOptionsFromStoredProfile(
  profile: EmbeddingProfile | null,
  current: EmbeddingModelOptions | undefined,
): EmbeddingModelOptions | undefined | null {
  if (!profile) return current
  if (!current || current.provider !== profile.provider) return null
  switch (profile.provider) {
    case 'openrouter':
      return {
        ...current,
        openrouterEmbeddingModel: profile.model,
        openrouterEndpoint: profile.endpoint ?? current.openrouterEndpoint,
      }
    case 'openai':
      return {
        ...current,
        openaiEmbeddingModel: profile.model,
        openaiEndpoint: profile.endpoint ?? current.openaiEndpoint,
      }
    case 'lmstudio':
      return { ...current, lmStudioEmbeddingModel: profile.model }
    default:
      return { ...current }
  }
}

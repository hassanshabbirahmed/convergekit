// Type-only: the @convergekit/agents barrel transitively loads @convergekit/db (which requires DATABASE_URL at
// import time). The real runStructured is loaded lazily only when no test seam is injected.
import type { runStructured, Usage } from '@convergekit/agents'
import type { EmbeddingModelOptions, EmbeddingProfile, ModelOptions } from '@convergekit/ai'
import { z } from 'zod'
import { buildEmbeddingOptionsFromStoredProfile } from '../../lib/embedding-profile.js'

/** Terminal configuration error — retrying the job cannot fix it (see lib/fatal-error.ts). */
export class PreflightError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PreflightError'
  }
}

const canarySchema = z.object({ ok: z.boolean() })

export interface PreflightArgs {
  storedProfile: EmbeddingProfile | null
  currentEmbeddingOptions: EmbeddingModelOptions | undefined
  modelOptions?: ModelOptions
  /** Testability seam — defaults to the real runStructured. */
  structured?: typeof runStructured
  timeoutMs?: number
}

export interface PreflightResult {
  /** Options pinned to the branch's stored embedding profile (what searchDocs must use). */
  embeddingOptions: EmbeddingModelOptions | undefined
  canaryUsage: Usage
}

/**
 * Fail-fast gate before any expensive work (spec addendum D2):
 *  1. Embedding profile — search must embed queries with the model the branch was indexed with;
 *     provider drift is a configuration error → PreflightError (terminal, actionable).
 *  2. Structured-output canary — one tiny generateObject through the hardened adapter proves the
 *     provider is up, funded, responsive, and schema-capable in seconds, not at minute 12.
 */
export async function runPreflight(args: PreflightArgs): Promise<PreflightResult> {
  const embeddingOptions = buildEmbeddingOptionsFromStoredProfile(args.storedProfile, args.currentEmbeddingOptions)
  if (embeddingOptions === null) {
    const p = args.storedProfile!
    throw new PreflightError(
      `This branch was indexed with ${p.model} (${p.dimensions} dims) via ${p.provider}, but the current embedding provider is ${args.currentEmbeddingOptions?.provider ?? 'unset'}. Switch back to ${p.provider} or reindex the repository.`,
    )
  }
  const structured = args.structured ?? (await import('@convergekit/agents')).runStructured
  try {
    const { usage } = await structured({
      role: 'router',
      system: 'You are a health check. Return JSON only.',
      prompt: 'Return exactly {"ok": true}',
      schema: canarySchema,
      options: args.modelOptions,
      timeoutMs: args.timeoutMs ?? 30_000,
    })
    return { embeddingOptions, canaryUsage: usage }
  } catch (err) {
    if (err instanceof Error && err.name === 'AI_NoObjectGeneratedError') {
      throw new PreflightError(
        `Configured model failed the structured-output canary (${err.message}). It cannot reliably produce schema-conforming JSON — switch the mindmap/chat model.`,
      )
    }
    throw err
  }
}

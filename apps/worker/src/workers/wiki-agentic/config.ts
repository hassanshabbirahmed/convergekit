import { z } from 'zod'

/**
 * Agentic-wiki tuning knobs, read from the worker's own environment.
 *
 * These are worker-runtime concerns (repair rounds, token/wall-clock budgets,
 * fan-out concurrency), so they live with the worker rather than in the
 * app-wide `@convergekit/config`. Keeping them here means the agentic path never
 * triggers validation of app identity vars the worker does not use — most
 * importantly the required GitHub OAuth credentials, which are an API/auth
 * concern and are absent from worker-only deployments.
 *
 * `z.object` strips unknown keys, so parsing the full `process.env` only picks
 * up the knobs below and applies defaults for anything unset.
 */
export const agenticConfigSchema = z.object({
  AGENTIC_WIKI_REPAIR_ROUNDS: z.coerce.number().int().min(0).default(2),
  AGENTIC_WIKI_FLOOR_PCT: z.coerce.number().min(0).max(1).default(0.7),
  AGENTIC_WIKI_MIN_PAGE_CHARS: z.coerce.number().int().positive().default(200),
  AGENTIC_WIKI_MAX_LLM_CALLS: z.coerce.number().int().positive().default(160),
  // A 56-page run with the rich contract spent 4.21M against a 4M cap (guard tripped at the end).
  AGENTIC_WIKI_MAX_TOKENS: z.coerce.number().int().positive().default(6_000_000),
  // Calibrated for the rich writer contract (~60 seeded pages + a repair round): the previous
  // 15-minute cap expired mid-fan-out and forced empty pages on a 62-page plan.
  AGENTIC_WIKI_MAX_WALLCLOCK_MS: z.coerce.number().int().positive().default(2_400_000),
  // Each step may batch several tool calls; at 5, writers burned 10-20 calls exploring and hit the
  // wall before writing, so their "page" was leftover narration. 10 leaves room to gather AND write.
  AGENTIC_WIKI_SUBAGENT_MAX_STEPS: z.coerce.number().int().positive().default(10),
  AGENTIC_WIKI_FANOUT_CONCURRENCY: z.coerce.number().int().positive().default(6),
  /** Smoke mode: tiny plan + no repair + tight budgets for cheap end-to-end validation (D8). */
  AGENTIC_WIKI_SMOKE: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),
})

export type AgenticConfig = z.infer<typeof agenticConfigSchema>

/** Parse and freeze the agentic knobs once at module load. */
export const agenticConfig: AgenticConfig = agenticConfigSchema.parse(process.env)

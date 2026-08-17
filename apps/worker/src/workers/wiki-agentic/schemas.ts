import { z } from 'zod'

export const specialistKeySchema = z.enum([
  'architecture-writer',
  'api-writer',
  'data-model-writer',
  'setup-writer',
  'diagram-writer',
  'general-writer',
])

// Only slug + title are essential (they anchor the page tree and can't be defaulted). Every other
// field is `.default(...)` so an occasional non-conforming LLM response (e.g. the model omits
// `summary` or puts `requiredTopic` on the wrong node) still parses instead of aborting the whole
// run with NoObjectGeneratedError. generateObject fills the defaults during validation.
// NOTE: keep this a plain object (no z.preprocess/transform) — generateObject converts the schema
// to JSON Schema for the model, and Zod transforms are not representable there. The exact top-level
// key ("sections", not "toc") is pinned by PLANNER_SYSTEM instead.
const plannedPageSchema = z.object({
  slug: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().default(''),
  intent: z.string().default(''),
  requiredTopic: z.boolean().default(false),
  candidatePaths: z.array(z.string()).default([]),
})

const plannedSectionSchema = z.object({
  slug: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().default(''),
  requiredTopic: z.boolean().default(true),
  pages: z.array(plannedPageSchema).default([]),
})

export const plannerSchema = z.object({ sections: z.array(plannedSectionSchema) })
export type PlannerOutput = z.infer<typeof plannerSchema>

/**
 * Top-level shape normalizer for planner output. A loosely-constrained model sometimes returns
 * { metadata, toc: [...] } instead of { sections: [...] } — the prompt asks for a "table of
 * contents". Applied by runStructured's recovery ladder before re-validation; a plain function
 * (not z.preprocess) because Zod transforms are not representable in the JSON Schema that
 * generateObject sends to the model.
 */
export function normalizePlannerShape(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>
    if (!Array.isArray(o.sections) && Array.isArray(o.toc)) return { sections: o.toc }
  }
  return raw
}

export const routerSchema = z.object({
  routes: z.array(
    z.object({
      slug: z.string().min(1),
      specialists: z.array(specialistKeySchema).min(1),
      rationale: z.string().default(''),
    }),
  ),
})
export type RouterOutput = z.infer<typeof routerSchema>

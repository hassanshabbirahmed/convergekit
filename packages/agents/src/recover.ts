import type { z } from 'zod'

export interface RecoverArgs<T> {
  text: string | undefined
  schema: z.ZodType<T>
  /** Domain shape normalizer applied to the parsed JSON before validation (e.g. toc → sections). */
  normalize?: (raw: unknown) => unknown
}

/**
 * Deterministically salvage a structured-output failure: strip fences, extract the outermost
 * JSON object, parse, apply the caller's shape normalizer, validate with the schema.
 * Returns null when the text is unrecoverable — never throws.
 */
export function recoverStructured<T>({ text, schema, normalize }: RecoverArgs<T>): T | null {
  if (!text) return null
  const unfenced = text.match(/```(?:json)?\s*\n?([\s\S]*?)```/)?.[1] ?? text
  const start = unfenced.indexOf('{')
  const end = unfenced.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  let raw: unknown
  try {
    raw = JSON.parse(unfenced.slice(start, end + 1))
  } catch {
    return null
  }
  const candidate = normalize ? normalize(raw) : raw
  const parsed = schema.safeParse(candidate)
  return parsed.success ? parsed.data : null
}

/** Legible failure detail for run errors: what shape did the model actually produce? */
export function describeInvalidPayload(text: string | undefined): string {
  if (!text) return 'empty response'
  const start = text.indexOf('{')
  if (start === -1) return 'no JSON object found'
  const end = text.lastIndexOf('}')
  if (end <= start) return 'malformed JSON'
  try {
    const raw: unknown = JSON.parse(text.slice(start, end + 1))
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return `top-level keys [${Object.keys(raw as Record<string, unknown>).join(', ')}]`
    }
    return `JSON ${Array.isArray(raw) ? 'array' : typeof raw}`
  } catch {
    return 'malformed JSON'
  }
}

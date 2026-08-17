import type { ModelOptions } from '@convergekit/ai'
import { getModel } from '@convergekit/ai'
import { generateObject, generateText, stepCountIs, type ToolSet } from 'ai'
import type { z } from 'zod'
import { describeInvalidPayload, recoverStructured } from './recover.js'

export type AgentRole = 'planner' | 'router' | 'critic' | 'writer' | 'merge'

/** Defaults for the unreliable-RPC contract: no call may hang or emit unbounded output. */
export const STRUCTURED_TIMEOUT_MS = 120_000
export const TOOL_LOOP_TIMEOUT_MS = 300_000
export const STRUCTURED_MAX_OUTPUT_TOKENS = 16_384
export const TOOL_LOOP_MAX_OUTPUT_TOKENS = 8_192

/** Cost tiering: expensive writing on the chat tier, cheap reasoning on the mindmap tier. */
export function tierFor(role: AgentRole): 'chat' | 'mindmap' {
  return role === 'writer' || role === 'merge' ? 'chat' : 'mindmap'
}

export interface Usage {
  promptTokens: number
  completionTokens: number
}

/** Redaction-safe tool-call metadata for the trace (names + arg keys, never results/content). */
export interface ToolCallMeta {
  toolName: string
  argKeys: string[]
}

/** AI SDK v5 renamed usage fields; read both shapes defensively. */
/** Usage shape across AI SDK versions: v5 uses input/output tokens, older uses prompt/completion. */
interface RawUsage {
  inputTokens?: number
  outputTokens?: number
  promptTokens?: number
  completionTokens?: number
}

export function readUsage(usage: RawUsage | undefined): Usage {
  return {
    promptTokens: usage?.inputTokens ?? usage?.promptTokens ?? 0,
    completionTokens: usage?.outputTokens ?? usage?.completionTokens ?? 0,
  }
}

export interface StructuredArgs<T> {
  role: AgentRole
  system: string
  prompt: string
  schema: z.ZodType<T>
  options?: ModelOptions
  /** Attempts for transient structured-output failures (malformed/empty model JSON). Default 2. */
  maxAttempts?: number
  /** Per-call timeout; a hung provider aborts instead of stalling the run. */
  timeoutMs?: number
  maxOutputTokens?: number
  /** Domain shape normalizer forwarded to the recovery ladder (e.g. toc → sections). */
  normalize?: (raw: unknown) => unknown
}

/** AI SDK throws this (stable name) when the model's JSON doesn't parse/validate against the schema. */
function isNoObjectGeneratedError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AI_NoObjectGeneratedError'
}

export async function runStructured<T>(
  args: StructuredArgs<T>,
): Promise<{ object: T; usage: Usage }> {
  const model = getModel(tierFor(args.role), args.options)
  const attempts = Math.max(1, args.maxAttempts ?? 2)
  // Accumulate tokens across attempts so a retried planner/router call still bills the budget for
  // the wasted first attempt.
  let promptTokens = 0
  let completionTokens = 0
  let feedback = ''
  for (let attempt = 1; ; attempt++) {
    try {
      const { object, usage } = await generateObject({
        model,
        schema: args.schema,
        system: args.system,
        prompt: feedback ? `${args.prompt}\n\n${feedback}` : args.prompt,
        maxOutputTokens: args.maxOutputTokens ?? STRUCTURED_MAX_OUTPUT_TOKENS,
        // Fresh signal per attempt: each retry gets its own timeout window.
        abortSignal: AbortSignal.timeout(args.timeoutMs ?? STRUCTURED_TIMEOUT_MS),
      })
      const u = readUsage(usage)
      return { object, usage: { promptTokens: promptTokens + u.promptTokens, completionTokens: completionTokens + u.completionTokens } }
    } catch (err) {
      // Only transient structured-output failures enter the ladder (malformed/empty model JSON);
      // auth/quota/network/abort errors rethrow immediately with their classification intact.
      if (!isNoObjectGeneratedError(err)) throw err
      const failed = err as Error & { usage?: RawUsage; text?: string }
      const u = readUsage(failed.usage)
      promptTokens += u.promptTokens
      completionTokens += u.completionTokens
      // Rung 1: deterministic salvage of the raw text — free, no extra call.
      const recovered = recoverStructured({ text: failed.text, schema: args.schema, normalize: args.normalize })
      if (recovered !== null) return { object: recovered, usage: { promptTokens, completionTokens } }
      // Rung 2: one re-prompt carrying the validation failure back to the model. Exhausted →
      // throw with the observed shape so the run error is legible without log archaeology.
      if (attempt >= attempts) {
        failed.message = `${failed.message} (${describeInvalidPayload(failed.text)})`
        throw failed
      }
      feedback = `Your previous response was rejected: it did not match the required JSON schema (${describeInvalidPayload(failed.text)}). Respond with ONLY a JSON object using exactly the required keys — no other keys, no wrapper object, no prose.`
    }
  }
}

export interface ToolLoopArgs {
  role: AgentRole
  system: string
  prompt: string
  tools: ToolSet
  maxSteps: number
  options?: ModelOptions
  /** Per-call timeout; a hung provider aborts instead of stalling the run. */
  timeoutMs?: number
  maxOutputTokens?: number
}

export async function runToolLoop(
  args: ToolLoopArgs,
): Promise<{ text: string; usage: Usage; toolCalls: ToolCallMeta[]; stepCount: number }> {
  const res = await generateText({
    model: getModel(tierFor(args.role), args.options),
    system: args.system,
    prompt: args.prompt,
    tools: args.tools,
    stopWhen: stepCountIs(args.maxSteps),
    maxOutputTokens: args.maxOutputTokens ?? TOOL_LOOP_MAX_OUTPUT_TOKENS,
    abortSignal: AbortSignal.timeout(args.timeoutMs ?? TOOL_LOOP_TIMEOUT_MS),
  })
  // `reasoningText` and `steps` are typed fields on the AI SDK v5 generateText result.
  // `?? []` is defensive against a malformed/partial provider response at runtime.
  const text = res.text || res.reasoningText || ''
  // Redaction-safe: capture tool name + argument KEYS only — never args values or results.
  // Aggregate across ALL steps: res.toolCalls holds only the FINAL step's calls, and tool loops
  // end on a text step, so it is almost always empty.
  const toolCalls: ToolCallMeta[] = (res.steps ?? [])
    .flatMap((step) => step.toolCalls ?? [])
    .map((tc) => ({
      toolName: tc.toolName,
      argKeys: Object.keys((tc.input ?? {}) as Record<string, unknown>),
    }))
  return {
    text,
    usage: readUsage(res.usage),
    toolCalls,
    stepCount: (res.steps ?? []).length,
  }
}

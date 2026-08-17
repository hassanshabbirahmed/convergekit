import type { ModelOptions } from '@convergekit/ai'
import type { z } from 'zod'
import type { AgentRole, Usage } from '../model.js'
import { runStructured } from '../model.js'

export interface StructuredNodeConfig<S, T> {
  role: AgentRole
  system: string
  schema: z.ZodType<T>
  buildPrompt: (state: S) => string
  apply: (state: S, output: T) => Partial<S>
  options?: (state: S) => ModelOptions | undefined
  /** Called (awaited) with usage + parsed output after each run — wire to budget/tracer in Phase 1. */
  onResult?: (meta: { usage: Usage; output: T }) => void | Promise<void>
  /** Shape normalizer forwarded to runStructured's recovery ladder (e.g. toc → sections). */
  normalize?: (raw: unknown) => unknown
  /** Testability seam: defaults to the real runStructured. */
  runner?: typeof runStructured
}

/** Build a LangGraph node that calls an LLM for structured output and applies it to state. */
export function makeStructuredNode<S, T>(cfg: StructuredNodeConfig<S, T>) {
  const run = cfg.runner ?? runStructured
  return async (state: S): Promise<Partial<S>> => {
    const { object, usage } = await run<T>({
      role: cfg.role,
      system: cfg.system,
      prompt: cfg.buildPrompt(state),
      schema: cfg.schema,
      options: cfg.options?.(state),
      normalize: cfg.normalize,
    })
    await cfg.onResult?.({ usage, output: object })
    return cfg.apply(state, object)
  }
}

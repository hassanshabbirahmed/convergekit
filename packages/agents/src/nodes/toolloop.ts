import type { ModelOptions } from '@convergekit/ai'
import type { ToolSet } from 'ai'
import type { AgentRole, ToolCallMeta, Usage } from '../model.js'
import { runToolLoop } from '../model.js'

export interface ToolLoopNodeConfig<S> {
  role: AgentRole
  system: string
  maxSteps: number
  tools: (state: S) => ToolSet
  buildPrompt: (state: S) => string
  apply: (state: S, text: string) => Partial<S>
  options?: (state: S) => ModelOptions | undefined
  /** Called (awaited) with usage + tool metadata + text after each run — wire to budget/tracer in Phase 1. */
  onResult?: (meta: { usage: Usage; text: string; toolCalls: ToolCallMeta[] }) => void | Promise<void>
  /** Testability seam: defaults to the real runToolLoop. */
  runner?: typeof runToolLoop
}

/** Build a LangGraph node that runs a bounded tool-loop sub-agent and applies its text. */
export function makeToolLoopNode<S>(cfg: ToolLoopNodeConfig<S>) {
  const run = cfg.runner ?? runToolLoop
  return async (state: S): Promise<Partial<S>> => {
    const { text, usage, toolCalls } = await run({
      role: cfg.role,
      system: cfg.system,
      prompt: cfg.buildPrompt(state),
      tools: cfg.tools(state),
      maxSteps: cfg.maxSteps,
      options: cfg.options?.(state),
    })
    await cfg.onResult?.({ usage, text, toolCalls })
    return cfg.apply(state, text)
  }
}

export interface BudgetCaps {
  maxLlmCalls: number
  maxTokens: number
  maxWallClockMs: number
}

/**
 * Tracks LLM spend for one agent run and reports when a cap is hit.
 * The clock is injected so callers pass `() => Date.now()` in production
 * and a deterministic function in tests.
 */
export class BudgetGuard {
  private calls = 0
  private tokens = 0

  constructor(
    private readonly caps: BudgetCaps,
    private readonly now: () => number,
    private readonly startedAt: number,
  ) {}

  record(tokens: number): void {
    this.calls += 1
    this.tokens += tokens
  }

  get exceeded(): boolean {
    return (
      this.calls >= this.caps.maxLlmCalls ||
      this.tokens >= this.caps.maxTokens ||
      this.now() - this.startedAt >= this.caps.maxWallClockMs
    )
  }

  snapshot(): { calls: number; tokens: number } {
    return { calls: this.calls, tokens: this.tokens }
  }
}

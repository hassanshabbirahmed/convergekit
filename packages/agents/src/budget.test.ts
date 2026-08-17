import { describe, expect, it } from 'vitest'
import { BudgetGuard } from './budget.js'

const caps = { maxLlmCalls: 3, maxTokens: 1000, maxWallClockMs: 10_000 }

describe('BudgetGuard', () => {
  it('is not exceeded before caps are hit', () => {
    const g = new BudgetGuard(caps, () => 0, 0)
    g.record(100)
    expect(g.exceeded).toBe(false)
    expect(g.snapshot()).toEqual({ calls: 1, tokens: 100 })
  })
  it('flips when the call cap is reached', () => {
    const g = new BudgetGuard(caps, () => 0, 0)
    g.record(1)
    g.record(1)
    g.record(1)
    expect(g.exceeded).toBe(true)
  })
  it('flips when the token cap is reached', () => {
    const g = new BudgetGuard(caps, () => 0, 0)
    g.record(1000)
    expect(g.exceeded).toBe(true)
  })
  it('flips when wall-clock is exceeded (injected clock)', () => {
    let now = 0
    const g = new BudgetGuard(caps, () => now, 0)
    g.record(1)
    now = 10_000
    expect(g.exceeded).toBe(true)
  })
})

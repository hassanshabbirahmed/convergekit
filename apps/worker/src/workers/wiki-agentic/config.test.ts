import { describe, expect, it } from 'vitest'
import { agenticConfig, agenticConfigSchema } from './config.js'

describe('agenticConfig', () => {
  it('applies the documented defaults when the env is unset', () => {
    expect(agenticConfig).toEqual({
      AGENTIC_WIKI_REPAIR_ROUNDS: 2,
      AGENTIC_WIKI_FLOOR_PCT: 0.7,
      AGENTIC_WIKI_MIN_PAGE_CHARS: 200,
      AGENTIC_WIKI_MAX_LLM_CALLS: 160,
      AGENTIC_WIKI_MAX_TOKENS: 6_000_000,
      AGENTIC_WIKI_MAX_WALLCLOCK_MS: 2_400_000,
      AGENTIC_WIKI_SUBAGENT_MAX_STEPS: 10,
      AGENTIC_WIKI_FANOUT_CONCURRENCY: 6,
      AGENTIC_WIKI_SMOKE: false,
    })
  })

  it('parses AGENTIC_WIKI_SMOKE as a boolean, defaulting to false', () => {
    expect(agenticConfigSchema.parse({}).AGENTIC_WIKI_SMOKE).toBe(false)
    expect(agenticConfigSchema.parse({ AGENTIC_WIKI_SMOKE: 'true' }).AGENTIC_WIKI_SMOKE).toBe(true)
    expect(agenticConfigSchema.parse({ AGENTIC_WIKI_SMOKE: 'false' }).AGENTIC_WIKI_SMOKE).toBe(false)
  })

  it('coerces + parses env overrides (string → typed number), keeping defaults for unset keys', () => {
    const parsed = agenticConfigSchema.parse({
      AGENTIC_WIKI_REPAIR_ROUNDS: '5',
      AGENTIC_WIKI_FLOOR_PCT: '0.9',
      AGENTIC_WIKI_FANOUT_CONCURRENCY: '8',
    })
    expect(parsed.AGENTIC_WIKI_REPAIR_ROUNDS).toBe(5)
    expect(parsed.AGENTIC_WIKI_FLOOR_PCT).toBe(0.9)
    expect(parsed.AGENTIC_WIKI_FANOUT_CONCURRENCY).toBe(8)
    expect(parsed.AGENTIC_WIKI_MAX_LLM_CALLS).toBe(160)
  })
})

import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_RETENTION_DAYS,
  readRetentionDays,
  resolveRetentionDays,
} from './retention-days.js'

const ENV_KEY = 'INDEXING_RUN_RETENTION_DAYS'

describe('resolveRetentionDays', () => {
  afterEach(() => {
    delete process.env[ENV_KEY]
  })

  it('reports nothing rejected when the value is absent', () => {
    delete process.env[ENV_KEY]
    // Absent is the intended configuration, not a mistake — it must not warn.
    expect(resolveRetentionDays()).toEqual({ days: DEFAULT_RETENTION_DAYS, rejected: null })
  })

  it('reports nothing rejected for a valid at-or-above-floor value', () => {
    process.env[ENV_KEY] = '120'
    expect(resolveRetentionDays()).toEqual({ days: 120, rejected: null })
  })

  it('reports the rejected value for a sub-floor number', () => {
    // The clamp is correct, but it must not be silent: this is the only signal
    // that INDEXING_RUN_RETENTION_DAYS=30 is not doing what the operator meant.
    process.env[ENV_KEY] = '30'
    expect(resolveRetentionDays()).toEqual({ days: DEFAULT_RETENTION_DAYS, rejected: '30' })
  })

  it('reports the rejected value for a non-numeric value', () => {
    process.env[ENV_KEY] = 'abc'
    expect(resolveRetentionDays()).toEqual({ days: DEFAULT_RETENTION_DAYS, rejected: 'abc' })
  })

  it('treats whitespace-only as absent, not as a rejected value', () => {
    // Number('   ') is 0, not NaN — the trim-then-falsy guard catches it, and
    // compose's `${VAR:-}` idiom makes this a realistic input rather than a
    // hypothetical one.
    process.env[ENV_KEY] = '   '
    expect(resolveRetentionDays()).toEqual({ days: DEFAULT_RETENTION_DAYS, rejected: null })
  })
})

describe('readRetentionDays', () => {
  afterEach(() => {
    delete process.env[ENV_KEY]
  })

  it('falls back to the default when unset', () => {
    delete process.env[ENV_KEY]
    expect(readRetentionDays()).toBe(DEFAULT_RETENTION_DAYS)
  })

  it('falls back to the default for a non-numeric value', () => {
    process.env[ENV_KEY] = 'abc'
    expect(readRetentionDays()).toBe(DEFAULT_RETENTION_DAYS)
  })

  it('falls back to the default for an empty string, not 0', () => {
    // Number('') is 0, not NaN — this is the case a naive Number.isFinite
    // check alone would miss. Compose's `${VAR:-}` idiom produces exactly
    // this: a present-but-empty variable, not an absent one.
    process.env[ENV_KEY] = ''
    expect(readRetentionDays()).toBe(DEFAULT_RETENTION_DAYS)
  })

  it('falls back to the default for a whitespace-only value, not 0', () => {
    // Number('   ') is ALSO 0, not NaN — the same footgun as the empty-string
    // case above, but only visible once the raw value is trimmed first.
    process.env[ENV_KEY] = '   '
    expect(readRetentionDays()).toBe(DEFAULT_RETENTION_DAYS)
  })

  it('passes through a value above the floor unclamped', () => {
    process.env[ENV_KEY] = '120'
    expect(readRetentionDays()).toBe(120)
  })

  it('clamps a value below the floor up to the floor, rather than passing it through', () => {
    // Previously this passed 30 straight to pruneIndexingRuns, which rejects
    // anything under 90 unconditionally — and, before the sweep's maintenance
    // step got its own try/catch, that throw aborted every repository check
    // for the sweep too. Clamping here means a misconfigured env var degrades
    // to "prune at the floor" instead of "never prune again."
    process.env[ENV_KEY] = '30'
    expect(readRetentionDays()).toBe(DEFAULT_RETENTION_DAYS)
  })

  it('clamps a whitespace-padded value below the floor up to the floor', () => {
    process.env[ENV_KEY] = '  30  '
    expect(readRetentionDays()).toBe(DEFAULT_RETENTION_DAYS)
  })
})

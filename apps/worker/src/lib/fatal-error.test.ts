import { describe, expect, it } from 'vitest'
import { isFatalProviderError } from './fatal-error.js'

describe('isFatalProviderError', () => {
  it('detects insufficient-credit / quota / auth / forbidden failures', () => {
    expect(isFatalProviderError(new Error('402 Insufficient credits'))).toBe(true)
    expect(isFatalProviderError(new Error('quota exceeded'))).toBe(true)
    expect(isFatalProviderError({ status: 401 })).toBe(true)
    expect(isFatalProviderError({ statusCode: 402 })).toBe(true)
    expect(isFatalProviderError({ status: 403 })).toBe(true)
  })
  it('treats PreflightError as terminal (configuration errors cannot be fixed by retrying)', () => {
    const err = new Error('bad config')
    err.name = 'PreflightError'
    expect(isFatalProviderError(err)).toBe(true)
  })
  it('treats ordinary + transient errors as non-fatal (429 rate limits should retry)', () => {
    expect(isFatalProviderError(new Error('timeout'))).toBe(false)
    expect(isFatalProviderError({ status: 429 })).toBe(false)
    expect(isFatalProviderError(null)).toBe(false)
  })
})

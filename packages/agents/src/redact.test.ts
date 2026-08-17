import { describe, expect, it } from 'vitest'
import { sanitizeDetail, scrubSecrets } from './redact.js'

describe('scrubSecrets', () => {
  it('redacts api-key-like tokens and bearer headers (case-insensitive)', () => {
    expect(scrubSecrets('key sk-ant-abcdefghijklmnopqrstuvwx done')).toContain('[REDACTED]')
    expect(scrubSecrets('KEY SK-ANT-ABCDEFGHIJKLMNOPQRSTUVWX done')).toContain('[REDACTED]')
    expect(scrubSecrets('Authorization: Bearer abcdef0123456789abcdef')).toContain('[REDACTED]')
  })
  it('leaves ordinary text untouched', () => {
    expect(scrubSecrets('apps/api/src/routes/chat.ts:42')).toBe('apps/api/src/routes/chat.ts:42')
  })
})

describe('sanitizeDetail', () => {
  it('drops blocked content-bearing keys but keeps metadata', () => {
    const out = sanitizeDetail({
      tool: 'searchDocs',
      query: 'auth flow',
      content: 'const secret = 1',
      routes: [{ pageSlug: 'auth', specialists: ['api-writer'], rationale: 'endpoints' }],
    }) as Record<string, unknown>
    expect(out.tool).toBe('searchDocs')
    expect(out.query).toBe('auth flow')
    expect(out.content).toBe('[REDACTED]')
    expect(out.routes).toEqual([{ pageSlug: 'auth', specialists: ['api-writer'], rationale: 'endpoints' }])
  })
  it('scrubs secrets inside nested strings and truncates very long strings', () => {
    const long = 'x'.repeat(5000)
    const out = sanitizeDetail({ note: `token sk-ant-abcdefghijklmnopqrstuvwx`, blob: long }) as Record<string, string>
    expect(out.note).toContain('[REDACTED]')
    expect(out.blob.length).toBeLessThanOrEqual(2000)
  })
})

const SECRET_PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9-_]{16,}/gi,
  /sk-[A-Za-z0-9-_]{16,}/gi,
  /Bearer\s+[A-Za-z0-9-_.]{16,}/gi,
  /(api[_-]?key["'\s:=]+)[A-Za-z0-9-_]{16,}/gi,
]

/** Replace secret-looking substrings with [REDACTED]. Safe on any string. */
export function scrubSecrets(input: string): string {
  return SECRET_PATTERNS.reduce((s, re) => s.replace(re, '[REDACTED]'), input)
}

/** Keys whose values may carry raw prompts/completions/file contents — never persisted. */
const BLOCKED_KEYS = new Set([
  'prompt',
  'prompts',
  'completion',
  'completions',
  'messages',
  'raw',
  'rawResponse',
  'content',
  'fileContent',
  'text',
])

const MAX_STRING = 2000

function truncate(s: string): string {
  return s.length > MAX_STRING ? s.slice(0, MAX_STRING) : s
}

/** Recursively sanitize a trace `detail` blob per the redaction contract. */
export function sanitizeDetail(value: unknown): unknown {
  if (typeof value === 'string') return truncate(scrubSecrets(value))
  if (Array.isArray(value)) return value.map(sanitizeDetail)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = BLOCKED_KEYS.has(k) ? '[REDACTED]' : sanitizeDetail(v)
    }
    return out
  }
  return value
}

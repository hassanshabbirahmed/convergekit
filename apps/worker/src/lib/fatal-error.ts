export function isFatalProviderError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  // Preflight failures are configuration errors — retrying the job cannot fix them.
  if ((err as { name?: string }).name === 'PreflightError') return true
  const status = (err as { status?: number; statusCode?: number }).status ?? (err as { statusCode?: number }).statusCode
  // 401/402/403 are terminal (auth/billing/forbidden). 429 is intentionally NOT terminal —
  // rate limits are transient and should be retried by BullMQ's backoff, not aborted.
  if (status === 401 || status === 402 || status === 403) return true
  const msg = (err as { message?: string }).message?.toLowerCase() ?? ''
  return (
    msg.includes('insufficient credit') ||
    msg.includes('quota') ||
    msg.includes('402') ||
    msg.includes('unauthorized') ||
    msg.includes('invalid api key')
  )
}

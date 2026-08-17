// Shared by apps/api and apps/worker (both already depend on @convergekit/db).
// pruneIndexingRuns (./queries/indexing-run-retention.ts) is the actual
// consumer of this value, so it lives next to that rather than in
// @convergekit/config: @convergekit/config would require pulling that whole package's
// fully-validated env surface (auth secrets, OAuth client IDs, AI provider
// keys) into apps that have never depended on it, just to reach one field.
// readRetentionDays clamps to the 90-day floor itself (see below), and
// pruneIndexingRuns enforces the same floor as a second line of defense for
// any caller that bypasses this function — the invariant holds even without
// zod here.
//
// This file has NO imports and is exposed via the `./retention-days`
// subpath in package.json, NOT the @convergekit/db barrel (`.`) — the barrel loads
// the DB client, which requires a live DATABASE_URL at import time, and
// this module is exercised by a plain unit test that runs without a
// database (see apps/worker/src/lib/git-remote.ts for the same hazard with
// `@convergekit/db/redact`).
export const DEFAULT_RETENTION_DAYS = 90

export type RetentionDaysResolution = {
  /** The value to use. Never below DEFAULT_RETENTION_DAYS. */
  days: number
  /**
   * The raw configured value when it was unusable and the floor was
   * substituted; null when the configuration was absent or already valid.
   *
   * This exists so a misconfiguration is not silent. Clamping is the right
   * behaviour — the 90-day floor must not be configurable away — but a clamp
   * that logs nothing means `INDEXING_RUN_RETENTION_DAYS=30` reads as working
   * configuration forever. Callers that have a logger are expected to report
   * this; see runIncrementalCheckSweep. This module deliberately has no
   * imports (see below), so it cannot log for itself.
   */
  rejected: string | null
}

export function resolveRetentionDays(): RetentionDaysResolution {
  // Guard the empty/missing case before parsing: Number('') is 0, not NaN, so
  // an unset-but-present var (compose's `${VAR:-}` idiom, already used
  // elsewhere in compose.local.yaml) would otherwise silently become a
  // retention of zero days rather than falling back to the default. Trim
  // first: Number('   ') is ALSO 0, not NaN, so a whitespace-only value hits
  // the exact same footgun and must be caught by the same falsy check.
  const raw = process.env.INDEXING_RUN_RETENTION_DAYS?.trim()
  // Absent is not a misconfiguration — the default is the intended value.
  if (!raw) return { days: DEFAULT_RETENTION_DAYS, rejected: null }
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return { days: DEFAULT_RETENTION_DAYS, rejected: raw }
  // Clamp up to the floor rather than passing a sub-floor value through for
  // pruneIndexingRuns to reject. That reject used to abort the ENTIRE sweep
  // (maintenance ran before checks); now that maintenance is isolated in its
  // own try/catch (scheduler.ts), a value stuck below 90 would otherwise just
  // mean pruning silently never runs again, forever, instead of running at
  // the floor. The invariant (never below 90) must not be configurable away.
  if (parsed < DEFAULT_RETENTION_DAYS) return { days: DEFAULT_RETENTION_DAYS, rejected: raw }
  return { days: parsed, rejected: null }
}

/** Convenience wrapper for callers with no logger (e.g. the API response field). */
export function readRetentionDays(): number {
  return resolveRetentionDays().days
}

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('freshness db query helpers', () => {
  const source = readFileSync(new URL('./freshness.ts', import.meta.url), 'utf8')
  const bucketsSource = readFileSync(new URL('./freshness-buckets.ts', import.meta.url), 'utf8')
  const retentionSource = readFileSync(
    new URL('./indexing-run-retention.ts', import.meta.url),
    'utf8',
  )
  const indexingRunsSource = readFileSync(new URL('./indexing-runs.ts', import.meta.url), 'utf8')

  it('exposes the freshness query surface', () => {
    expect(source).toContain('export async function getFreshnessFleet')
    expect(source).toContain('export async function getSchedulerHeartbeat')
    expect(source).toContain('export async function getFreshnessIncidents')
  })

  it('deduplicates branches before joining', () => {
    // A raw join to branches double-counts repos with duplicate branch rows
    // and pushes the coverage sum above M.
    expect(source).toContain('DISTINCT ON (repository_id)')
    expect(source).toContain('FROM branches')
    expect(source).not.toMatch(/LEFT JOIN\s+branches\b/i)
  })

  it('drives from repositories with outer joins only', () => {
    // An inner join drops repos with no branch row or no runs, pushing the sum
    // below M. Both directions break the partition invariant.
    expect(source).toContain('FROM repositories r')
    expect(source).not.toMatch(/\bINNER JOIN\b/i)
  })

  it('splits the latest check-outcome and latest success lookups', () => {
    expect(source).toContain('latest_outcome')
    expect(source).toContain('latest_success')
  })

  it('excludes bookkeeping runs from the outcome lookup, via the shared predicate', () => {
    // The fleet query must use the SHARED CHECK_OUTCOME_SQL fragment, not a
    // hand-rolled copy — see that fragment's doc comment in
    // freshness-buckets.ts for why a drifted copy is dangerous.
    expect(source).toContain('CHECK_OUTCOME_SQL')
    expect(source).not.toContain('superseded_by_full_reindex')
    expect(bucketsSource).toContain('export const CHECK_OUTCOME_SQL')
    expect(bucketsSource).toContain("'no_clone_credentials', 'remote_unreachable'")
  })

  it("pins the retention pruner's anchor predicate to the same shared fragment", () => {
    // The dangerous copy: if the pruner's predicate drifts narrower than the
    // read paths', it deletes the row a read path depends on and a dormant
    // repo falls into not_checked_recently. Both must import CHECK_OUTCOME_SQL
    // rather than each defining their own literal IN (...) list.
    expect(retentionSource).toContain('CHECK_OUTCOME_SQL')
    expect(retentionSource).toContain("from './freshness-buckets.js'")
    expect(retentionSource).not.toMatch(/status IN \('completed', 'completed_noop', 'failed'\)/)
  })

  it('scopes the retention anchors CTE to incremental runs', () => {
    // Nothing writes kind: 'full' today, but the anchors CTE selecting across
    // both kinds would let a future full-index run become the preserved
    // anchor while the incremental anchor the read paths need becomes
    // prunable. freshness.ts and indexing-runs.ts already filter this way.
    expect(retentionSource).toContain("kind = 'incremental'")
  })

  it('the detail-page summary lookup also uses the shared predicate', () => {
    expect(indexingRunsSource).toContain('CHECK_OUTCOME_SQL')
  })

  it('excludes soft-deleted repositories', () => {
    expect(source).toContain('r.deleted_at IS NULL')
  })

  it('never interpolates a JS Date into a sql template', () => {
    // postgres-js rejects a Date param in a raw fragment; bounds must be ISO
    // strings with an explicit cast, or computed with SQL now().
    expect(source).toContain('::timestamptz')
  })

  it('is exported from the queries barrel', () => {
    const barrel = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
    expect(barrel).toContain("export * from './freshness.js'")
  })
})

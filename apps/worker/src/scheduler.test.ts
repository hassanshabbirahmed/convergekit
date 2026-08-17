import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('incremental scheduler', () => {
  const source = readFileSync(join(process.cwd(), 'src/scheduler.ts'), 'utf8')
  // The per-repo check body (branch short-circuits, performIncrementalCheck
  // wiring, remote-head resolution, queueing) moved into repo-check.ts so
  // `check-repos` can reuse it; these assertions follow the code there.
  const repoCheckSource = readFileSync(join(process.cwd(), 'src/lib/repo-check.ts'), 'utf8')

  it('delegates the per-repo check to checkOneRepository, which skips repos that never finished a full index', () => {
    expect(source).toContain('checkOneRepository')
    expect(repoCheckSource).toContain('branch.lastIndexedAt')
    expect(repoCheckSource).toContain("return 'skipped'")
  })

  it('uses the shared check orchestration with the scheduled trigger', () => {
    expect(repoCheckSource).toContain('performIncrementalCheck')
    expect(repoCheckSource).toContain("trigger: 'scheduled'")
  })

  it('resolves an authenticated remote head and never hardcodes HEAD~1', () => {
    expect(repoCheckSource).toContain('resolveAuthenticatedCloneUrl')
    expect(repoCheckSource).toContain('resolveRemoteHead')
    expect(source).not.toContain("fromCommit: 'HEAD~1'")
    expect(repoCheckSource).not.toContain("fromCommit: 'HEAD~1'")
  })

  it('enqueues exact incremental ranges through performIncrementalCheck deps', () => {
    expect(repoCheckSource).toContain('incrementalQueue.add')
    expect(repoCheckSource).toContain('runId')
  })

  it('keeps the six-hour repeatable cadence', () => {
    expect(source).toContain("'0 */6 * * *'")
  })

  it('reaps orphaned runs at the start of each sweep', () => {
    expect(source).toContain('reapStaleIncrementalRuns()')
    // reaping must come before the per-repo check loop so a dead run is cleared
    // first (compare against the delegated call site checkOneRepository(, not the import)
    expect(source.indexOf('reapStaleIncrementalRuns()')).toBeLessThan(
      source.indexOf('checkOneRepository('),
    )
  })

  it('opens a sweep record before checking and closes it after', () => {
    expect(source).toContain('schedulerSweeps')
    expect(source.indexOf('startedAt')).toBeLessThan(source.indexOf('finishedAt'))
  })

  it('prunes expired runs during the sweep', () => {
    expect(source).toContain('pruneIndexingRuns')
    // Pruning is sweep-time maintenance like reaping; both precede the loop.
    expect(source.indexOf('pruneIndexingRuns')).toBeLessThan(source.indexOf('checkOneRepository('))
  })

  it('delegates per-repo work to the shared check function', () => {
    expect(source).toContain('checkOneRepository')
  })
})

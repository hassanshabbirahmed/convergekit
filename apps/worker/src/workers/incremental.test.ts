import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('incremental worker dispatch', () => {
  const source = readFileSync(join(process.cwd(), 'src/workers/incremental.ts'), 'utf8')

  it('handles the check-repos job before the SHA guard', () => {
    expect(source).toContain("job.name === 'check-repos'")
    // The SHA guard throws UnrecoverableError for anything that is not a
    // resolved commit range, and a check-repos job carries no commits. Match
    // the guard's actual invocation, not the top-of-file `isShaLike` import —
    // a bare substring check would false-fail against that import, which
    // necessarily precedes any function body text regardless of dispatch order.
    expect(source.indexOf("job.name === 'check-repos'")).toBeLessThan(
      source.indexOf('!isShaLike(fromCommit)'),
    )
  })

  it('runs check-repos through the shared per-repo check', () => {
    expect(source).toContain('checkOneRepository')
  })

  it('does not write a sweep record from check-repos', () => {
    // Only the scheduler sweep may advance the heartbeat. Asserted behaviorally
    // in the integration test below; this is the cheap structural guard.
    expect(source).not.toContain('schedulerSweeps')
  })

  it('sources its check deps from the leaf module, not the scheduler', () => {
    expect(source).toContain("from '../lib/repo-check.js'")
    // Inspect the scheduler import specifically — a bare substring check would
    // false-fail on the perfectly normal
    // `import { checkOneRepository, createRepoCheckDeps } from '../lib/repo-check.js'`.
    const schedulerImport =
      source.match(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/scheduler\.js'/)?.[1] ?? ''
    expect(schedulerImport).toContain('runIncrementalCheckSweep')
    expect(schedulerImport).not.toContain('createRepoCheckDeps')
    expect(schedulerImport).not.toContain('checkOneRepository')
  })
})

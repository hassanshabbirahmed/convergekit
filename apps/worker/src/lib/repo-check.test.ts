import { describe, expect, it, vi } from 'vitest'

// checkOneRepository itself is pure (deps are injected), but repo-check.ts also
// exports createRepoCheckDeps, which statically imports the @convergekit/db barrel and
// @convergekit/queues — both throw at import time when DATABASE_URL / REDIS_URL are
// unset (CI runs these unit tests without either service). Match the
// indexing-runs.test.ts pattern: set placeholder URLs and load the module
// dynamically so the import never throws.
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgres://unit-test:unit-test@localhost:1/unit_test'
}
if (!process.env.REDIS_URL) {
  process.env.REDIS_URL = 'redis://localhost:1'
}

const { checkOneRepository } = await import('./repo-check.js')
type RepoCheckDeps = import('./repo-check.js').RepoCheckDeps

const BRANCH = {
  id: 'branch-1',
  name: 'main',
  lastIndexedAt: new Date('2026-07-01T00:00:00.000Z'),
  indexedCommitSha: 'abc123',
  enabled: true,
}

function deps(overrides: Partial<RepoCheckDeps> = {}): RepoCheckDeps {
  return {
    loadBranch: vi.fn().mockResolvedValue(BRANCH),
    resolveCloneUrl: vi.fn().mockResolvedValue('https://token@example.invalid/r.git'),
    performCheck: vi.fn().mockResolvedValue({ outcome: 'noop', run: { id: 'run-1' } }),
    recordSkip: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

describe('checkOneRepository', () => {
  it('records a skip row when clone credentials are missing', async () => {
    const d = deps({ resolveCloneUrl: vi.fn().mockResolvedValue(null) })

    const outcome = await checkOneRepository(d, 'repo-1')

    expect(outcome).toBe('skipped')
    // Without this row the repo silently stops being checked and nothing on the
    // dashboard reflects it — the original invisible-skip defect.
    expect(d.recordSkip).toHaveBeenCalledWith(
      expect.objectContaining({
        repositoryId: 'repo-1',
        branchId: 'branch-1',
        failureCode: 'no_clone_credentials',
      }),
    )
    expect(d.performCheck).not.toHaveBeenCalled()
  })

  it('records a skip row when the remote head cannot be resolved', async () => {
    const d = deps({
      performCheck: vi.fn().mockRejectedValue(new Error('fatal: could not read Username')),
    })

    const outcome = await checkOneRepository(d, 'repo-1')

    expect(outcome).toBe('skipped')
    // performIncrementalCheck creates its run row AFTER resolveRemoteHead
    // succeeds, so a throw leaves no trace at all without this.
    expect(d.recordSkip).toHaveBeenCalledWith(
      expect.objectContaining({ failureCode: 'remote_unreachable' }),
    )
  })

  it('redacts credentials from the recorded failure reason', async () => {
    const d = deps({
      performCheck: vi
        .fn()
        .mockRejectedValue(
          new Error('failed for https://x-oauth-token:ghp_secret@github.com/a/b.git'),
        ),
    })

    await checkOneRepository(d, 'repo-1')

    const reason = (d.recordSkip as ReturnType<typeof vi.fn>).mock.calls[0][0].failureReason
    expect(reason).not.toContain('ghp_secret')
  })

  it('does not write a skip row for a repo that was never fully indexed', async () => {
    const d = deps({ loadBranch: vi.fn().mockResolvedValue({ ...BRANCH, lastIndexedAt: null }) })

    const outcome = await checkOneRepository(d, 'repo-1')

    // Derivable from branch state; a row per sweep would be pure noise.
    expect(outcome).toBe('skipped')
    expect(d.recordSkip).not.toHaveBeenCalled()
  })

  it('does not write a skip row for a paused repo', async () => {
    const d = deps({ loadBranch: vi.fn().mockResolvedValue({ ...BRANCH, enabled: false }) })

    expect(await checkOneRepository(d, 'repo-1')).toBe('skipped')
    expect(d.recordSkip).not.toHaveBeenCalled()
  })

  it('short-circuits a repo with no baseline commit before touching credentials', async () => {
    const d = deps({ loadBranch: vi.fn().mockResolvedValue({ ...BRANCH, indexedCommitSha: null }) })

    expect(await checkOneRepository(d, 'repo-1')).toBe('skipped')
    // It needs a full re-index, not credentials. Writing a
    // no_clone_credentials row here would suggest the wrong remedy every sweep.
    expect(d.resolveCloneUrl).not.toHaveBeenCalled()
    expect(d.recordSkip).not.toHaveBeenCalled()
  })

  it('maps check outcomes to sweep counters', async () => {
    expect(
      await checkOneRepository(
        deps({ performCheck: vi.fn().mockResolvedValue({ outcome: 'queued', run: {} }) }),
        'r',
      ),
    ).toBe('queued')
    expect(
      await checkOneRepository(
        deps({ performCheck: vi.fn().mockResolvedValue({ outcome: 'noop', run: {} }) }),
        'r',
      ),
    ).toBe('noop')
    expect(
      await checkOneRepository(
        deps({ performCheck: vi.fn().mockResolvedValue({ outcome: 'reused' }) }),
        'r',
      ),
    ).toBe('checked')
  })
})

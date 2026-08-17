import { describe, expect, it, vi } from 'vitest'

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgres://unit-test:unit-test@localhost:1/unit_test'
}

const { pruneIndexingRuns, RETENTION_BATCH_SIZE, RETENTION_SWEEP_CEILING } =
  await import('./indexing-run-retention.js')

describe('pruneIndexingRuns', () => {
  it('loops until a pass deletes nothing', async () => {
    const deleteBatch = vi
      .fn()
      .mockResolvedValueOnce(RETENTION_BATCH_SIZE)
      .mockResolvedValueOnce(12)
      .mockResolvedValueOnce(0)

    const result = await pruneIndexingRuns({ deleteBatch }, { retentionDays: 90 })

    expect(result).toEqual({ deleted: RETENTION_BATCH_SIZE + 12, passes: 3 })
    expect(deleteBatch).toHaveBeenCalledTimes(3)
  })

  it('stops at the per-sweep ceiling so a backlog drains over several sweeps', async () => {
    // Always returns a full batch — without a ceiling this would never end.
    const deleteBatch = vi.fn().mockResolvedValue(RETENTION_BATCH_SIZE)

    const result = await pruneIndexingRuns({ deleteBatch }, { retentionDays: 90 })

    expect(result.deleted).toBe(RETENTION_SWEEP_CEILING)
    expect(deleteBatch).toHaveBeenCalledTimes(RETENTION_SWEEP_CEILING / RETENTION_BATCH_SIZE)
  })

  it('refuses a retention window below the 90-day floor', async () => {
    const deleteBatch = vi.fn()
    await expect(pruneIndexingRuns({ deleteBatch }, { retentionDays: 30 })).rejects.toThrow(/90/)
    expect(deleteBatch).not.toHaveBeenCalled()
  })
})

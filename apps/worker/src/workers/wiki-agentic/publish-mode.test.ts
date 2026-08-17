import { describe, expect, it, vi } from 'vitest'
import type { NewWikiPage } from '@convergekit/db'
import { selectPersist } from './publish-mode.js'

const rows = [{ slug: 'a' }, { slug: 'b' }] as unknown as NewWikiPage[]

describe('selectPersist', () => {
  it('returns the real persist untouched outside smoke mode', () => {
    const real = vi.fn()
    expect(selectPersist({ smoke: false, real, onDryRun: vi.fn() })).toBe(real)
  })

  it('smoke mode never writes: real persist is not called, the dry-run reports the row count', async () => {
    const real = vi.fn()
    const onDryRun = vi.fn()
    const persist = selectPersist({ smoke: true, real, onDryRun })
    await expect(persist(rows, 'repo-1')).resolves.toBeUndefined()
    expect(real).not.toHaveBeenCalled()
    expect(onDryRun).toHaveBeenCalledWith(2)
  })
})

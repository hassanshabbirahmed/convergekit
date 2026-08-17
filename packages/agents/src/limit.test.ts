import { describe, expect, it } from 'vitest'
import { createLimiter } from './limit.js'

describe('createLimiter', () => {
  it('never runs more than `max` tasks concurrently', async () => {
    const limit = createLimiter(2)
    let active = 0
    let peak = 0
    const task = () =>
      limit(async () => {
        active++
        peak = Math.max(peak, active)
        await new Promise((r) => setTimeout(r, 5))
        active--
      })
    await Promise.all(Array.from({ length: 6 }, task))
    expect(peak).toBeLessThanOrEqual(2)
  })

  it('runs all tasks and returns their values', async () => {
    const limit = createLimiter(1)
    const results = await Promise.all([limit(async () => 'a'), limit(async () => 'b')])
    expect(results.sort()).toEqual(['a', 'b'])
  })
})

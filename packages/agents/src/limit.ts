/**
 * Minimal concurrency limiter (semaphore). `createLimiter(max)` returns a `run`
 * function; at most `max` `run` callbacks execute concurrently. Permits are handed
 * directly to the next waiter on release, so it never over-admits.
 */
export function createLimiter(max: number) {
  let available = max
  const waiters: Array<() => void> = []
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (available <= 0) {
      await new Promise<void>((resolve) => waiters.push(resolve))
    } else {
      available--
    }
    try {
      return await fn()
    } finally {
      const next = waiters.shift()
      if (next) next() // hand the permit directly to the next waiter
      else available++ // no waiter → return the permit to the pool
    }
  }
}

export type Limiter = ReturnType<typeof createLimiter>

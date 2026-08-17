import type { NewWikiPage } from '@convergekit/db'

export type PersistFn = (rows: NewWikiPage[], repositoryId: string) => Promise<void>

/**
 * Pick the publish sink for a run. Smoke runs validate the whole pipeline INCLUDING the publish
 * decision, but must never replace a real wiki with a tiny validation artifact — in smoke mode the
 * final write is a dry-run that only reports the row count.
 */
export function selectPersist(opts: {
  smoke: boolean
  real: PersistFn
  onDryRun: (rowCount: number) => void
}): PersistFn {
  if (!opts.smoke) return opts.real
  return (rows) => {
    opts.onDryRun(rows.length)
    return Promise.resolve()
  }
}

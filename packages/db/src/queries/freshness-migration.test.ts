import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const migrationPath = join(process.cwd(), 'migrations/0025_freshness_visibility.sql')
const applierPath = join(process.cwd(), 'src/apply-manual-migrations.ts')

describe('migration 0025', () => {
  const sql = readFileSync(migrationPath, 'utf8')

  it('never uses CONCURRENTLY — every migration runs inside sql.begin()', () => {
    // Postgres rejects CREATE INDEX CONCURRENTLY inside a transaction block,
    // so this form would fail the whole migration at deploy time.
    expect(sql.toUpperCase()).not.toContain('CONCURRENTLY')
  })

  it('is idempotent', () => {
    const statements = sql.match(/CREATE (INDEX|TABLE)/gi) ?? []
    expect(statements.length).toBeGreaterThan(0)
    expect(sql.match(/CREATE INDEX IF NOT EXISTS/gi)?.length).toBe(
      sql.match(/CREATE INDEX/gi)?.length,
    )
    expect(sql.match(/CREATE TABLE IF NOT EXISTS/gi)?.length).toBe(
      sql.match(/CREATE TABLE/gi)?.length,
    )
  })

  it('creates the retention and branch-lookup indexes and the sweep table', () => {
    expect(sql).toContain('indexing_runs_created_at_idx')
    expect(sql).toContain('branches_repository_id_idx')
    expect(sql).toContain('scheduler_sweeps')
  })

  it('is registered in the manualMigrations array', () => {
    // A file on disk that is missing from the array is silently never applied.
    expect(readFileSync(applierPath, 'utf8')).toContain('0025_freshness_visibility.sql')
  })
})

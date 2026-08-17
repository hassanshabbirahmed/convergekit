-- Freshness visibility (JDW): retention index, branch lookup index, sweep record.
-- NOTE: plain indexes only — apply-manual-migrations.ts runs every migration
-- inside sql.begin(), and Postgres rejects the concurrent-build index form
-- inside a transaction block. At ~54k rows the plain form completes in well
-- under a second.

-- (a) The retention pruner filters on created_at alone; the existing indexes
--     lead on repository_id / branch_id, so that predicate would seq-scan.
CREATE INDEX IF NOT EXISTS "indexing_runs_created_at_idx"
  ON "indexing_runs" ("created_at");

-- (b) branches.repository_id has a foreign key but no index; Postgres does not
--     index FK columns automatically. Cheap insurance for a ubiquitous filter.
CREATE INDEX IF NOT EXISTS "branches_repository_id_idx"
  ON "branches" ("repository_id");

-- (c) Real sweep record backing the heartbeat. Deriving "did the scheduler run"
--     from indexing_runs is a proxy that goes stale whenever a valid sweep
--     writes no rows (all repos paused, no baselines, all checks reused).
--     finished_at NULL means the sweep started and died — a state the proxy
--     cannot represent at all.
CREATE TABLE IF NOT EXISTS "scheduler_sweeps" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "started_at" timestamp NOT NULL DEFAULT now(),
  "finished_at" timestamp,
  "checked" integer NOT NULL DEFAULT 0,
  "queued" integer NOT NULL DEFAULT 0,
  "noop" integer NOT NULL DEFAULT 0,
  "skipped" integer NOT NULL DEFAULT 0,
  "failed" integer NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS "scheduler_sweeps_started_at_idx"
  ON "scheduler_sweeps" ("started_at");

-- 0027_agent_run_identity.sql
-- Agent runs are identified by their UUID primary key. The previous UNIQUE(job_id, attempt)
-- assumed BullMQ job ids are globally unique forever; they are queue-local counters that reset
-- when a queue is drained/obliterated, which made new-run inserts collide with rows from prior
-- queue incarnations. job_id/attempt remain as informational annotations.
BEGIN;

ALTER TABLE "agent_runs" DROP CONSTRAINT IF EXISTS "agent_runs_job_attempt_unique";
DROP INDEX IF EXISTS "agent_runs_job_attempt_unique";

CREATE INDEX IF NOT EXISTS "agent_runs_job_id_idx" ON "agent_runs" ("job_id");

COMMIT;

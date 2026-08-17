-- Agentic ops: run + step observability tables.
CREATE TABLE IF NOT EXISTS "agent_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "repository_id" uuid NOT NULL,
  "branch_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "mode" text NOT NULL,
  "status" text DEFAULT 'running' NOT NULL,
  "job_id" text,
  "attempt" integer DEFAULT 1 NOT NULL,
  "repair_rounds" integer DEFAULT 0 NOT NULL,
  "page_count" integer DEFAULT 0 NOT NULL,
  "issue_count" integer DEFAULT 0 NOT NULL,
  "prompt_tokens" integer DEFAULT 0 NOT NULL,
  "completion_tokens" integer DEFAULT 0 NOT NULL,
  "est_cost_usd" numeric,
  "model" text,
  "error" text,
  "started_at" timestamp DEFAULT now() NOT NULL,
  "finished_at" timestamp
);

CREATE TABLE IF NOT EXISTS "agent_steps" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL,
  "seq" integer NOT NULL,
  "node" text NOT NULL,
  "kind" text NOT NULL,
  "summary" text DEFAULT '' NOT NULL,
  "detail" jsonb,
  "prompt_tokens" integer DEFAULT 0 NOT NULL,
  "completion_tokens" integer DEFAULT 0 NOT NULL,
  "latency_ms" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_runs_repository_id_fk') THEN
    ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_repository_id_fk"
      FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_runs_branch_id_fk') THEN
    ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_branch_id_fk"
      FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE CASCADE;
  END IF;
  -- NOTE: this migration originally added UNIQUE(job_id, attempt). It was removed here rather
  -- than only dropped in 0027, because BullMQ job ids are queue-local counters that reset on a
  -- queue drain, so the constraint is wrong (see 0027) AND re-applying this file against a
  -- database that already accumulated duplicate (job_id, attempt) pairs fails outright. Runs are
  -- identified by their UUID primary key; 0027 adds the plain job_id index used for lookups.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_steps_run_id_fk') THEN
    ALTER TABLE "agent_steps" ADD CONSTRAINT "agent_steps_run_id_fk"
      FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "agent_runs_repo_started_idx" ON "agent_runs" ("repository_id", "started_at");
CREATE INDEX IF NOT EXISTS "agent_steps_run_seq_idx" ON "agent_steps" ("run_id", "seq");

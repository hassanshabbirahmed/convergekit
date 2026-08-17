-- Agentic wiki: per-repo mode + global settings.
ALTER TABLE "repositories"
  ADD COLUMN IF NOT EXISTS "wiki_mode" text DEFAULT 'linear' NOT NULL;

CREATE TABLE IF NOT EXISTS "app_settings" (
  "key" text PRIMARY KEY NOT NULL,
  "value" jsonb NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

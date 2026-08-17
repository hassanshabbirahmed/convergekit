import { createEnv } from '@t3-oss/env-core'
import { z } from 'zod'

const optionalNonEmptyString = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
)

export const env = createEnv({
  server: {
    // ─── Database ─────────────────────────────────────────────────────────────
    DATABASE_URL: z.string().url(),

    // ─── Redis ────────────────────────────────────────────────────────────────
    REDIS_URL: z.string().url(),

    // ─── AI providers ─────────────────────────────────────────────────────────
    AI_PROVIDER: z.enum(['anthropic', 'openai', 'openrouter', 'lmstudio']).default('openrouter'),
    // Compose passes these as `${VAR:-}`, so an unset key arrives as an empty
    // string, not absent — same footgun optionalNonEmptyString exists to dodge.
    ANTHROPIC_API_KEY: optionalNonEmptyString,
    OPENAI_API_KEY: optionalNonEmptyString,
    OPENROUTER_API_KEY: optionalNonEmptyString,
    EMBEDDING_BASE_URL: z.string().url().default('http://localhost:1234/v1'),
    EMBEDDING_MODEL: z.string().default('text-embedding-nomic-embed-code'),
    // LM Studio local server (used when AI_PROVIDER=lmstudio)
    LM_STUDIO_BASE_URL: z.string().url().default('http://localhost:1234/v1'),
    LM_STUDIO_CHAT_MODEL: z.string().default('qwen/qwen3.5-9b'),
    LM_STUDIO_MINDMAP_MODEL: z.string().default('qwen/qwen3.5-9b'),

    // ─── Auth ──────────────────────────────────────────────────────────────────
    BETTER_AUTH_SECRET: z.string().min(32),

    // GitHub OAuth
    GITHUB_CLIENT_ID: z.string().min(1),
    GITHUB_CLIENT_SECRET: z.string().min(1),

    // Workforce SSO (explicitly gated by WORKFORCE_SSO_ENABLED)
    WORKFORCE_SSO_ENABLED: z.enum(['true', 'false']).default('false'),
    WORKFORCE_SSO_PROVIDER_LABEL: optionalNonEmptyString.default('ConvergeKit SSO'),
    WORKFORCE_SAML_IDP_SSO_URL: optionalNonEmptyString,
    WORKFORCE_SAML_IDP_ENTITY_ID: optionalNonEmptyString,
    WORKFORCE_SAML_IDP_CERT: optionalNonEmptyString,
    WORKFORCE_SAML_SP_ENTITY_ID: optionalNonEmptyString,
    WORKFORCE_SAML_ACS_URL: optionalNonEmptyString,
    WORKFORCE_SAML_START_URL: optionalNonEmptyString,
    CONVERGEKIT_SESSION_TTL_DAYS: z.coerce.number().int().positive().max(90).default(14),

    // Floor of 90 is deliberate: the widest analytics window is 90d, so a lower
    // value would let the pruner delete rows the dashboard still displays.
    //
    // DOCUMENTATION ONLY — nothing reads `env.INDEXING_RUN_RETENTION_DAYS`.
    // Both real consumers (the worker's sweep, the retention pruner) read the
    // raw env var directly via `readRetentionDays()` in
    // `packages/db/src/retention-days.ts`, which enforces this same 90-day
    // floor by clamping (not validating-and-throwing) — see that file's doc
    // comment for why @convergekit/config isn't imported there. This entry exists so
    // the variable and its floor are discoverable from the env schema; keep
    // it in sync with retention-days.ts by hand if the floor ever changes.
    INDEXING_RUN_RETENTION_DAYS: z.coerce.number().int().min(90).default(90),

    // Bootstrap: first admin account email (must match a GitHub OAuth login)
    INITIAL_ADMIN_EMAIL: z.string().email().optional(),

    // Access-request contacts shown to signed-in users with no repositories.
    ACCESS_SUPPORT_ADMIN_EMAILS: optionalNonEmptyString,

    // ─── MCP OAuth (gated by MCP_OAUTH_ENABLED; ships dark) ─────────────────────
    MCP_OAUTH_ENABLED: z.enum(['true', 'false']).default('false'),
    MCP_OAUTH_ISSUER_URL: z.string().url().optional(),

    // ─── App runtime ──────────────────────────────────────────────────────────
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    API_PORT: z.coerce.number().int().positive().default(3001),

    // ─── Worker ───────────────────────────────────────────────────────────────
    WORKSPACE_DIR: z.string().default('/tmp/convergekit-workspace'),
  },
  runtimeEnv: process.env,
  onValidationError(error) {
    console.error('❌ Invalid environment variables:', error)
    process.exit(1)
  },
})

export type Env = typeof env

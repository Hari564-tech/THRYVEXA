# NEXUS IDE — Zero-Budget Deployment & Operations Guide

## 1. Deployment Architecture (₹0 Target)

| Layer | Local-First Mode | Public Beta Cloud Mode |
| --- | --- | --- |
| Frontend & SSR | Local Vite / Nitro preview (`0.0.0.0:8080`) | Cloudflare Pages / Workers Free Tier (`wrangler.toml`) |
| Database | Embedded PGLite (`migrations/0001_auth.sql`..`0003_nexus_ide.sql`) | Supabase Free PostgreSQL + Row Level Security (`supabase/migrations/0001_nexus_core.sql`) |
| Authentication | Better Auth (`email-password`) | Better Auth + Supabase Postgres (`BETTER_AUTH_SECRET`) |
| AI Models | OpenRouter BYOK (session-only) + local `.env` Gemini/Groq | OpenRouter BYOK per user (`x-openrouter-key`) — zero developer token billing |

## 2. Environment Parity

Never commit `.env`. Required variables (see `.env.example`):

- `DATABASE_URL`: PostgreSQL URL for production deployment (optional locally; PGLite auto-migrates when unset).
- `BETTER_AUTH_SECRET`: 32+ char random CSPRNG secret (`openssl rand -hex 32`).
- `BETTER_AUTH_URL`: Exact deployed origin URL (`https://nexus-ide.pages.dev`).
- `OPENROUTER_API_KEY` / `GROQ_API_KEY` / `GEMINI_API_KEY`: Optional server fallbacks; users connect their own OpenRouter BYOK keys cleanly in session memory.

## 3. Supabase Schema & RLS Setup

1. Create a free Supabase project.
2. Apply SQL migrations cleanly:
   - Auth & workspace tables: `migrations/0001_auth.sql`, `migrations/0002_workspace.sql`, `migrations/0003_nexus_ide.sql`
   - Cloud Supabase RLS policy migration: `supabase/migrations/0001_nexus_core.sql`

## 4. Cloudflare Pages / Workers Verification & Rollback

1. Build and audit locally:
   - `npm run build`
   - `npm run typecheck`
   - `npm run lint`
   - `npm test`
2. Inspect Deployment Center readiness in the IDE (`/api/deploy/readiness`).
3. Deploy built static output with Cloudflare Wrangler (only after explicit user confirmation):
   - `npx wrangler pages deploy .vercel/output/static --project-name=nexus-ide`
4. **Rollback:** Cloudflare Pages retains immutable deployment snapshots; roll back instantaneously in Cloudflare Pages Dashboard -> Deployments -> Rollback, or revert local code mutations via `ide_change_sets` rollback.

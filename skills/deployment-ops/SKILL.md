---
name: Deployment & DevOps Operations
description: Configure, validate, and execute reliable builds and deployments across Vercel, Netlify, Cloudflare Pages/Workers, Docker, and GitHub Actions CI with encrypted environment variable management.
category: devops
triggers:
  - deploy
  - docker
  - vercel
  - netlify
  - cloudflare
  - github
  - ci
  - build
  - env
tags:
  - vercel
  - netlify
  - cloudflare
  - docker
  - github-actions
tools:
  - workspace_read
  - workspace_write
  - terminal_build_test
  - git_read
  - deploy_prepare_approval
version: 1.0.0
---

# Deployment & DevOps Operations

Ship repeatable builds and multi-target cloud deployments with strict preflight checks, encrypted secret injection, and human approval for production releases.

## 1. Pre-Deployment Verification Gate

Before triggering any preview or production deployment:
1. Verify `npm run typecheck`, `npm run lint`, and `npm run build` pass cleanly on the target revision.
2. Scan staged/workspace files for accidentally committed secrets (`.env`, API keys, private keys).
3. Confirm database migrations (`migrations/*.sql`) are idempotent and reflected in the deployment pipeline.

## 2. Target-Specific Standards

- **Vercel:** Ensure `vercel.json` or Nitro `vercel` preset avoids runtime local filesystem writes, includes all runtime dependencies in `dependencies` (not `devDependencies`), and excludes secrets from client bundles (`VITE_` prefix only for public vars).
- **Netlify:** Validate build command, publish directory, and serverless function compatibility without native binary assumptions.
- **Cloudflare Pages / Workers:** Maintain valid `wrangler.toml`, respect Web standard `fetch` / `crypto.subtle` APIs, and isolate Node-only features cleanly.
- **Docker:** Use multi-stage builds (`node:22-slim` / `alpine`), non-root runtime user, `.dockerignore` excluding `node_modules` / `.git` / `.nexus-data`, and an explicit `HEALTHCHECK` probing `/api/health`.
- **GitHub Actions CI:** Run `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` on pull requests and protected branches.

## 3. Environment Variables & Production HITL Safety

- Store per-project target environment variables encrypted at rest (`ide_project_env_vars`) via `vault.server.ts`; display only masked values in UI summaries.
- Require explicit Human-In-The-Loop approval (`ide_approval_requests`, `source: "deploy"`) before executing any `environment === "production"` deployment.
- Persist full build logs (`ide_deployments.build_logs`), commit SHA, and resulting `deployment_url` for auditability and rollback.

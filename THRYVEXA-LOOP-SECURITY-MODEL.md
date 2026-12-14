# THRYVEXA LOOP ENGINE — Security & Authority Model

## 1. Five-Level Authority Hierarchy

- **Level 1 (`READ`)**: Inspect workspace tree, search files/text, inspect dependencies, verify hashes, read Git status/diff. Never modifies disk or spawns external processes.
- **Level 2 (`WORKSPACE_WRITE`)**: Create and patch non-protected files strictly inside the active project workspace (`resolveSafeWorkspacePath`), with atomic writes, ChangeSet diffs, and path-traversal/symlink escape rejection (`isProtectedWorkspacePath`).
- **Level 3 (`LOCAL_EXECUTION`)**: Run allowlisted local validation, build, test, typecheck, and Git commit operations through `runRestrictedCommand` (no arbitrary shell injection, secrets scrubbed from child `env`).
- **Level 4 (`EXTERNAL_ACTION`)**: Network requests, external connectors (GitHub remote push, Gmail, Slack, webhooks), and MCP calls. Always requires explicit consent unless scoped rule explicitly permits read-only metadata.
- **Level 5 (`HIGH_IMPACT`)**: File deletions (`delete_file`), protected configuration/migration/`.env` edits, dependency installs (`npm install`), database destructive migrations, or deployment actions. Always pauses execution (`WAITING_FOR_APPROVAL`) until human approval is granted.

## 2. Hash-Scoped Approval & Stale Invalidation

1. Every `ide_loop_approvals` record stores `(target, artifact_hash, authority_level, action_type)`.
2. Before consuming an `"approved"` decision, the Loop Controller computes the current SHA-256 hash of `target` (or context snapshot hash if non-file).
3. If the file or snapshot changed after the human clicked **Approve**, the approval transitions automatically to `"stale"` and execution pauses again to request fresh human consent.

## 3. Stale Evidence Invalidation

1. Every `ide_loop_verifications` check records `input_snapshot_hash`.
2. Whenever `apply_patch`, `create_file`, `replace_range`, `delete_file`, or Repair Controller modifies workspace files, all prior verification checks for that run whose `input_snapshot_hash !== currentHash` are marked `stale = true`.
3. The Delivery Manager and Independent Reviewer reject stale passes as proof of correctness for newer code.

## 4. Credential, Tenant, and Workspace Isolation

- All runs, observations, verifications, approvals, reviews, and deliveries are scoped to `(owner_id, project_id)` and checked with `ProjectForbiddenError` / `requireApiUser`.
- Cloud API keys remain encrypted inside `vault.server.ts` and are never injected into prompts, observations, `ide_loop_contexts`, or UI state.
- Every tool output, terminal log, and error message passes through `redactSecrets(...)` prior to persistence or SSE streaming.

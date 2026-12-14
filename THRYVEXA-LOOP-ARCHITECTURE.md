# THRYVEXA LOOP ENGINE — Architecture Specification

**Product:** THRYVEXA  
**Organization:** Traya Yukti Core ("Build Beyond Limits.")  
**Subsystem:** THRYVEXA LOOP ENGINE  
**Branch / Checkpoint:** `feat/nexus-v2` (safety checkpoint `checkpoint/pre-loop-engine` at `2eb58a6`)

---

## 1. Architectural Shift: Task-First Engineering Operating System

THRYVEXA evolves from a dual-mode IDE + chat assistant into a durable, event-driven **Autonomous Engineering Execution System** organized around bounded engineering runs rather than free-form conversation transcripts.

| Legacy Chat Pattern | THRYVEXA LOOP ENGINE Architecture |
|---|---|
| Conversation history is the primary truth | Persisted `ide_agent_runs`, `ide_tasks`, and `ide_loop_*` tables are authoritative |
| Single long unverified completion reply | Structured 11-stage cycle: `TRIGGER → CONTEXT → PLAN → SCHEDULE → EXECUTE → OBSERVE → VERIFY → DIAGNOSE → REPAIR → REVIEW → DELIVER` |
| Coding agent self-declares "Done" | Independent **Verification Engine** + **Independent Reviewer** validate disk artifacts, exit codes, and browser checks |
| Ad-hoc tool parsing per endpoint | Typed **Agent-Computer Interface (ACI) Tool Gateway** with Zod schemas, Authority Levels 1–5, and structured **Observations** |
| Unlimited or silent retry loops | Explicit **Stop Conditions**, failure fingerprinting, zero-diff detection, and hash-scoped approvals |

---

## 2. Logical Subsystem Map

All responsibilities integrate cleanly inside the existing modular monolith (`src/modules/`):

1. **Loop Controller (`src/modules/loop-engine/controller.server.ts`)**: Authoritative state machine coordinator driving runs across all 19 lifecycle states with persisted transitions, SSE streaming, cancellation, pause/resume, and startup interruption recovery.
2. **Formal Loop Contracts (`src/modules/loop-engine/contracts.ts`)**: Defines all 11 specialized loop types (Project Understanding, Feature Development, Bug Fix, Test Repair, Build Repair, UI Engineering, Code Review, Dependency Migration, Security Remediation, Release Engineering, Continuous Maintenance), each binding Trigger, Context Projection, Authority Boundary, Verifier, Stop Condition, and Write-Back Rule.
3. **Context Engine (`src/modules/loop-engine/context-engine.server.ts`)**: Produces versioned repository snapshots (`ide_loop_contexts`) with framework detection, targeted file retrieval, SHA-256 content digests, drift detection, and stale evidence invalidation.
4. **Planner & Dependency Scheduler (`src/modules/orchestrator/dag.ts`, `controller.server.ts`)**: Generates acyclic task graphs with explicit file write-path ownership to prevent unsafe concurrent overwrites.
5. **Agent-Computer Interface (ACI) Tool Gateway (`src/modules/loop-engine/tool-gateway.server.ts`)**: Unified typed wrapper over `workspace-reader`, `workspace-writer`, `runner`, `git`, and `browser-tools/qa`, emitting persisted `ide_loop_observations`.
6. **Independent Verification Engine (`src/modules/loop-engine/verifier.server.ts`)**: Executes typecheck, test, build, disk existence/hash, security, and Playwright browser checks bound to snapshot hashes (`ide_loop_verifications`).
7. **Repair Controller (`src/modules/loop-engine/repair-controller.server.ts`)**: Categorizes failures, dispatches targeted patches preserving unrelated files, and triggers re-verification up to task retry budgets.
8. **Independent Review Engine (`src/modules/loop-engine/reviewer.server.ts`)**: Evaluates diffs, verification evidence, scope, and security controls before allowing delivery (`ide_loop_reviews`).
9. **Approval & Policy Engine (`src/modules/loop-engine/controller.server.ts`, `src/modules/security/`)**: Enforces Authority Levels 1–5 with hash-bound approval tokens (`ide_loop_approvals`) that automatically invalidate if target files change.
10. **Delivery Manager (`ide_loop_deliveries`)**: Emits auditable final states (`completed_verified`, `completed_with_warnings`, `blocked`, `failed`, `waiting_for_approval`).
11. **Engineering Command Centre UI (`src/components/ide/CommandCentreView.tsx`, `RightIntelligencePanel.tsx`)**: Replaces chatbot-first workflows with a structured objective bar, 11-stage live pipeline, task DAG, observations timeline, verification matrix, approvals, and delivery report.

---

## 3. Existing Capabilities Preserved

- Better Auth authentication and tenant/project isolation (`migrations/0001_auth.sql`, `0002_workspace.sql`, `auth-session.server.ts`).
- Embedded PGlite + Neon PostgreSQL dual database layer (`src/lib/db.ts`).
- Multi-provider BYOK + OpenRouter + Ollama Model Gateway (`src/modules/model-gateway/`), returning honest `BLOCKED` / `AI_NOT_CONFIGURED` errors when offline.
- Restricted command policy & sandboxed execution (`src/modules/security/command-policy.ts`, `terminal/runner.server.ts`).
- Atomic file mutations, SHA-256 concurrency guards, ChangeSets & rollback (`workspace-writer.server.ts`).
- Packaged Electron + NSIS/Portable Windows desktop shell & updater (`electron/`).

# THRYVEXA LOOP ENGINE — Implementation Plan

## Objective
Incrementally upgrade THRYVEXA into an event-driven autonomous software engineering platform backed by Postgres/PGlite persistence, bounded loops, typed ACI tooling, independent verification, repair/review loops, interruption recovery, and an Engineering Command Centre UI.

## Phased Delivery Order

1. **Phase A — Audit & Checkpoints (Completed)**
   - Audited `src/modules/orchestrator/`, `src/modules/agent-runtime/`, `src/modules/model-gateway/`, `src/modules/file-system/`, `src/modules/terminal/`, `src/modules/browser-tools/`, `migrations/`, and `src/components/ide/`.
   - Created Git checkpoint branch `checkpoint/pre-loop-engine` at `2eb58a6`.
   - Produced architecture, state machine, tool contract, security, and acceptance specs.

2. **Phase B — Database Schema & Loop State Foundation**
   - Add `migrations/0006_loop_engine.sql` adding Loop Engine columns to `ide_agent_runs` and tables: `ide_loop_contexts`, `ide_loop_observations`, `ide_loop_verifications`, `ide_loop_approvals`, `ide_loop_reviews`, `ide_loop_deliveries`.
   - Create `src/modules/loop-engine/types.ts`, `contracts.ts`, `state-machine.ts`.

3. **Phase C — Context Engine & ACI Tool Gateway**
   - Implement `src/modules/loop-engine/context-engine.server.ts` (snapshot hashing, stack detection, targeted excerpt retrieval, drift detection).
   - Implement `src/modules/loop-engine/tool-gateway.server.ts` (typed Zod schemas, Authority Level 1–5 enforcement, secret redaction, persisted observations).

4. **Phase D — Verification, Repair, Review & Loop Controller**
   - Implement `src/modules/loop-engine/verifier.server.ts`, `repair-controller.server.ts`, `reviewer.server.ts`.
   - Implement `src/modules/loop-engine/controller.server.ts` coordinating `TRIGGER → CONTEXT → PLAN → SCHEDULE → EXECUTE → OBSERVE → VERIFY → DIAGNOSE → REPAIR → REVIEW → DELIVER`, idempotent recovery (`recoverInterruptedRuns`), quality metrics (`computeLoopQualityMetrics`), and clean offline blocking when no model provider is connected.

5. **Phase E — API Surface & Engineering Command Centre UI**
   - Add `src/routes/api/loop/runs.ts` and `src/routes/api/loop/runs.$id.ts` with SSE streaming and pause/resume/cancel/retry/approval endpoints.
   - Build `src/components/ide/CommandCentreView.tsx`, add `"command"` view to `Sidebar.tsx` / `TopNav.tsx` / `Workspace.tsx`, and elevate Loop Engine controls in `RightIntelligencePanel.tsx` so engineering tasks—not chat messages—lead the IDE.

6. **Phase F — Benchmark Suite, Verification & Packaging**
   - Create `src/modules/loop-engine/loop-engine.test.ts` and `src/modules/loop-engine/loop-benchmarks.test.ts` covering Benchmarks 1–8.
   - Run `tsc`, `eslint`, `npm test`, `npm run build`, rebuild Windows installers (`npm run desktop:dist`), run `verify-packaged-desktop.mjs`, and publish final reports.

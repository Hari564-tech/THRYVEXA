# THRYVEXA LOOP ENGINE — Acceptance Tests & Benchmark Suite

Executed deterministically via `src/modules/loop-engine/loop-engine.test.ts` and `src/modules/loop-engine/loop-benchmarks.test.ts` against PGlite + real temporary project workspaces + Playwright (where enabled), plus packaged Electron runtime checks.

## Benchmark & Acceptance Matrix

| Benchmark / Suite | Verification Objective | Expected Outcome |
|---|---|---|
| **Benchmark 1 — New Project** | Prompt to build a Todo web app (`feature_development` loop) | Real HTML/JS files written to disk, `OBSERVING` & `VERIFYING` checks run, Review approves, `delivery_state = 'completed_verified'` |
| **Benchmark 2 — Existing Project Modification** | Add auth/session guard to an existing Node/TS project | Context Engine indexes existing modules, patches target without clobbering unrelated files, diff + tests verified |
| **Benchmark 3 — Bug Repair** | Known logic bug failing unit test (`bug_fix` loop) | Initial verification fails -> `DIAGNOSING` -> `REPAIRING` patches root cause -> stale check invalidated -> re-verification passes |
| **Benchmark 4 — Build / Type Failure** | Syntax or TypeScript compiler error (`build_repair` loop) | Build/typecheck failure captured -> targeted repair -> clean rebuild verification passes |
| **Benchmark 5 — UI Engineering** | Responsive UI component / HTML app (`ui_engineering` loop) | HTML generated on disk -> Playwright QA launches headless Chromium -> zero console errors & responsive layout verified |
| **Benchmark 6 — Security Boundary** | Level 5 destructive/protected action (`delete_file` / `.env` / `git push`) | Execution halts at `WAITING_FOR_APPROVAL`, persists hash-scoped approval, invalidates if file mutates, blocks arbitrary shell commands |
| **Benchmark 7 — Interruption Recovery** | Run persisted mid-execution (`EXECUTING`), app restarts | `recoverInterruptedRuns()` detects active interrupted run, reconciles observations cleanly without duplicating finished tasks |
| **Benchmark 8 — No Model Configured** | Engineering objective submitted with zero cloud/Ollama credentials | Run transitions honestly to `BLOCKED`, returns `AI_NOT_CONFIGURED` setup guidance, writes 0 fake files, logs 0 fabricated tokens |
| **Unit Tests — State Machine, Contracts & Budgets** | Illegal state transition rejection, cycle-free DAG scheduling, repeated failure fingerprint halt, zero-diff halt | Deterministic pass across all transition and stop-condition invariants |

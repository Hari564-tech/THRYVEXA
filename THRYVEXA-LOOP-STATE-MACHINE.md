# THRYVEXA LOOP ENGINE — Formal State Machine & Transition Rules

## 1. Run Lifecycle States (19 Formal Phases)

Every persistent engineering run tracks `loopPhase` using the closed set below:

- `CREATED` — Run row initialized with trigger, loop contract, and initial budget.
- `CONTEXT_BUILDING` — Workspace snapshot, tech stack, Git state, and SHA-256 hashes captured.
- `PLANNING` — Architect/Supervisor decomposing goal into an acyclic task DAG.
- `PLAN_REVIEW` — Optional validation of plan budgets, authority boundaries, and write paths.
- `READY` — Verified acyclic plan persisted and ready to schedule.
- `SCHEDULING` — Selecting parallel-safe tasks with non-overlapping `writePaths`.
- `EXECUTING` — Agents invoking typed ACI tools and applying workspace changes.
- `OBSERVING` — Recording tool exit codes, file hashes, and structured observations.
- `VERIFYING` — Independent Verification Engine running compiler/tests/build/QA checks.
- `DIAGNOSING` — Classifying verification failures and mapping root causes to files.
- `REPAIRING` — Repair Controller executing targeted patches and invalidating stale checks.
- `REVIEWING` — Independent Reviewer checking patch scope, security, and non-stale evidence.
- `WAITING_FOR_APPROVAL` — Execution paused awaiting human consent for Level 3–5 gated action.
- `PAUSED` — Execution paused manually or because a conservative budget threshold was reached.
- `COMPLETED` — All tasks, independent verification checks, and review gates passed.
- `COMPLETED_WITH_WARNINGS` — Core work completed on disk, with documented non-fatal warnings or partial checks.
- `BLOCKED` — Halted due to missing AI credentials, denied approval, or unmet external prerequisite (never faked as success).
- `FAILED` — Terminal unrecoverable error or exhausted repair budget.
- `CANCELLED` — Explicitly cancelled by user or client abort signal.

## 2. Legal State Transitions

- `CREATED` → `CONTEXT_BUILDING`, `BLOCKED`, `FAILED`, `CANCELLED`
- `CONTEXT_BUILDING` → `PLANNING`, `BLOCKED`, `FAILED`, `CANCELLED`
- `PLANNING` → `PLAN_REVIEW`, `READY`, `BLOCKED`, `FAILED`, `CANCELLED`
- `PLAN_REVIEW` → `READY`, `WAITING_FOR_APPROVAL`, `PAUSED`, `BLOCKED`, `CANCELLED`
- `READY` → `SCHEDULING`, `PAUSED`, `CANCELLED`
- `SCHEDULING` → `EXECUTING`, `WAITING_FOR_APPROVAL`, `VERIFYING`, `PAUSED`, `COMPLETED_WITH_WARNINGS`, `FAILED`, `CANCELLED`
- `EXECUTING` → `OBSERVING`, `WAITING_FOR_APPROVAL`, `PAUSED`, `FAILED`, `CANCELLED`
- `OBSERVING` → `SCHEDULING`, `VERIFYING`, `DIAGNOSING`, `FAILED`, `CANCELLED`
- `VERIFYING` → `REVIEWING`, `DIAGNOSING`, `COMPLETED`, `COMPLETED_WITH_WARNINGS`, `FAILED`, `CANCELLED`
- `DIAGNOSING` → `REPAIRING`, `BLOCKED`, `FAILED`, `PAUSED`, `CANCELLED`
- `REPAIRING` → `OBSERVING`, `VERIFYING`, `FAILED`, `PAUSED`, `CANCELLED`
- `REVIEWING` → `COMPLETED`, `COMPLETED_WITH_WARNINGS`, `DIAGNOSING`, `BLOCKED`, `FAILED`, `CANCELLED`
- `WAITING_FOR_APPROVAL` → `READY`, `SCHEDULING`, `EXECUTING`, `BLOCKED`, `CANCELLED`, `FAILED`
- `PAUSED` → `SCHEDULING`, `READY`, `CANCELLED`, `FAILED`
- Terminal states (`COMPLETED`, `COMPLETED_WITH_WARNINGS`, `BLOCKED`, `FAILED`, `CANCELLED`) → no automatic exit transitions (retry starts a new run or explicit resume clone).

Illegal transitions throw `InvalidLoopTransitionError` and are never written to storage.

## 3. Hard Stop Conditions

1. `usedIterations >= maxIterations` → transition to `PAUSED` with `stopReason`.
2. `usedTokens >= maxTokens` or elapsed time `>= maxExecutionMs` → transition to `PAUSED`.
3. `usedToolCalls >= maxToolCalls` → transition to `PAUSED`.
4. `repeatedIdenticalFailureCount >= maxRepeatedIdenticalFailures` (default `3`) → transition to `FAILED` (stops retry loop).
5. `zeroDiffConsecutiveTurns >= maxZeroDiffTurns` (default `3`) → transition to `BLOCKED` or `FAILED`.
6. No configured AI credentials / Ollama unavailable → immediate `BLOCKED` with actionable setup guidance.

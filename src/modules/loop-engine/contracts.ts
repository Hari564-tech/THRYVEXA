import type { LoopBudgetConfig, LoopContract, LoopType, TriggerSource } from "./types.ts";

export const DEFAULT_CONSERVATIVE_BUDGETS: LoopBudgetConfig = {
  maxIterations: 24,
  maxRepairAttemptsPerTask: 3,
  maxTaskCount: 10,
  maxParallelAgents: 3,
  maxExecutionMs: 300_000,
  maxTokens: 180_000,
  maxToolCalls: 48,
  maxCommandOutputChars: 12_000,
  maxRepeatedIdenticalFailures: 3,
  maxZeroDiffTurns: 3,
};

export const LOOP_CONTRACTS: Record<LoopType, LoopContract> = {
  project_understanding: {
    loopType: "project_understanding",
    title: "Project Understanding Loop",
    description: "Inspect repository layout, map architecture, entry points, dependencies, and test scripts.",
    allowedTriggers: ["user_objective", "resume_request"],
    contextProjection: ["tree", "manifests", "entry_points", "git_status"],
    maxAuthorityLevel: 1,
    defaultVerifiers: ["files"],
    stopConditionSummary: "Architecture map stored or read-only inspection budget reached.",
    writeBackRule: "Persist context snapshot and architecture memory without modifying source files.",
    defaultBudgets: { ...DEFAULT_CONSERVATIVE_BUDGETS, maxIterations: 8, maxToolCalls: 16 },
  },
  feature_development: {
    loopType: "feature_development",
    title: "Feature Development Loop",
    description: "Plan, decompose into dependency-locked tasks, write files on disk, verify, review, and deliver.",
    allowedTriggers: ["user_objective", "selected_issue", "resume_request"],
    contextProjection: ["tree", "manifests", "relevant_sources", "tests", "git_status"],
    maxAuthorityLevel: 3,
    defaultVerifiers: ["files", "typecheck", "test", "build", "security"],
    stopConditionSummary: "Acceptance criteria verified independently or bounded failure/approval state reached.",
    writeBackRule: "Persist atomic disk writes, ChangeSets, verification evidence, review verdict, and delivery report.",
    defaultBudgets: { ...DEFAULT_CONSERVATIVE_BUDGETS },
  },
  bug_fix: {
    loopType: "bug_fix",
    title: "Bug Fix Loop",
    description: "Reproduce defect, collect logs, localize root cause, patch minimally, and run regression verification.",
    allowedTriggers: ["user_objective", "selected_issue", "failed_test", "resume_request"],
    contextProjection: ["error_diagnostics", "relevant_sources", "tests", "git_diff"],
    maxAuthorityLevel: 3,
    defaultVerifiers: ["files", "typecheck", "test", "security"],
    stopConditionSummary: "Reproduction check passes after patch cleanly or repair budget exhausted.",
    writeBackRule: "Persist minimal diff, regression verification evidence, and delivery report.",
    defaultBudgets: { ...DEFAULT_CONSERVATIVE_BUDGETS, maxIterations: 18 },
  },
  test_repair: {
    loopType: "test_repair",
    title: "Test Repair Loop",
    description: "Execute failing test suite, group root causes, fix underlying implementation, and rerun checks.",
    allowedTriggers: ["failed_test", "user_objective", "resume_request"],
    contextProjection: ["test_output", "tests", "target_modules"],
    maxAuthorityLevel: 3,
    defaultVerifiers: ["files", "test", "typecheck"],
    stopConditionSummary: "All targeted tests pass cleanly without weakening assertions or retry limit reached.",
    writeBackRule: "Persist source/test patches only when justified plus fresh test exit code evidence.",
    defaultBudgets: { ...DEFAULT_CONSERVATIVE_BUDGETS, maxIterations: 15 },
  },
  build_repair: {
    loopType: "build_repair",
    title: "Build Repair Loop",
    description: "Run compiler/bundler build, capture diagnostics, map root cause errors, patch, and rebuild.",
    allowedTriggers: ["build_failure", "user_objective", "resume_request"],
    contextProjection: ["build_config", "typecheck_diagnostics", "target_modules"],
    maxAuthorityLevel: 3,
    defaultVerifiers: ["files", "typecheck", "build"],
    stopConditionSummary: "Clean zero-error compiler and production build achieved or retry limit reached.",
    writeBackRule: "Persist compiler fixes and verified build exit evidence.",
    defaultBudgets: { ...DEFAULT_CONSERVATIVE_BUDGETS, maxIterations: 15 },
  },
  ui_engineering: {
    loopType: "ui_engineering",
    title: "UI Engineering Loop",
    description: "Implement responsive accessible interfaces, verify via Chromium Playwright QA and screenshots.",
    allowedTriggers: ["user_objective", "selected_issue", "resume_request"],
    contextProjection: ["styles", "components", "routes", "preview_assets"],
    maxAuthorityLevel: 3,
    defaultVerifiers: ["files", "typecheck", "browser_qa", "security"],
    stopConditionSummary: "Playwright QA confirms zero console/layout errors or visual fix budget exhausted.",
    writeBackRule: "Persist UI files, Playwright QA evidence, and review verdict.",
    defaultBudgets: { ...DEFAULT_CONSERVATIVE_BUDGETS, maxIterations: 20 },
  },
  code_review: {
    loopType: "code_review",
    title: "Code Review Loop",
    description: "Inspect Git diff, static checks, security risks, and test evidence to issue a formal review verdict.",
    allowedTriggers: ["user_objective", "review_finding", "resume_request"],
    contextProjection: ["git_diff", "changed_files", "tests"],
    maxAuthorityLevel: 1,
    defaultVerifiers: ["security", "typecheck"],
    stopConditionSummary: "Independent review findings and approved/rejected verdict persisted.",
    writeBackRule: "Persist review record cleanly without mutating working tree.",
    defaultBudgets: { ...DEFAULT_CONSERVATIVE_BUDGETS, maxIterations: 6, maxToolCalls: 16 },
  },
  dependency_migration: {
    loopType: "dependency_migration",
    title: "Dependency Migration Loop",
    description: "Plan dependency upgrade, isolate changes, validate compatibility with human approval on installs.",
    allowedTriggers: ["user_objective", "resume_request"],
    contextProjection: ["manifests", "lockfile_summary", "usages"],
    maxAuthorityLevel: 5,
    defaultVerifiers: ["files", "typecheck", "test", "build"],
    stopConditionSummary: "Compatibility verified after upgrade or safely rolled back.",
    writeBackRule: "Persist migration diffs and pre/post build evidence.",
    defaultBudgets: { ...DEFAULT_CONSERVATIVE_BUDGETS, maxIterations: 14 },
  },
  security_remediation: {
    loopType: "security_remediation",
    title: "Security Remediation Loop",
    description: "Scan findings, validate exploit surface, apply security hardening, retest, and document.",
    allowedTriggers: ["review_finding", "user_objective", "resume_request"],
    contextProjection: ["security_paths", "auth_handlers", "validation_layers"],
    maxAuthorityLevel: 3,
    defaultVerifiers: ["files", "security", "typecheck", "test"],
    stopConditionSummary: "Security finding eliminated and verified with zero regressions.",
    writeBackRule: "Persist hardened patches, security scan pass, and audit entry.",
    defaultBudgets: { ...DEFAULT_CONSERVATIVE_BUDGETS, maxIterations: 16 },
  },
  release_engineering: {
    loopType: "release_engineering",
    title: "Release Engineering Loop",
    description: "Run preflight checks, full build, verification suite, checksums, and pause before release approval.",
    allowedTriggers: ["user_objective", "resume_request"],
    contextProjection: ["manifests", "release_configs", "git_status"],
    maxAuthorityLevel: 5,
    defaultVerifiers: ["typecheck", "lint", "test", "build", "security"],
    stopConditionSummary: "All release checks pass and explicit Level 5 release approval granted or denied.",
    writeBackRule: "Persist verification matrix and release readiness artifact.",
    defaultBudgets: { ...DEFAULT_CONSERVATIVE_BUDGETS, maxIterations: 10 },
  },
  continuous_maintenance: {
    loopType: "continuous_maintenance",
    title: "Continuous Maintenance Loop",
    description: "Opt-in maintenance verification of tests, dependencies, and build health (never runs by default).",
    allowedTriggers: ["scheduled_check", "user_objective"],
    contextProjection: ["manifests", "tests", "security_paths"],
    maxAuthorityLevel: 1,
    defaultVerifiers: ["typecheck", "test", "security"],
    stopConditionSummary: "Health snapshot recorded; escalates any regression without silent auto-mutation.",
    writeBackRule: "Persist verification snapshot cleanly.",
    defaultBudgets: { ...DEFAULT_CONSERVATIVE_BUDGETS, maxIterations: 6, maxToolCalls: 12 },
    requiresExplicitEnable: true,
  },
};

export function getLoopContract(loopType: LoopType): LoopContract {
  return LOOP_CONTRACTS[loopType] ?? LOOP_CONTRACTS.feature_development;
}

export function classifyLoopType(instruction: string, triggerSource: TriggerSource = "user_objective"): LoopType {
  if (triggerSource === "build_failure") return "build_repair";
  if (triggerSource === "failed_test") return "test_repair";
  if (triggerSource === "review_finding") return "code_review";
  if (triggerSource === "scheduled_check") return "continuous_maintenance";

  const lower = instruction.toLowerCase();
  if (/\b(understand|map architecture|explain repo|inspect repository|summarize codebase)\b/.test(lower)) {
    return "project_understanding";
  }
  if (/\b(release|installer|package app|checksum|publish release)\b/.test(lower)) {
    return "release_engineering";
  }
  if (/\b(security|vulnerability|xss|sql injection|csrf|audit auth|secret)\b/.test(lower)) {
    return "security_remediation";
  }
  if (/\b(upgrade dependency|migrate package|bump version|dependency migration)\b/.test(lower)) {
    return "dependency_migration";
  }
  if (/\b(fix\s+(?:\w+\s+)*build|compile\s+error|tsc\s+error|build\s+failing|syntax\s+error)\b/.test(lower)) {
    return "build_repair";
  }
  if (/\b(fix\s+(?:\w+\s+)*tests?|failing\s+(?:\w+\s+)*tests?|repair\s+(?:\w+\s+)*tests?|unit\s+test\s+failure)\b/.test(lower)) {
    return "test_repair";
  }
  if (/\b(review|code review|pr audit|diff review)\b/.test(lower)) {
    return "code_review";
  }
  if (/\b(fix bug|bug|broken|crash|defect|error when)\b/.test(lower)) {
    return "bug_fix";
  }
  if (/\b(ui|responsive|landing page|dashboard|css|tailwind|html|component|todo app|web app)\b/.test(lower)) {
    return "ui_engineering";
  }
  return "feature_development";
}

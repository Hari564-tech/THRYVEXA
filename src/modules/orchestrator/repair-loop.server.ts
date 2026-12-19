import { z } from "zod";
import { findSpecializedAgent } from "../agents/catalog.ts";
import { readWorkspaceFile } from "../file-system/workspace-reader.server.ts";
import {
  patchWorkspaceFileMutation,
  rollbackChangeSet,
  writeWorkspaceFileMutation,
  type ChangeSetRecord,
} from "../file-system/workspace-writer.server.ts";
import { executeGatewayCompletion, type GatewayKeys } from "../model-gateway/executor.server.ts";
import type { RoutingMode } from "../model-gateway/types.ts";
import { retrieveScopedContext, saveProjectMemory } from "../project-context/context.server.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import { redactSecrets } from "../security/redact.ts";
import type { RunnerResult } from "../terminal/runner.server.ts";
import {
  runProjectVerification,
  type ProjectCheckKind,
  type ProjectVerificationReport,
} from "../verifier/project-verifier.server.ts";
import { recordAgentModelUsage } from "./runs.server.ts";

export const MAX_REPAIR_ITERATIONS = 3;

export const RepairPatchProposalSchema = z.object({
  diagnosis: z.string().min(1).max(600),
  path: z.string().min(1).max(260),
  search: z.string().optional().default(""),
  replace: z.string().min(1),
});

export const ReviewVerdictSchema = z.object({
  approved: z.boolean(),
  criticalIssues: z.array(z.string().min(1)).max(15).default([]),
  summary: z.string().min(1).max(600),
});

export interface RepairIterationRecord {
  iteration: number;
  failureSummary: string;
  diagnosis: string;
  targetPath: string | null;
  changeSetId: string | null;
  unifiedDiff: string | null;
  verifyOk: boolean;
  verifyOutput: string;
  rolledBack?: boolean;
}

export interface AutoRepairReport {
  ok: boolean;
  repaired: boolean;
  alreadyPassing: boolean;
  blockedByReview: boolean;
  command: string;
  iterations: RepairIterationRecord[];
  reviewVerdict: { approved: boolean; criticalIssues: string[]; summary: string } | null;
  changeSetIds: string[];
  rollbackAvailable: boolean;
  summary: string;
  verificationReport?: ProjectVerificationReport | null;
  totalTokens: number;
  totalCostUsd: number;
}

export interface RunRepairLoopOptions {
  userId: string;
  projectId: string;
  workspaceRoot: string;
  command?: string;
  checks?: ProjectCheckKind[];
  useProjectVerifier?: boolean;
  targetFile?: string;
  approved?: boolean;
  routingMode?: RoutingMode;
  preferredModelId?: string;
  maxIterations?: number;
  keys: GatewayKeys;
  sqlOverride?: SqlClient;
  fetchImpl?: typeof fetch;
  verifyFn?: () => Promise<RunnerResult>;
}

function parseJsonFromLlm<T>(raw: string, schema: z.ZodType<T>): T | null {
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    const result = schema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function summarizeVerifyFailure(res: RunnerResult): string {
  const firstDiag = res.diagnostics[0];
  if (firstDiag) {
    return `${firstDiag.file}:${firstDiag.line}: ${firstDiag.message}`;
  }
  const combined = `${res.stderr}\n${res.stdout}`.trim();
  return redactSecrets(combined.slice(0, 600)) || `Exit code ${res.exitCode ?? "unknown"}`;
}

function reportToRunnerResult(
  report: ProjectVerificationReport,
): RunnerResult {
  const nonSkipped = report.checks.filter((c) => !c.skipped);
  const failed = report.failedChecks;
  const stdout = nonSkipped
    .map((c) => `[${c.kind.toUpperCase()} ${c.status.toUpperCase()}] ${c.summary}\n${c.stdout}`)
    .filter(Boolean)
    .join("\n")
    .slice(0, 8000);
  const stderr = failed
    .map((c) => `[${c.kind.toUpperCase()} FAILED] ${c.summary}\n${c.stderr}`)
    .filter(Boolean)
    .join("\n")
    .slice(0, 8000);
  return {
    ok: report.ok,
    exitCode: report.ok ? 0 : (failed[0]?.exitCode ?? 1),
    timedOut: false,
    durationMs: report.durationMs,
    tier: "workspace_build_test",
    stdout,
    stderr,
    diagnostics: report.diagnostics.map((d) => ({
      severity: d.severity,
      file: d.file,
      line: d.line,
      column: d.column,
      message: d.message,
      source: d.source,
    })),
  };
}

export async function runSelfCorrectionRepairLoop(
  options: RunRepairLoopOptions,
): Promise<AutoRepairReport> {
  const rawCommand = options.command?.trim() || "";
  const useFullVerifier =
    options.useProjectVerifier === true ||
    !rawCommand ||
    rawCommand === "verify" ||
    rawCommand === "all";
  const command = rawCommand || "project-verifier (typecheck/lint/test/build/security)";
  const maxIterations = Math.min(MAX_REPAIR_ITERATIONS, Math.max(1, options.maxIterations ?? MAX_REPAIR_ITERATIONS));
  const iterations: RepairIterationRecord[] = [];
  const appliedChangeSets: ChangeSetRecord[] = [];
  let totalTokens = 0;
  let totalCostUsd = 0;
  const runVerify = async (): Promise<{ runner: RunnerResult; report: ProjectVerificationReport | null }> => {
    if (options.verifyFn) return { runner: await options.verifyFn(), report: null };

    if (useFullVerifier) {
      const report = await runProjectVerification(options.workspaceRoot, {
        checks: options.checks ?? ["typecheck", "lint", "test", "build", "security"],
        approved: Boolean(options.approved),
        timeoutMs: 45_000,
      });
      return { runner: reportToRunnerResult(report), report };
    }

    const lower = rawCommand.toLowerCase();
    const mappedCheck: Exclude<ProjectCheckKind, "security"> = lower.includes("lint")
      ? "lint"
      : lower.includes("build")
        ? "build"
        : lower.includes("test")
          ? "test"
          : "typecheck";
    const checks: ProjectCheckKind[] = options.checks ?? [mappedCheck, "security"];
    const report = await runProjectVerification(options.workspaceRoot, {
      checks,
      explicitCommands: { [mappedCheck]: rawCommand },
      approved: Boolean(options.approved),
      timeoutMs: 45_000,
    });
    return { runner: reportToRunnerResult(report), report };
  };

  let verifyOutcome = await runVerify();
  let verifyResult = verifyOutcome.runner;
  let lastVerificationReport: ProjectVerificationReport | null = verifyOutcome.report;
  if (verifyResult.ok) {
    return {
      ok: true,
      repaired: true,
      alreadyPassing: true,
      blockedByReview: false,
      command,
      iterations: [],
      reviewVerdict: null,
      changeSetIds: [],
      rollbackAvailable: false,
      verificationReport: lastVerificationReport,
      summary: lastVerificationReport
        ? lastVerificationReport.summary
        : `Verification "${command}" is already passing cleanly.`,
      totalTokens: 0,
      totalCostUsd: 0,
    };
  }

  const debuggerSpec = findSpecializedAgent("debugger");
  const reviewSpec = findSpecializedAgent("code-review");

  for (let iter = 1; iter <= maxIterations; iter += 1) {
    const failureSummary = summarizeVerifyFailure(verifyResult);
    const candidatePath =
      verifyResult.diagnostics[0]?.file?.trim() || options.targetFile?.trim() || "";

    let fileSnippet = "";
    if (candidatePath) {
      try {
        const read = readWorkspaceFile(options.workspaceRoot, candidatePath);
        fileSnippet = `Current content of [${read.path}] (${read.language}):\n\`\`\`${read.language}\n${read.content.slice(0, 6500)}\n\`\`\``;
      } catch {
        fileSnippet = `Could not read candidate file "${candidatePath}" directly.`;
      }
    }

    const scoped = await retrieveScopedContext({
      userId: options.userId,
      projectId: options.projectId,
      query: `${command} ${failureSummary} ${candidatePath}`,
      agentScopes: ["test_and_errors", "files_and_symbols"],
      maxChars: 2400,
      sqlOverride: options.sqlOverride,
    }).catch(() => ({ contextBlock: "", memoryCount: 0, fileMatches: 0 }));

    const debugStarted = Date.now();
    const debugRes = await executeGatewayCompletion({
      mode: options.routingMode ?? "smart",
      preferredModelId: options.preferredModelId,
      taskComplexity: "high",
      keys: options.keys,
      fetchImpl: options.fetchImpl,
      temperature: 0.15,
      maxTokens: 1600,
      messages: [
        {
          role: "system",
          content: `${debuggerSpec?.systemPrompt ?? "You are NEXUS Debugger Agent."}\nReturn ONLY valid JSON matching {"diagnosis": string, "path": string, "search": string, "replace": string}. Make the smallest safe edit to fix the verification failure.`,
        },
        {
          role: "user",
          content: [
            `Verification command failed: ${command}`,
            `Iteration ${iter}/${maxIterations}`,
            `Observed failure output:\n${redactSecrets(`${verifyResult.stderr}\n${verifyResult.stdout}`).slice(0, 2600)}`,
            fileSnippet,
            scoped.contextBlock,
            "Provide an exact `search` substring present in the file and the minimal `replace` string.",
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      ],
    });

    totalTokens += debugRes.promptTokens + debugRes.completionTokens;
    totalCostUsd += debugRes.estimatedCostUsd;
    if (debugRes.promptTokens + debugRes.completionTokens > 0) {
      await recordAgentModelUsage(
        {
          userId: options.userId,
          projectId: options.projectId,
          runId: null,
          provider: debugRes.provider,
          modelId: debugRes.model,
          promptTokens: debugRes.promptTokens,
          completionTokens: debugRes.completionTokens,
          estimatedCostUsd: debugRes.estimatedCostUsd,
          latencyMs: Date.now() - debugStarted,
        },
        options.sqlOverride,
      ).catch(() => {});
    }

    if (!debugRes.ok) {
      iterations.push({
        iteration: iter,
        failureSummary,
        diagnosis: redactSecrets(debugRes.error || "Debugger model invocation failed."),
        targetPath: candidatePath || null,
        changeSetId: null,
        unifiedDiff: null,
        verifyOk: false,
        verifyOutput: redactSecrets(`${verifyResult.stderr}\n${verifyResult.stdout}`).slice(0, 400),
      });
      break;
    }

    const proposal = parseJsonFromLlm(debugRes.text, RepairPatchProposalSchema);
    if (!proposal) {
      iterations.push({
        iteration: iter,
        failureSummary,
        diagnosis: "Debugger returned unparseable patch proposal JSON.",
        targetPath: candidatePath || null,
        changeSetId: null,
        unifiedDiff: null,
        verifyOk: false,
        verifyOutput: redactSecrets(debugRes.text).slice(0, 300),
      });
      continue;
    }

    let changeSet: ChangeSetRecord;
    try {
      if (proposal.search) {
        const patched = await patchWorkspaceFileMutation({
          userId: options.userId,
          projectId: options.projectId,
          workspaceRoot: options.workspaceRoot,
          path: proposal.path,
          search: proposal.search,
          replace: proposal.replace,
          agentId: "debugger",
          sqlOverride: options.sqlOverride,
        });
        changeSet = patched.changeSet;
      } else {
        const written = await writeWorkspaceFileMutation({
          userId: options.userId,
          projectId: options.projectId,
          workspaceRoot: options.workspaceRoot,
          path: proposal.path,
          content: proposal.replace,
          mode: "write",
          agentId: "debugger",
          sqlOverride: options.sqlOverride,
        });
        changeSet = written.changeSet;
      }
      appliedChangeSets.push(changeSet);
    } catch (err) {
      iterations.push({
        iteration: iter,
        failureSummary,
        diagnosis: `${proposal.diagnosis} (Patch failed: ${redactSecrets(err instanceof Error ? err.message : "unknown")})`,
        targetPath: proposal.path,
        changeSetId: null,
        unifiedDiff: null,
        verifyOk: false,
        verifyOutput: failureSummary,
      });
      continue;
    }

    verifyOutcome = await runVerify();
    verifyResult = verifyOutcome.runner;
    lastVerificationReport = verifyOutcome.report;
    iterations.push({
      iteration: iter,
      failureSummary,
      diagnosis: redactSecrets(proposal.diagnosis),
      targetPath: proposal.path,
      changeSetId: changeSet.id,
      unifiedDiff: changeSet.diffs[0]?.unifiedDiff ?? null,
      verifyOk: verifyResult.ok,
      verifyOutput: redactSecrets(`${verifyResult.stdout}\n${verifyResult.stderr}`).slice(0, 600),
    });

    if (verifyResult.ok) break;
  }

  let reviewVerdict: { approved: boolean; criticalIssues: string[]; summary: string } | null = null;
  let blockedByReview = false;

  if (verifyResult.ok && appliedChangeSets.length > 0) {
    const combinedDiffs = appliedChangeSets
      .flatMap((cs) => cs.diffs.map((d) => d.unifiedDiff))
      .join("\n\n")
      .slice(0, 5000);

    const reviewStarted = Date.now();
    const reviewRes = await executeGatewayCompletion({
      mode: options.routingMode ?? "smart",
      preferredModelId: options.preferredModelId,
      taskComplexity: "high",
      keys: options.keys,
      fetchImpl: options.fetchImpl,
      temperature: 0.1,
      maxTokens: 900,
      messages: [
        {
          role: "system",
          content: `${reviewSpec?.systemPrompt ?? "You are an independent Security & Code Review gate."}\nInspect the diff independently for vulnerabilities, injection, secret leaks, or regressions. Return ONLY valid JSON matching {"approved": boolean, "criticalIssues": string[], "summary": string}. Set approved=false and populate criticalIssues if any serious security or correctness issue is present.`,
        },
        {
          role: "user",
          content: `Verification command "${command}" passed after patches. Audit this unified diff:\n\n${combinedDiffs}`,
        },
      ],
    });

    totalTokens += reviewRes.promptTokens + reviewRes.completionTokens;
    totalCostUsd += reviewRes.estimatedCostUsd;
    if (reviewRes.promptTokens + reviewRes.completionTokens > 0) {
      await recordAgentModelUsage(
        {
          userId: options.userId,
          projectId: options.projectId,
          runId: null,
          provider: reviewRes.provider,
          modelId: reviewRes.model,
          promptTokens: reviewRes.promptTokens,
          completionTokens: reviewRes.completionTokens,
          estimatedCostUsd: reviewRes.estimatedCostUsd,
          latencyMs: Date.now() - reviewStarted,
        },
        options.sqlOverride,
      ).catch(() => {});
    }

    if (reviewRes.ok) {
      const parsed = parseJsonFromLlm(reviewRes.text, ReviewVerdictSchema);
      if (parsed) {
        reviewVerdict = parsed;
      } else {
        reviewVerdict = {
          approved: false,
          criticalIssues: ["Independent reviewer response could not be parsed cleanly."],
          summary: redactSecrets(reviewRes.text).slice(0, 300),
        };
      }
    } else {
      reviewVerdict = {
        approved: false,
        criticalIssues: [redactSecrets(reviewRes.error || "Independent review model failed.")],
        summary: "Review verdict unavailable; manual verification required.",
      };
    }

    if (!reviewVerdict.approved || reviewVerdict.criticalIssues.length > 0) {
      blockedByReview = true;
      for (const cs of [...appliedChangeSets].reverse()) {
        await rollbackChangeSet(
          options.userId,
          options.projectId,
          cs.id,
          options.workspaceRoot,
          options.sqlOverride,
        ).catch(() => null);
      }
      for (const it of iterations) {
        if (it.changeSetId) it.rolledBack = true;
      }
    } else {
      const last = iterations[iterations.length - 1];
      await saveProjectMemory(
        options.userId,
        options.projectId,
        {
          scope: "defect",
          title: `Auto-repaired: ${command}`.slice(0, 120),
          content: `Diagnosis: ${last?.diagnosis ?? "Verified patch"} | Diffs: ${appliedChangeSets.length} change sets | Review: ${reviewVerdict.summary}`,
        },
        options.sqlOverride,
      ).catch(() => null);
    }
  }

  const repaired = verifyResult.ok && !blockedByReview;
  const changeSetIds = appliedChangeSets.map((c) => c.id);
  const summary = blockedByReview
    ? `Blocked by independent Security/Code Review and rolled back ${appliedChangeSets.length} patch(es): ${reviewVerdict?.criticalIssues.join("; ") || reviewVerdict?.summary}`
    : repaired
      ? `Self-correction succeeded in ${iterations.length} iteration(s); "${command}" verified passing and approved by independent review.`
      : `Self-correction did not pass "${command}" within ${iterations.length} iteration(s); ${changeSetIds.length} rollback snapshot(s) retained.`;

  return {
    ok: true,
    repaired,
    alreadyPassing: false,
    blockedByReview,
    command,
    iterations,
    reviewVerdict,
    changeSetIds,
    rollbackAvailable: changeSetIds.length > 0 && !blockedByReview,
    verificationReport: lastVerificationReport,
    summary,
    totalTokens,
    totalCostUsd,
  };
}

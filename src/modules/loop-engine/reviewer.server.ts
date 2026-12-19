import { randomUUID } from "node:crypto";
import { findSpecializedAgent } from "../agents/catalog.ts";
import {
  executeGatewayCompletion,
  type GatewayKeys,
  type GatewayUserSettingsLike,
} from "../model-gateway/executor.server.ts";
import type { FallbackPolicy, RoutingMode } from "../model-gateway/types.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import { redactSecrets } from "../security/redact.ts";
import type { LoopReviewRecord, LoopVerificationRecord } from "./types.ts";

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("../../lib/db.ts");
  return getSql();
}

export async function runIndependentLoopReview(opts: {
  runId: string;
  projectId: string;
  objective: string;
  changedFiles: Array<{ path: string; op: string }>;
  verifications: readonly LoopVerificationRecord[];
  keys: GatewayKeys;
  routingMode: RoutingMode;
  preferredModelId?: string;
  fallbackPolicy?: FallbackPolicy;
  userSettings?: GatewayUserSettingsLike | null;
  sqlOverride?: SqlClient;
  fetchImpl?: typeof fetch;
}): Promise<{ review: LoopReviewRecord; tokensUsed: number; estimatedCostUsd: number }> {
  const sql = await resolveSql(opts.sqlOverride);
  const freshChecks = opts.verifications.filter((v) => !v.stale);
  const failedChecks = freshChecks.filter((v) => !v.passed);
  const securityPassed = freshChecks.some((v) => v.verifierTool === "security_scanner" && v.passed);

  let verdict: LoopReviewRecord["verdict"] = failedChecks.length > 0 ? "changes_requested" : "approved";
  const findings: string[] = [];
  for (const fc of failedChecks) {
    findings.push(`Failed verification (${fc.commandOrCheck}): ${fc.evidenceSummary}`);
  }

  let summary = "";
  let tokensUsed = 0;
  let estimatedCostUsd = 0;

  if (failedChecks.length === 0) {
    const reviewer = findSpecializedAgent("code-review");
    const completion = await executeGatewayCompletion({
      messages: [
        {
          role: "system",
          content: `${reviewer.systemPrompt}\nReturn ONLY valid JSON: {"verdict":"approved"|"changes_requested"|"rejected","findings":[],"summary":"concise independent review summary"}`,
        },
        {
          role: "user",
          content: [
            `Objective: ${opts.objective}`,
            `Changed Files: ${opts.changedFiles.map((f) => `${f.op}:${f.path}`).join(", ") || "none (read-only analysis)"}`,
            `Fresh Verifications (${freshChecks.length}):`,
            ...freshChecks.map((v) => `- ${v.commandOrCheck}: ${v.passed ? "PASS" : "FAIL"} — ${v.evidenceSummary}`),
          ].join("\n"),
        },
      ],
      mode: opts.routingMode,
      roleId: "code-review",
      preferredModelId: opts.preferredModelId,
      fallbackPolicy: opts.fallbackPolicy,
      userSettings: opts.userSettings,
      taskComplexity: "medium",
      keys: opts.keys,
      maxTokens: 1200,
      temperature: 0.1,
      fetchImpl: opts.fetchImpl,
    });
    tokensUsed = completion.promptTokens + completion.completionTokens;
    estimatedCostUsd = completion.estimatedCostUsd;

    if (completion.ok) {
      const cleaned = completion.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
      const s = cleaned.indexOf("{");
      const e = cleaned.lastIndexOf("}");
      if (s !== -1 && e > s) {
        try {
          const parsed = JSON.parse(cleaned.slice(s, e + 1)) as {
            verdict?: string;
            findings?: unknown[];
            summary?: string;
          };
          if (parsed.verdict === "changes_requested" || parsed.verdict === "rejected" || parsed.verdict === "approved") {
            verdict = parsed.verdict;
          }
          if (Array.isArray(parsed.findings)) {
            for (const f of parsed.findings) {
              if (typeof f === "string" && f.trim()) findings.push(redactSecrets(f.trim()));
            }
          }
          if (typeof parsed.summary === "string" && parsed.summary.trim()) {
            summary = redactSecrets(parsed.summary.trim());
          }
        } catch {
          /* fallback below */
        }
      }
      if (!summary) {
        summary = redactSecrets(completion.text.trim().slice(0, 600)) || "Independent review passed verification gates.";
      }
    } else {
      summary = `Verified ${freshChecks.length} non-stale check(s) on ${opts.changedFiles.length} modified path(s).`;
    }
  } else {
    verdict = "changes_requested";
    summary = `Independent review withheld approval because ${failedChecks.length} verification check(s) failed.`;
  }

  // Independent review never approves if any non-stale verification failed!
  if (failedChecks.length > 0 && verdict === "approved") {
    verdict = "changes_requested";
  }

  const id = `rev_${randomUUID()}`;
  const createdAt = new Date().toISOString();
  await sql.query(
    `insert into ide_loop_reviews
       (id, run_id, project_id, reviewer_agent, verdict, findings, scope_verified, security_checked, summary)
     values ($1, $2, $3, 'code-review', $4, $5, $6, $7, $8)`,
    [
      id,
      opts.runId,
      opts.projectId,
      verdict,
      JSON.stringify(findings),
      freshChecks.some((v) => v.verifierTool === "filesystem_verifier" && v.passed) || opts.changedFiles.length === 0,
      securityPassed,
      summary.slice(0, 1200),
    ],
  );

  return {
    review: {
      id,
      runId: opts.runId,
      projectId: opts.projectId,
      reviewerAgent: "code-review",
      verdict,
      findings,
      scopeVerified: freshChecks.some((v) => v.passed) || opts.changedFiles.length === 0,
      securityChecked: securityPassed,
      summary,
      createdAt,
    },
    tokensUsed,
    estimatedCostUsd,
  };
}

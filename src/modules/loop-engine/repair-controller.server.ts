import { z } from "zod";
import { findSpecializedAgent } from "../agents/catalog.ts";
import { readWorkspaceFile } from "../file-system/workspace-reader.server.ts";
import { executeGatewayCompletion, type GatewayKeys } from "../model-gateway/executor.server.ts";
import type { RoutingMode } from "../model-gateway/types.ts";
import type { SqlClient } from "../projects/projects.server.ts";
import { redactSecrets } from "../security/redact.ts";
import { executeAciTool } from "./tool-gateway.server.ts";
import type { LoopVerificationRecord } from "./types.ts";

export type FailureCategory =
  | "syntax_or_type"
  | "test_failure"
  | "build_error"
  | "missing_file"
  | "security_finding"
  | "environment_or_dependency"
  | "permission_or_blocked";

const RepairProposalSchema = z.object({
  diagnosis: z.string().min(1).max(600),
  rootCauseCategory: z.string().optional(),
  patches: z
    .array(
      z.object({
        path: z.string().min(1).max(260),
        action: z.enum(["patch", "create"]).default("patch"),
        search: z.string().optional().default(""),
        replace: z.string().min(1),
      }),
    )
    .min(1)
    .max(5),
});

export function classifyFailureCategory(failedChecks: readonly LoopVerificationRecord[]): FailureCategory {
  const joined = failedChecks.map((c) => `${c.verifierTool} ${c.evidenceSummary}`).join(" ").toLowerCase();
  if (joined.includes("security") || joined.includes("secret") || joined.includes("eval")) {
    return "security_finding";
  }
  if (joined.includes("missing expected") || joined.includes("enoent")) return "missing_file";
  if (joined.includes("browser_missing") || joined.includes("not allowed") || joined.includes("approval required")) {
    return "permission_or_blocked";
  }
  if (joined.includes("command_typecheck") || joined.includes("ts(") || joined.includes("syntaxerror")) {
    return "syntax_or_type";
  }
  if (joined.includes("command_test") || joined.includes("assertionerror") || joined.includes("playwright")) {
    return "test_failure";
  }
  if (joined.includes("command_build")) return "build_error";
  return "environment_or_dependency";
}

function parseRepairJson(raw: string): z.infer<typeof RepairProposalSchema> | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const s = cleaned.indexOf("{");
  const e = cleaned.lastIndexOf("}");
  if (s === -1 || e <= s) return null;
  try {
    const parsed = RepairProposalSchema.safeParse(JSON.parse(cleaned.slice(s, e + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function runTargetedLoopRepair(opts: {
  runId: string;
  projectId: string;
  userId: string;
  workspaceRoot: string;
  failedChecks: readonly LoopVerificationRecord[];
  candidatePaths: readonly string[];
  keys: GatewayKeys;
  routingMode: RoutingMode;
  preferredModelId?: string;
  sqlOverride?: SqlClient;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  category: FailureCategory;
  diagnosis: string;
  appliedPaths: string[];
  tokensUsed: number;
  estimatedCostUsd: number;
  error?: string;
}> {
  const category = classifyFailureCategory(opts.failedChecks);
  if (category === "permission_or_blocked") {
    return {
      ok: false,
      category,
      diagnosis: "Execution blocked by security policy or missing runtime dependency.",
      appliedPaths: [],
      tokensUsed: 0,
      estimatedCostUsd: 0,
      error: opts.failedChecks[0]?.evidenceSummary,
    };
  }

  const debuggerAgent = findSpecializedAgent("debugger");
  const fileSnippets: string[] = [];
  for (const rel of opts.candidatePaths.slice(0, 5)) {
    try {
      const f = readWorkspaceFile(opts.workspaceRoot, rel);
      fileSnippets.push(`### ${f.path}\n\`\`\`${f.language}\n${f.content.slice(0, 4500)}\n\`\`\``);
    } catch {
      /* ignore missing */
    }
  }

  const errorBlock = opts.failedChecks
    .map((c) => `[${c.verifierTool}: ${c.commandOrCheck}]\n${c.evidenceSummary}`)
    .join("\n\n");

  const completion = await executeGatewayCompletion({
    messages: [
      {
        role: "system",
        content: [
          debuggerAgent.systemPrompt,
          "You are the THRYVEXA Repair Controller. Propose a minimal surgical fix preserving all unrelated functionality.",
          'Return ONLY valid JSON matching: {"diagnosis":"root cause","patches":[{"path":"relative/file.ts","action":"patch"|"create","search":"exact snippet for patch (empty if create)","replace":"fixed snippet or full file"}]}',
        ].join("\n\n"),
      },
      {
        role: "user",
        content: `Failure Category: ${category}\n\nVerification Failures:\n${errorBlock}\n\nAffected Files:\n${fileSnippets.join("\n\n") || "(none provided)"}`,
      },
    ],
    mode: opts.routingMode,
    preferredModelId: opts.preferredModelId,
    taskComplexity: "high",
    keys: opts.keys,
    maxTokens: 3200,
    temperature: 0.15,
    fetchImpl: opts.fetchImpl,
  });

  const tokensUsed = completion.promptTokens + completion.completionTokens;
  if (!completion.ok) {
    return {
      ok: false,
      category,
      diagnosis: "Repair model completion failed.",
      appliedPaths: [],
      tokensUsed,
      estimatedCostUsd: completion.estimatedCostUsd,
      error: redactSecrets(completion.error || "Repair completion error."),
    };
  }

  const parsed = parseRepairJson(completion.text);
  if (!parsed) {
    return {
      ok: false,
      category,
      diagnosis: "Repair agent returned non-parseable patch proposal.",
      appliedPaths: [],
      tokensUsed,
      estimatedCostUsd: completion.estimatedCostUsd,
      error: "Invalid JSON repair proposal.",
    };
  }

  const appliedPaths: string[] = [];
  for (const patch of parsed.patches) {
    const toolName = patch.action === "create" || !patch.search.trim() ? "create_file" : "apply_patch";
    const toolRes = await executeAciTool({
      runId: opts.runId,
      projectId: opts.projectId,
      userId: opts.userId,
      agentId: "debugger",
      workspaceRoot: opts.workspaceRoot,
      toolName,
      args:
        toolName === "create_file"
          ? { path: patch.path, content: patch.replace }
          : { path: patch.path, search: patch.search, replace: patch.replace },
      sqlOverride: opts.sqlOverride,
    });
    if (toolRes.ok && toolRes.changedPath) {
      appliedPaths.push(toolRes.changedPath);
    }
  }

  return {
    ok: appliedPaths.length > 0,
    category,
    diagnosis: redactSecrets(parsed.diagnosis),
    appliedPaths,
    tokensUsed,
    estimatedCostUsd: completion.estimatedCostUsd,
    error: appliedPaths.length === 0 ? "No repair patches could be applied to disk." : undefined,
  };
}

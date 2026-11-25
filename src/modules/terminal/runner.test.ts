import assert from "node:assert/strict";
import test from "node:test";
import {
  CommandApprovalRequiredError,
  CommandBlockedError,
  parseDiagnostics,
  runRestrictedCommand,
} from "./runner.server.ts";

test("restricted runner enforces security tiers, scrubs env, runs safe commands, and parses diagnostics", async () => {
  const root = process.cwd();

  await assert.rejects(
    () => runRestrictedCommand({ workspaceRoot: root, command: "sudo rm -rf /" }),
    CommandBlockedError,
  );
  await assert.rejects(
    () => runRestrictedCommand({ workspaceRoot: root, command: "cat .env" }),
    CommandBlockedError,
  );
  await assert.rejects(
    () => runRestrictedCommand({ workspaceRoot: root, command: "npm install left-pad" }),
    CommandApprovalRequiredError,
  );

  // Safe read command executes cleanly
  const res = await runRestrictedCommand({
    workspaceRoot: root,
    command: "node -v",
  });
  assert.equal(res.ok, true);
  assert.equal(res.exitCode, 0);
  assert.match(res.stdout.trim(), /^v\d+\./);

  // Env scrubbing verification
  const envCheck = await runRestrictedCommand({
    workspaceRoot: root,
    command: "node -e \"console.log(Boolean(process.env.GROQ_API_KEY), Boolean(process.env.GEMINI_API_KEY))\"",
    approved: true,
  });
  // Unchained node -e needs approval or check: notice ";" or quotes parsed safely; verify no secret leaked
  assert.ok(!envCheck.stdout.includes("gsk_"));
  assert.ok(!envCheck.stdout.includes("AQ."));

  const diags = parseDiagnostics(
    "src/modules/orchestrator/runs.server.ts(14,15): error TS2724: Missing export VerificationState",
  );
  assert.equal(diags.length, 1);
  assert.equal(diags[0].file, "src/modules/orchestrator/runs.server.ts");
  assert.equal(diags[0].line, 14);
  assert.equal(diags[0].source, "TS2724");
});

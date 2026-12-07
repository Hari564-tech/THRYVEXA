import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  CommandApprovalRequiredError,
  CommandBlockedError,
  parseDiagnostics,
  runRestrictedCommand,
} from "./runner.server.ts";

test("restricted runner enforces security tiers, eliminates shell injection, scrubs env, and parses diagnostics", async () => {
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
    () => runRestrictedCommand({ workspaceRoot: root, command: "powershell -Command Get-Process" }),
    CommandBlockedError,
  );
  await assert.rejects(
    () => runRestrictedCommand({ workspaceRoot: root, command: "python -c print(1)", approved: true }),
    CommandBlockedError,
  );
  await assert.rejects(
    () => runRestrictedCommand({ workspaceRoot: root, command: "git status & whoami", approved: true }),
    CommandBlockedError,
  );
  await assert.rejects(
    () => runRestrictedCommand({ workspaceRoot: root, command: "node -v | cat .env", approved: true }),
    CommandBlockedError,
  );
  await assert.rejects(
    () => runRestrictedCommand({ workspaceRoot: root, command: "node -e %GROQ_API_KEY%", approved: true }),
    CommandBlockedError,
  );
  await assert.rejects(
    () => runRestrictedCommand({ workspaceRoot: root, command: "npm install left-pad" }),
    CommandApprovalRequiredError,
  );

  // Safe direct binary execution (shell: false)
  const res = await runRestrictedCommand({
    workspaceRoot: root,
    command: "node -v",
  });
  assert.equal(res.ok, true);
  assert.equal(res.exitCode, 0);
  assert.match(res.stdout.trim(), /^v\d+\./);

  // Safe npm invocation resolved directly without cmd.exe / shell: true
  const npmVer = await runRestrictedCommand({
    workspaceRoot: root,
    command: "npm -v",
  });
  assert.equal(npmVer.ok, true);
  assert.equal(npmVer.exitCode, 0);
  assert.match(npmVer.stdout.trim(), /^\d+\.\d+/);

  // Safe built-in workspace directory inspection without cmd.exe
  const dirRes = await runRestrictedCommand({
    workspaceRoot: root,
    command: "dir",
  });
  assert.equal(dirRes.ok, true);
  assert.ok(dirRes.stdout.includes("package.json"));

  // Workspace traversal check on cwd
  await assert.rejects(
    () => runRestrictedCommand({ workspaceRoot: root, relativeCwd: "../../etc", command: "node -v" }),
    Error,
  );

  // Env scrubbing verification
  const envCheck = await runRestrictedCommand({
    workspaceRoot: root,
    command: "node -e \"console.log(Boolean(process.env.GROQ_API_KEY), Boolean(process.env.GEMINI_API_KEY))\"",
    approved: true,
  });
  assert.equal(envCheck.stdout.trim(), "false false");
  assert.ok(!envCheck.stdout.includes("gsk_"));
  assert.ok(!envCheck.stdout.includes("AQ."));

  const diags = parseDiagnostics(
    "src/modules/orchestrator/runs.server.ts(14,15): error TS2724: Missing export VerificationState",
  );
  assert.equal(diags.length, 1);
  assert.equal(diags[0].file, "src/modules/orchestrator/runs.server.ts");
  assert.equal(diags[0].line, 14);
  assert.equal(diags[0].source, "TS2724");

  const echoRes = await runRestrictedCommand({ workspaceRoot: root, command: "echo hello thryvexa", approved: false });
  assert.equal(echoRes.ok, true);
  assert.equal(echoRes.stdout.trim(), "hello thryvexa");

  const catRes = await runRestrictedCommand({ workspaceRoot: root, command: "cat package.json", approved: false });
  assert.equal(catRes.ok, true);
  assert.ok(catRes.stdout.includes("thryvexa-desktop"));
});

test("restricted runner resolves npm test cleanly without shell or npm_execpath", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "thryvexa-runner-npm-"));
  const previousNpmExecPath = process.env.npm_execpath;
  delete process.env.npm_execpath;

  try {
    writeFileSync(
      join(tempDir, "package.json"),
      JSON.stringify(
        {
          name: "runner-npm-fixture",
          private: true,
          scripts: {
            test: 'node -e "console.log(\'runner-npm-test-ok\')"',
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const res = await runRestrictedCommand({
      workspaceRoot: tempDir,
      command: "npm test",
      approved: false,
    });
    assert.equal(res.ok, true);
    assert.match(res.stdout, /runner-npm-test-ok/);
  } finally {
    if (previousNpmExecPath !== undefined) {
      process.env.npm_execpath = previousNpmExecPath;
    } else {
      delete process.env.npm_execpath;
    }
    rmSync(tempDir, { recursive: true, force: true });
  }
});

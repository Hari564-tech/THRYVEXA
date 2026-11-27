import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { evaluateDeploymentReadiness, scanWorkspaceForLeakedSecrets } from "./readiness.server.ts";

test("deployment readiness passes workspace checks for wrangler.toml, Supabase RLS, .env.example, and clean src", () => {
  const report = evaluateDeploymentReadiness(process.cwd());
  assert.equal(report.ok, true);
  assert.equal(report.wranglerConfigured, true);
  assert.equal(report.supabaseRlsReady, true);
  assert.equal(report.secretFindings.length, 0);
  assert.equal(report.tier, "zero-budget-compatible");
  assert.ok(report.readyScore >= 80);
});

test("deployment readiness blocks release when a live credential pattern exists inside src/", (t) => {
  const root = mkdtempSync(join(tmpdir(), "nexus-deploy-leak-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "leaked.ts"), 'export const BAD = "gsk_1234567890abcdefghijklmno";\n', "utf8");

  const findings = scanWorkspaceForLeakedSecrets(root);
  assert.deepEqual(findings, ["src/leaked.ts"]);

  const report = evaluateDeploymentReadiness(root);
  assert.equal(report.ok, false);
  assert.equal(report.secretFindings.length, 1);
});

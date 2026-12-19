import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  CustomAgentForbiddenError,
  CustomAgentValidationError,
  createCustomAgentForUser,
  deleteCustomAgentForUser,
  listCustomAgentsForUser,
  updateCustomAgentForUser,
} from "./custom-agents.server.ts";
import {
  McpApprovalRequiredError,
  McpSecurityError,
  callMcpTool,
  listMcpTools,
  validateMcpHttpsUrl,
} from "../integrations/mcp-client.server.ts";
import {
  decryptVaultJson,
  encryptVaultJson,
  signOAuthState,
  verifyOAuthState,
} from "../security/vault.server.ts";
import {
  GitApprovalRequiredError,
  GitPolicyError,
  createLocalGitCommit,
  getWorkspaceGitStatus,
  pushBranchWithApproval,
} from "../git/git.server.ts";

test("custom agents support PGLite CRUD, prompt versioning, tool permissions, and per-user ownership isolation", async (t) => {
  const db = new PGlite();
  await db.waitReady;
  t.after(async () => {
    await db.close();
  });

  const repoRoot = process.cwd();
  await db.exec(readFileSync(join(repoRoot, "migrations", "0001_auth.sql"), "utf8"));
  await db.exec(readFileSync(join(repoRoot, "migrations", "0002_workspace.sql"), "utf8"));
  await db.exec(readFileSync(join(repoRoot, "migrations", "0003_nexus_ide.sql"), "utf8"));
  await db.exec(readFileSync(join(repoRoot, "migrations", "0004_rate_limits.sql"), "utf8"));
  await db.exec(readFileSync(join(repoRoot, "migrations", "0005_connectors_and_providers.sql"), "utf8"));
  await db.exec(readFileSync(join(repoRoot, "migrations", "0006_loop_engine.sql"), "utf8"));
  await db.exec(readFileSync(join(repoRoot, "migrations", "0007_thryvexa_v2.sql"), "utf8"));

  const sql = {
    query: async <T = Record<string, unknown>>(text: string, params?: unknown[]) => {
      const res = await db.query<T>(text, params);
      return res.rows;
    },
  };

  const alice = { id: "alice_agent", email: "alice@nexus.local", name: "Alice" };
  const bob = { id: "bob_agent", email: "bob@nexus.local", name: "Bob" };

  await assert.rejects(
    () =>
      createCustomAgentForUser(
        alice,
        {
          slug: "supervisor",
          name: "Collision",
          role: "Role",
          systemPrompt: "Attempt to override reserved built-in supervisor agent.",
        },
        sql,
      ),
    CustomAgentValidationError,
  );

  const created = await createCustomAgentForUser(
    alice,
    {
      slug: "a11y-auditor",
      name: "WCAG Accessibility Reviewer",
      role: "Accessibility Lead",
      description: "Checks keyboard traps and ARIA semantics.",
      systemPrompt: "Audit UI components for semantic landmarks, alt attributes, and accessible contrast.",
      routingMode: "quality",
      memoryScopes: ["files_and_symbols"],
      toolPermissions: [
        { toolName: "workspace_read", allowed: true, requiresApproval: false },
        { toolName: "mcp_scoped_call", allowed: true, requiresApproval: true },
      ],
    },
    sql,
  );

  assert.equal(created.activeVersion, 1);
  assert.equal(created.toolPermissions.length, 2);

  const updated = await updateCustomAgentForUser(
    alice.id,
    {
      id: created.id,
      systemPrompt: "Audit UI components thoroughly for WCAG 2.2 AA compliance, keyboard traps, and focus management.",
    },
    sql,
  );
  assert.equal(updated.activeVersion, 2);

  await assert.rejects(
    () => updateCustomAgentForUser(bob.id, { id: created.id, name: "Hijacked" }, sql),
    CustomAgentForbiddenError,
  );
  await assert.rejects(() => deleteCustomAgentForUser(bob.id, created.id, sql), CustomAgentForbiddenError);

  assert.equal((await listCustomAgentsForUser(bob.id, sql)).length, 0);
  await deleteCustomAgentForUser(alice.id, created.id, sql);
  assert.equal((await listCustomAgentsForUser(alice.id, sql)).length, 0);
});

test("MCP client validates HTTPS/SSRF, lists real JSON-RPC tools, and enforces approval on tools/call", async () => {
  await assert.rejects(() => validateMcpHttpsUrl("http://mcp.example.com/rpc"), McpSecurityError);
  await assert.rejects(() => validateMcpHttpsUrl("https://localhost/mcp"), McpSecurityError);
  await assert.rejects(() => validateMcpHttpsUrl("https://169.254.169.254/latest"), McpSecurityError);
  await assert.rejects(() => validateMcpHttpsUrl("https://user:secret@8.8.8.8/mcp"), McpSecurityError);
  await assert.rejects(() => validateMcpHttpsUrl("https://service.local/mcp"), McpSecurityError);
  await assert.rejects(() => validateMcpHttpsUrl("https://metadata.internal/mcp"), McpSecurityError);
  await assert.rejects(() => validateMcpHttpsUrl("https://nonexistent.invalid.tld.example/mcp"), McpSecurityError);

  const fakeMcpFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string; params?: { name?: string } };
    if (body.method === "initialize") {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "NexusDocsMCP", version: "1.2" } } }),
        { status: 200, headers: { "mcp-session-id": "sess_abc" } },
      );
    }
    if (body.method === "tools/list") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          result: { tools: [{ name: "search_docs", description: "Search docs using gsk_secret1234567890abcdefghij" }] },
        }),
        { status: 200 },
      );
    }
    if (body.method === "tools/call") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          result: { content: [{ type: "text", text: `Executed ${body.params?.name}` }] },
        }),
        { status: 200 },
      );
    }
    return new Response("Not found", { status: 404 });
  };

  const listed = await listMcpTools({
    url: "https://8.8.8.8/mcp",
    token: "tok_123",
    fetchImpl: fakeMcpFetch,
  });
  assert.equal(listed.ok, true);
  assert.equal(listed.serverName, "NexusDocsMCP");
  assert.equal(listed.tools.length, 1);
  assert.ok(listed.tools[0]?.description.includes("[REDACTED_GROQ_KEY]"));

  await assert.rejects(
    () => callMcpTool({ url: "https://8.8.8.8/mcp", toolName: "search_docs", approved: false, fetchImpl: fakeMcpFetch }),
    McpApprovalRequiredError,
  );

  const called = await callMcpTool({
    url: "https://8.8.8.8/mcp",
    toolName: "search_docs",
    args: { q: "routing" },
    approved: true,
    fetchImpl: fakeMcpFetch,
  });
  assert.equal(called.ok, true);
});

test("Git status & policy guard read live repo branch and block protected commits / unapproved pushes", async () => {
  const status = await getWorkspaceGitStatus(process.cwd());
  assert.equal(status.ok, true);
  assert.ok(status.branch.length > 0);

  await assert.rejects(
    () => createLocalGitCommit({ workspaceRoot: process.cwd(), message: "test block", paths: [".env"] }),
    GitPolicyError,
  );
  await assert.rejects(
    () => pushBranchWithApproval({ workspaceRoot: process.cwd(), approved: false }),
    GitApprovalRequiredError,
  );

  // Vault AES-256-GCM encryption/decryption & HMAC OAuth state verification
  const cipher = encryptVaultJson({ apiKey: "sk-test-secret", refreshToken: "rt_123" });
  assert.ok(!cipher.includes("sk-test-secret"));
  assert.deepEqual(decryptVaultJson(cipher), { apiKey: "sk-test-secret", refreshToken: "rt_123" });
  const signed = signOAuthState({ userId: "u_1", exp: Date.now() + 60_000 });
  assert.equal(verifyOAuthState<{ userId: string }>(signed)?.userId, "u_1");
  assert.equal(verifyOAuthState(`${signed}tamper`), null);

  // MCP localhost opt-in works strictly for loopback while still blocking metadata/LAN
  const localUrl = await validateMcpHttpsUrl("http://127.0.0.1:4123/mcp", { allowLocalhost: true });
  assert.equal(localUrl, "http://127.0.0.1:4123/mcp");
  await assert.rejects(
    () => validateMcpHttpsUrl("http://169.254.169.254/latest", { allowLocalhost: true }),
    McpSecurityError,
  );
});

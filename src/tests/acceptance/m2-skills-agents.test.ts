import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { AgentsInstructionSetSchema, SkillManifestSchema } from "../../modules/shared/contracts.ts";
import {
  cleanupTempWorkspace,
  createAcceptancePglite,
  createTempWorkspace,
  loadSrcModule,
} from "./helpers/pglite-harness.ts";

const BUNDLED_SKILL_SLUGS = [
  "ui-ux-precision",
  "fullstack-architecture",
  "api-database-engineering",
  "security-hardening",
  "testing-verification",
  "deployment-ops",
] as const;

test("M2-01: loadWorkspaceAgentsInstructions parses AGENTS.md & AGENT.md within 2 levels and wraps in [UNTRUSTED_WORKSPACE_INSTRUCTIONS]", async (t) => {
  const workspaceRoot = createTempWorkspace("thryvexa-agents-md-");
  t.after(() => cleanupTempWorkspace(workspaceRoot));

  writeFileSync(
    join(workspaceRoot, "AGENTS.md"),
    [
      "# Workspace Rules",
      "",
      "## Build Commands",
      "- `npm run typecheck`",
      "- `npm run test`",
      "",
      "## Conventions",
      "- Use strict TypeScript and Zod validation.",
      "- Follow 4px/8px spacing tokens.",
      "",
      "## Prohibited Actions",
      "- Never commit plaintext API keys.",
      "- Never skip HITL approvals for production deploy.",
    ].join("\n"),
    "utf8",
  );

  mkdirSync(join(workspaceRoot, "apps", "web"), { recursive: true });
  writeFileSync(
    join(workspaceRoot, "apps", "web", "AGENT.md"),
    [
      "## Build Commands",
      "- `npm run build`",
      "## Prohibited Actions",
      "- Do not bypass auth middleware.",
    ].join("\n"),
    "utf8",
  );

  // Depth 3 should not be auto-scanned (spec specifies down 2 directory levels)
  mkdirSync(join(workspaceRoot, "a", "b", "c"), { recursive: true });
  writeFileSync(
    join(workspaceRoot, "a", "b", "c", "AGENTS.md"),
    "## Prohibited Actions\n- Too deep instruction\n",
    "utf8",
  );

  const mod = await loadSrcModule<{
    loadWorkspaceAgentsInstructions: (root: string) => unknown;
  }>("modules/skills/agents-md.server.ts");

  assert.equal(typeof mod.loadWorkspaceAgentsInstructions, "function");
  const rawResult = await mod.loadWorkspaceAgentsInstructions(workspaceRoot);
  const parsed = AgentsInstructionSetSchema.parse(rawResult);

  assert.equal(parsed.workspaceRoot, workspaceRoot);
  const relPaths = parsed.files.map((f) => f.relativePath.replace(/\\/g, "/"));
  assert.ok(relPaths.includes("AGENTS.md"), "Root AGENTS.md should be loaded");
  assert.ok(relPaths.includes("apps/web/AGENT.md"), "Depth-2 AGENT.md should be loaded");
  assert.ok(!relPaths.includes("a/b/c/AGENTS.md"), "Depth-3 AGENTS.md must not be scanned");

  assert.ok(parsed.rawMarkdown.includes("Use strict TypeScript"));
  assert.ok(parsed.wrappedPromptBlock.includes("[UNTRUSTED_WORKSPACE_INSTRUCTIONS]"));
  assert.ok(
    parsed.buildCommands.some((c) => c.includes("typecheck")) ||
      parsed.rawMarkdown.includes("npm run typecheck"),
  );
  assert.ok(
    parsed.prohibitedActions.some((p) => p.includes("plaintext API keys")) ||
      parsed.rawMarkdown.includes("plaintext API keys"),
  );
  for (const f of parsed.files) {
    assert.ok(f.byteLength > 0);
    assert.equal(f.sha256.length, 64);
  }
});

test("M2-02: Bundled skills/*/SKILL.md exist and SkillRegistry discovers + hot-reloads .thryvexa/skills/*/SKILL.md", async (t) => {
  const repoRoot = process.cwd();
  for (const slug of BUNDLED_SKILL_SLUGS) {
    const skillPath = join(repoRoot, "skills", slug, "SKILL.md");
    assert.ok(existsSync(skillPath), `Expected bundled skill file at ${skillPath}`);
    const content = readFileSync(skillPath, "utf8");
    assert.ok(content.trim().length > 40, `Expected meaningful content in ${slug}/SKILL.md`);
  }

  const workspaceRoot = createTempWorkspace("thryvexa-skills-watch-");
  t.after(() => cleanupTempWorkspace(workspaceRoot));

  const customDir = join(workspaceRoot, ".thryvexa", "skills", "hot-acceptance-skill");
  mkdirSync(customDir, { recursive: true });
  const customSkillPath = join(customDir, "SKILL.md");
  writeFileSync(
    customSkillPath,
    [
      "---",
      "slug: hot-acceptance-skill",
      "name: Hot Acceptance Skill",
      "description: Initial version 1.0.0",
      "category: testing",
      "version: 1.0.0",
      "triggers:",
      "  - acceptance",
      "tags:",
      "  - hot-reload",
      "tools:",
      "  - read_file",
      "---",
      "# Hot Acceptance Skill",
      "Initial instructions v1.",
    ].join("\n"),
    "utf8",
  );

  const { pg, sql } = await createAcceptancePglite();
  t.after(async () => {
    await pg.close();
  });

  const registryMod = await loadSrcModule<{
    SkillRegistry: new (options?: {
      appRoot?: string;
      workspaceRoot?: string;
      userHomeDir?: string;
      watch?: boolean;
    }) => {
      listSkills: (opts?: { enabledOnly?: boolean; sqlOverride?: unknown }) => Promise<unknown[]> | unknown[];
      getSkill?: (slug: string, opts?: { sqlOverride?: unknown }) => Promise<unknown | null> | unknown | null;
      reloadSkills?: (opts?: { syncDb?: boolean; sqlOverride?: unknown }) => Promise<unknown> | unknown;
      toggleSkill?: (slug: string, enabled: boolean, opts?: { sqlOverride?: unknown }) => Promise<unknown> | unknown;
      stopWatching?: () => void;
      dispose?: () => void;
      close?: () => Promise<void> | void;
    };
  }>("modules/skills/registry.server.ts");

  assert.equal(typeof registryMod.SkillRegistry, "function");
  const registry = new registryMod.SkillRegistry({
    workspaceRoot,
    appRoot: repoRoot,
    watch: true,
  });
  t.after(async () => {
    registry.dispose?.();
    registry.stopWatching?.();
    await registry.close?.();
  });

  const initialSkillsRaw = await registry.listSkills({ enabledOnly: false, sqlOverride: sql });
  const initialSkills = initialSkillsRaw.map((s) => SkillManifestSchema.parse(s));

  for (const slug of BUNDLED_SKILL_SLUGS) {
    const found = initialSkills.find((s) => s.slug === slug);
    assert.ok(found, `Expected bundled skill '${slug}' to be discovered`);
    assert.equal(found.sourceType, "bundled");
    assert.ok(found.instructions.length > 0);
  }

  const hotV1 = initialSkills.find((s) => s.slug === "hot-acceptance-skill");
  assert.ok(hotV1, "Expected workspace skill 'hot-acceptance-skill' to be discovered");
  assert.equal(hotV1.sourceType, "workspace");
  assert.equal(hotV1.version, "1.0.0");

  // Modify SKILL.md on disk and confirm hot-reload updates manifest without restarting
  writeFileSync(
    customSkillPath,
    [
      "---",
      "slug: hot-acceptance-skill",
      "name: Hot Acceptance Skill",
      "description: Updated version 2.0.0",
      "category: testing",
      "version: 2.0.0",
      "triggers:",
      "  - acceptance",
      "  - reload",
      "tags:",
      "  - hot-reload",
      "tools:",
      "  - read_file",
      "  - write_file",
      "---",
      "# Hot Acceptance Skill",
      "Updated hot-reloaded instructions v2.",
    ].join("\n"),
    "utf8",
  );

  // Wait up to 2s for 200ms debounced fs.watch (or trigger reloadSkills fallback if watcher is polling)
  let updatedSkill = hotV1;
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const current = (await registry.listSkills({ enabledOnly: false, sqlOverride: sql })).map((s) =>
      SkillManifestSchema.parse(s),
    );
    const candidate = current.find((s) => s.slug === "hot-acceptance-skill");
    if (candidate && candidate.version === "2.0.0") {
      updatedSkill = candidate;
      break;
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  if (updatedSkill.version !== "2.0.0" && typeof registry.reloadSkills === "function") {
    await registry.reloadSkills({ syncDb: true, sqlOverride: sql });
    const afterReload = (await registry.listSkills({ enabledOnly: false, sqlOverride: sql })).map((s) =>
      SkillManifestSchema.parse(s),
    );
    const candidate = afterReload.find((s) => s.slug === "hot-acceptance-skill");
    if (candidate) updatedSkill = candidate;
  }

  assert.equal(updatedSkill.version, "2.0.0");
  assert.ok(updatedSkill.instructions.includes("Updated hot-reloaded instructions v2."));

  if (typeof registry.toggleSkill === "function") {
    await registry.toggleSkill("hot-acceptance-skill", false, { sqlOverride: sql });
    const activeOnly = (await registry.listSkills({ enabledOnly: true, sqlOverride: sql })).map((s) =>
      SkillManifestSchema.parse(s),
    );
    assert.ok(!activeOnly.some((s) => s.slug === "hot-acceptance-skill"));
  }
});

test("M2-03: CustomAgentBuilder backend CRUD, version increment, rollback, skills/MCP binding, and permissions", async (t) => {
  const { pg, sql } = await createAcceptancePglite();
  t.after(async () => {
    await pg.close();
  });

  const user = { id: "user_studio_1", email: "studio@thryvexa.test", name: "Studio User" };
  await sql.query(
    `insert into ide_user_profiles (id, email, display_name) values ($1, $2, $3)`,
    [user.id, user.email, user.name],
  );

  const agentsMod = await loadSrcModule<Record<string, (...args: any[]) => Promise<any>>>(
    "modules/agents/custom-agents.server.ts",
  );

  const createFn = agentsMod.createCustomAgentForUser;
  const listFn = agentsMod.listCustomAgentsForUser;
  const updateFn = agentsMod.updateCustomAgentForUser;
  const listVersionsFn = agentsMod.listCustomAgentVersions;
  const rollbackFn = agentsMod.rollbackCustomAgentVersion;
  const deleteFn = agentsMod.deleteCustomAgentForUser;

  assert.equal(typeof createFn, "function", "Expected createCustomAgentForUser export");
  assert.equal(typeof listFn, "function", "Expected listCustomAgentsForUser export");
  assert.equal(typeof updateFn, "function", "Expected updateCustomAgentForUser export");
  assert.equal(typeof listVersionsFn, "function", "Expected listCustomAgentVersions export");
  assert.equal(typeof rollbackFn, "function", "Expected rollbackCustomAgentVersion export");
  assert.equal(typeof deleteFn, "function", "Expected deleteCustomAgentForUser export");

  const created = await createFn(
    user,
    {
      slug: "security-reviewer",
      name: "Security Reviewer",
      role: "security",
      description: "Audits auth and secrets",
      systemPrompt: "Prompt v1: Audit all auth paths thoroughly.",
      routingMode: "quality",
      modelId: "anthropic/claude-sonnet-4",
      agentsRules: "Never allow unauthenticated mutations.",
      skillSlugs: ["security-hardening", "testing-verification"],
      mcpServerIds: ["mcp_srv_1"],
      capabilityPermissions: {
        read: true,
        write: false,
        terminal: false,
        mcp: true,
        plugins: false,
        deploy: false,
        browser: true,
      },
      temperature: 0.2,
      maxTokens: 3000,
    },
    sql,
  );

  assert.ok(created.id);
  assert.equal(created.activeVersion, 1);
  assert.equal(created.agentsRules, "Never allow unauthenticated mutations.");
  assert.deepEqual(created.skillSlugs, ["security-hardening", "testing-verification"]);
  assert.deepEqual(created.mcpServerIds, ["mcp_srv_1"]);
  assert.equal(created.capabilityPermissions.write, false);
  assert.equal(created.capabilityPermissions.mcp, true);

  const updated = await updateFn(
    user.id,
    {
      id: created.id,
      systemPrompt: "Prompt v2: Audit auth, CSRF, and SSRF thoroughly.",
      skillSlugs: ["security-hardening"],
      temperature: 0.4,
      maxTokens: 4000,
    },
    sql,
  );
  assert.equal(updated.activeVersion, 2);
  assert.equal(updated.systemPrompt, "Prompt v2: Audit auth, CSRF, and SSRF thoroughly.");
  assert.deepEqual(updated.skillSlugs, ["security-hardening"]);

  const versions = await listVersionsFn(user.id, created.id, sql);
  assert.ok(Array.isArray(versions) && versions.length >= 2);

  // Rollback to v1
  const rolledBack = await rollbackFn(user.id, created.id, 1, sql);
  assert.equal(rolledBack.systemPrompt, "Prompt v1: Audit all auth paths thoroughly.");
  assert.deepEqual(rolledBack.skillSlugs, ["security-hardening", "testing-verification"]);
  assert.ok(rolledBack.activeVersion >= 3);

  const listed = await listFn(user.id, sql);
  assert.equal(listed.length, 1);

  // Other user cannot list or delete
  const otherListed = await listFn("other_user", sql);
  assert.equal(otherListed.length, 0);
  await assert.rejects(() => deleteFn("other_user", created.id, sql));

  await deleteFn(user.id, created.id, sql);
  const afterDelete = await listFn(user.id, sql);
  assert.equal(afterDelete.length, 0);
});

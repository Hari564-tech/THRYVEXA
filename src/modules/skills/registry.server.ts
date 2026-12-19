import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SqlClient } from "../projects/projects.server.ts";
import { resolveSafeWorkspacePath } from "../security/path-guard.ts";
import { resolveActiveWorkspaceRoot } from "../workspace/workspace-root.server.ts";
import {
  SkillCategorySchema,
  SkillInstallInputSchema,
  SkillManifestSchema,
  type SkillCategory,
  type SkillManifest,
  type SkillRegistryStats,
  type SkillSourceType,
} from "./types.ts";

export class SkillNotFoundError extends Error {
  readonly status = 404;
  constructor(slug: string) {
    super(`Skill "${slug}" was not found.`);
    this.name = "SkillNotFoundError";
  }
}

export class SkillValidationError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "SkillValidationError";
  }
}

export interface SkillRegistryOptions {
  appRoot?: string;
  workspaceRoot?: string;
  userHomeDir?: string;
  resourcesPath?: string | null;
  debounceMs?: number;
  watch?: boolean;
}

interface CachedFileEntry {
  mtimeMs: number;
  size: number;
  sha256: string;
  manifest: SkillManifest;
}

interface SkillLookupSource {
  dir: string;
  sourceType: SkillSourceType;
  parentWatchDir?: string;
}

function resolveDefaultAppRoot(): string {
  const explicit = process.env.THRYVEXA_APP_ROOT?.trim() || process.env.NEXUS_INSTALL_DIR?.trim();
  if (explicit && existsSync(explicit)) {
    return resolve(explicit);
  }
  try {
    const thisDir = dirname(fileURLToPath(import.meta.url));
    const candidate = resolve(thisDir, "../../..");
    if (existsSync(join(candidate, "skills"))) {
      return candidate;
    }
  } catch {
    /* ignore in bundled contexts */
  }
  return process.cwd();
}

function resolveProcessResourcesPath(override?: string | null): string | null {
  if (override !== undefined) return override ? resolve(override) : null;
  const procWithRes = process as NodeJS.Process & { resourcesPath?: string };
  if (typeof procWithRes.resourcesPath === "string" && procWithRes.resourcesPath.trim()) {
    return resolve(procWithRes.resourcesPath);
  }
  return null;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).replace(/\\n/g, "\n").replace(/\\"/g, '"');
  }
  return trimmed;
}

function parseInlineYamlArray(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(",")
    .map((part) => unquoteYamlScalar(part))
    .filter(Boolean);
}

function parseYamlFrontmatter(frontmatter: string): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  const lines = frontmatter.split(/\r?\n/);
  let activeArrayKey: string | null = null;
  let activeBlockKey: string | null = null;
  let blockLines: string[] = [];

  const flushBlock = () => {
    if (activeBlockKey) {
      result[activeBlockKey] = blockLines.join("\n").trim();
      activeBlockKey = null;
      blockLines = [];
    }
  };

  for (const rawLine of lines) {
    if (activeBlockKey) {
      if (/^\s{2,}/.test(rawLine) || rawLine.trim() === "") {
        blockLines.push(rawLine.replace(/^\s{2}/, ""));
        continue;
      }
      flushBlock();
    }

    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (activeArrayKey && /^\s*-\s+/.test(rawLine)) {
      const item = unquoteYamlScalar(rawLine.replace(/^\s*-\s+/, ""));
      const existing = result[activeArrayKey];
      if (Array.isArray(existing) && item) {
        existing.push(item);
      }
      continue;
    }

    const kvMatch = rawLine.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kvMatch) {
      activeArrayKey = null;
      continue;
    }

    const key = kvMatch[1].trim().toLowerCase();
    const rawVal = kvMatch[2].trim();
    activeArrayKey = null;

    if (rawVal === "" || rawVal === "[]") {
      if (rawVal === "[]") {
        result[key] = [];
      } else {
        result[key] = [];
        activeArrayKey = key;
      }
      continue;
    }

    if (rawVal === "|" || rawVal === ">") {
      activeBlockKey = key;
      blockLines = [];
      continue;
    }

    if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      result[key] = parseInlineYamlArray(rawVal);
      continue;
    }

    result[key] = unquoteYamlScalar(rawVal);
  }

  flushBlock();
  return result;
}

function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "custom-skill";
}

function asStringArray(val: string | string[] | undefined): string[] {
  if (Array.isArray(val)) return val.map((v) => v.trim()).filter(Boolean);
  if (typeof val === "string" && val.trim()) {
    return val
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

function asScalar(val: string | string[] | undefined): string {
  if (typeof val === "string") return val.trim();
  if (Array.isArray(val)) return val.join(", ").trim();
  return "";
}

export function parseSkillMarkdown(
  filePath: string,
  rawContent: string,
  sourceType: SkillSourceType,
  updatedAtIso = new Date().toISOString(),
): SkillManifest {
  const dirSlug = normalizeSlug(basename(dirname(filePath)));
  let frontmatterData: Record<string, string | string[]> = {};
  let body = rawContent.trim();

  const fmMatch = rawContent.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fmMatch) {
    frontmatterData = parseYamlFrontmatter(fmMatch[1]);
    body = fmMatch[2].trim();
  }

  const rawCategory = asScalar(frontmatterData.category).toLowerCase();
  const categoryResult = SkillCategorySchema.safeParse(rawCategory);
  const category: SkillCategory = categoryResult.success ? categoryResult.data : "custom";

  const slug = normalizeSlug(asScalar(frontmatterData.slug) || dirSlug);
  const name = asScalar(frontmatterData.name) || slug;
  const description = asScalar(frontmatterData.description);
  const version = asScalar(frontmatterData.version) || "1.0.0";

  return SkillManifestSchema.parse({
    slug,
    name,
    description,
    category,
    triggers: asStringArray(frontmatterData.triggers),
    tags: asStringArray(frontmatterData.tags),
    tools: asStringArray(frontmatterData.tools),
    version,
    sourceType,
    sourcePath: resolve(filePath),
    enabled: true,
    instructions: body,
    updatedAt: updatedAtIso,
  });
}

function serializeSkillMarkdown(input: {
  name: string;
  description: string;
  category: SkillCategory;
  triggers: string[];
  tags: string[];
  tools: string[];
  version: string;
  instructions: string;
}): string {
  const quote = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ")}"`;
  const formatArr = (key: string, items: string[]) =>
    items.length === 0 ? `${key}: []` : `${key}:\n${items.map((item) => `  - ${quote(item)}`).join("\n")}`;

  return [
    "---",
    `name: ${quote(input.name)}`,
    `description: ${quote(input.description)}`,
    `category: ${input.category}`,
    formatArr("triggers", input.triggers),
    formatArr("tags", input.tags),
    formatArr("tools", input.tools),
    `version: ${quote(input.version)}`,
    "---",
    "",
    input.instructions.trim(),
    "",
  ].join("\n");
}

async function resolveOptionalSql(sqlOverride?: SqlClient): Promise<SqlClient | null> {
  if (sqlOverride) return sqlOverride;
  try {
    const { getSql } = await import("../../lib/db.ts");
    return await getSql();
  } catch {
    return null;
  }
}

export class SkillRegistry {
  private readonly appRoot: string;
  private workspaceRoot: string;
  private readonly userHomeDir: string;
  private readonly resourcesPath: string | null;
  private readonly debounceMs: number;

  private readonly fileCache = new Map<string, CachedFileEntry>();
  private readonly skillsBySlug = new Map<string, SkillManifest>();
  private readonly memoryToggleOverrides = new Map<string, boolean>();
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly listeners = new Set<(skills: SkillManifest[]) => void>();

  private debounceTimer: NodeJS.Timeout | null = null;
  private watchActive = false;
  private lastReloadAt: string | null = null;
  private reloadCount = 0;

  constructor(options?: SkillRegistryOptions) {
    this.appRoot = options?.appRoot ? resolve(options.appRoot) : resolveDefaultAppRoot();
    this.workspaceRoot = options?.workspaceRoot ? resolve(options.workspaceRoot) : resolveActiveWorkspaceRoot();
    this.userHomeDir = options?.userHomeDir ? resolve(options.userHomeDir) : homedir();
    this.resourcesPath = resolveProcessResourcesPath(options?.resourcesPath);
    this.debounceMs = Math.max(50, options?.debounceMs ?? 200);

    this.reloadSkillsSync();
    if (options?.watch) {
      this.startWatching();
    }
  }

  setWorkspaceRoot(workspaceRoot: string): void {
    const nextRoot = resolve(workspaceRoot);
    if (nextRoot === this.workspaceRoot) return;
    this.workspaceRoot = nextRoot;
    this.reloadSkillsSync();
    if (this.watchActive) {
      this.refreshWatchers();
    }
  }

  private getLookupSources(): SkillLookupSource[] {
    const sources: SkillLookupSource[] = [];
    // Ordered from lowest override priority to highest override priority so
    // packaged resources override repo bundled skills, user skills override bundled,
    // and workspace skills (.agents then .thryvexa) override everything.
    const repoSkillsDir = join(this.appRoot, "skills");
    sources.push({ dir: repoSkillsDir, sourceType: "bundled" });

    if (this.resourcesPath) {
      const packagedSkillsDir = join(this.resourcesPath, "skills");
      if (resolve(packagedSkillsDir) !== resolve(repoSkillsDir)) {
        sources.push({ dir: packagedSkillsDir, sourceType: "bundled" });
      }
    }

    const userThryvexaDir = join(this.userHomeDir, ".thryvexa");
    sources.push({
      dir: join(userThryvexaDir, "skills"),
      sourceType: "user",
      parentWatchDir: userThryvexaDir,
    });

    const wsAgentsDir = join(this.workspaceRoot, ".agents");
    sources.push({
      dir: join(wsAgentsDir, "skills"),
      sourceType: "workspace",
      parentWatchDir: wsAgentsDir,
    });

    const wsThryvexaDir = join(this.workspaceRoot, ".thryvexa");
    sources.push({
      dir: join(wsThryvexaDir, "skills"),
      sourceType: "workspace",
      parentWatchDir: wsThryvexaDir,
    });

    return sources;
  }

  reloadSkillsSync(): SkillManifest[] {
    const seenPaths = new Set<string>();
    const nextMap = new Map<string, SkillManifest>();

    for (const source of this.getLookupSources()) {
      if (!existsSync(source.dir)) continue;
      let entries;
      try {
        entries = readdirSync(source.dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const skillFile = join(source.dir, entry.name, "SKILL.md");
        if (!existsSync(skillFile)) continue;

        const normPath = resolve(skillFile);
        seenPaths.add(normPath);

        try {
          const st = statSync(normPath);
          if (!st.isFile()) continue;

          const cached = this.fileCache.get(normPath);
          if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
            const manifest = { ...cached.manifest };
            nextMap.set(manifest.slug, manifest);
            continue;
          }

          const raw = readFileSync(normPath, "utf8");
          const sha256 = createHash("sha256").update(raw).digest("hex");
          const manifest = parseSkillMarkdown(normPath, raw, source.sourceType, st.mtime.toISOString());
          this.fileCache.set(normPath, {
            mtimeMs: st.mtimeMs,
            size: st.size,
            sha256,
            manifest,
          });
          nextMap.set(manifest.slug, { ...manifest });
        } catch {
          /* skip malformed or unreadable SKILL.md */
        }
      }
    }

    // Evict stale file cache entries
    for (const cachedPath of this.fileCache.keys()) {
      if (!seenPaths.has(cachedPath)) {
        this.fileCache.delete(cachedPath);
      }
    }

    this.skillsBySlug.clear();
    for (const [slug, manifest] of nextMap.entries()) {
      const memOverride = this.memoryToggleOverrides.get(slug);
      this.skillsBySlug.set(slug, {
        ...manifest,
        enabled: memOverride !== undefined ? memOverride : manifest.enabled,
      });
    }

    this.lastReloadAt = new Date().toISOString();
    this.reloadCount += 1;

    if (this.watchActive) {
      this.refreshWatchers();
    }

    const snapshot = this.getCachedSkillsSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        /* ignore listener errors */
      }
    }
    return snapshot;
  }

  private getCachedSkillsSnapshot(): SkillManifest[] {
    return Array.from(this.skillsBySlug.values()).sort((a, b) => a.slug.localeCompare(b.slug));
  }

  private scheduleDebouncedReload(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.reloadSkillsSync();
    }, this.debounceMs);
  }

  private addWatcher(dirPath: string, desiredDirs: Set<string>): void {
    const resolved = resolve(dirPath);
    if (!existsSync(resolved)) return;
    desiredDirs.add(resolved);
    if (this.watchers.has(resolved)) return;

    try {
      const watcher = watch(resolved, { persistent: false }, () => {
        this.scheduleDebouncedReload();
      });
      watcher.on("error", () => {
        /* ignore transient watcher errors on removed dirs */
      });
      this.watchers.set(resolved, watcher);
    } catch {
      /* ignore watch errors on restricted paths */
    }
  }

  private refreshWatchers(): void {
    const desiredDirs = new Set<string>();
    for (const source of this.getLookupSources()) {
      if (existsSync(source.dir)) {
        this.addWatcher(source.dir, desiredDirs);
        try {
          for (const entry of readdirSync(source.dir, { withFileTypes: true })) {
            if (entry.isDirectory()) {
              this.addWatcher(join(source.dir, entry.name), desiredDirs);
            }
          }
        } catch {
          /* ignore */
        }
      } else if (source.parentWatchDir && existsSync(source.parentWatchDir)) {
        this.addWatcher(source.parentWatchDir, desiredDirs);
      }
    }

    for (const [watchedDir, watcher] of this.watchers.entries()) {
      if (!desiredDirs.has(watchedDir)) {
        try {
          watcher.close();
        } catch {
          /* ignore */
        }
        this.watchers.delete(watchedDir);
      }
    }
  }

  startWatching(): void {
    this.watchActive = true;
    this.refreshWatchers();
  }

  stopWatching(): void {
    this.watchActive = false;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close();
      } catch {
        /* ignore */
      }
    }
    this.watchers.clear();
  }

  dispose(): void {
    this.stopWatching();
    this.listeners.clear();
  }

  subscribe(listener: (skills: SkillManifest[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getStats(): SkillRegistryStats {
    const skills = this.getCachedSkillsSnapshot();
    return {
      totalSkills: skills.length,
      enabledSkills: skills.filter((s) => s.enabled).length,
      lastReloadAt: this.lastReloadAt,
      watchActive: this.watchActive,
      watchedPaths: Array.from(this.watchers.keys()),
      reloadCount: this.reloadCount,
    };
  }

  async syncToDatabase(options?: { userId?: string | null; sqlOverride?: SqlClient }): Promise<void> {
    const sql = await resolveOptionalSql(options?.sqlOverride);
    if (!sql) return;
    const scopeUserId = options?.userId ?? null;
    const skills = this.getCachedSkillsSnapshot();

    try {
      for (const skill of skills) {
        const existing = await sql.query<{ id: string; enabled: boolean }>(
          `select id, enabled
           from ide_skills
           where coalesce(user_id, '__global__') = coalesce($1, '__global__')
             and slug = $2
           limit 1`,
          [scopeUserId, skill.slug],
        );

        const manifestJson = JSON.stringify({
          triggers: skill.triggers,
          tags: skill.tags,
          tools: skill.tools,
          description: skill.description,
        });

        if (existing[0]) {
          const persistedEnabled = Boolean(existing[0].enabled);
          this.memoryToggleOverrides.set(skill.slug, persistedEnabled);
          const current = this.skillsBySlug.get(skill.slug);
          if (current) current.enabled = persistedEnabled;

          await sql.query(
            `update ide_skills
             set name = $1,
                 category = $2,
                 source_type = $3,
                 source_path = $4,
                 manifest_json = $5,
                 version = $6,
                 updated_at = now()
             where id = $7`,
            [skill.name, skill.category, skill.sourceType, skill.sourcePath, manifestJson, skill.version, existing[0].id],
          );
        } else {
          await sql.query(
            `insert into ide_skills (id, user_id, slug, name, category, source_type, source_path, manifest_json, enabled, version)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              `skill_${randomUUID()}`,
              scopeUserId,
              skill.slug,
              skill.name,
              skill.category,
              skill.sourceType,
              skill.sourcePath,
              manifestJson,
              skill.enabled,
              skill.version,
            ],
          );
        }
      }
    } catch {
      /* gracefully tolerate pre-migration DB states */
    }
  }

  private async loadDbToggleOverrides(
    userId?: string | null,
    sqlOverride?: SqlClient,
  ): Promise<Map<string, boolean>> {
    const overrides = new Map<string, boolean>();
    if (!sqlOverride && !userId) return overrides;
    const sql = await resolveOptionalSql(sqlOverride);
    if (!sql) return overrides;

    try {
      const rows = await sql.query<{ slug: string; enabled: boolean; user_id: string | null }>(
        `select slug, enabled, user_id
         from ide_skills
         where user_id is null or ($1::text is not null and user_id = $1)
         order by case when user_id is null then 0 else 1 end asc`,
        [userId ?? null],
      );
      for (const row of rows) {
        overrides.set(row.slug, Boolean(row.enabled));
      }
    } catch {
      /* ignore if ide_skills table not yet migrated */
    }
    return overrides;
  }

  async reloadSkills(options?: {
    userId?: string | null;
    sqlOverride?: SqlClient;
    syncDb?: boolean;
  }): Promise<SkillManifest[]> {
    this.reloadSkillsSync();
    if (options?.syncDb !== false) {
      await this.syncToDatabase(options);
    }
    return this.listSkills({
      userId: options?.userId,
      sqlOverride: options?.sqlOverride,
    });
  }

  async listSkills(options?: {
    userId?: string | null;
    sqlOverride?: SqlClient;
    category?: SkillCategory;
    enabledOnly?: boolean;
  }): Promise<SkillManifest[]> {
    const dbOverrides = await this.loadDbToggleOverrides(options?.userId, options?.sqlOverride);
    const items = this.getCachedSkillsSnapshot().map((skill) => {
      const dbEnabled = dbOverrides.get(skill.slug);
      const memEnabled = this.memoryToggleOverrides.get(skill.slug);
      const enabled = dbEnabled !== undefined ? dbEnabled : memEnabled !== undefined ? memEnabled : skill.enabled;
      return { ...skill, enabled };
    });

    return items.filter((item) => {
      if (options?.category && item.category !== options.category) return false;
      if (options?.enabledOnly && !item.enabled) return false;
      return true;
    });
  }

  async getSkill(
    slug: string,
    options?: { userId?: string | null; sqlOverride?: SqlClient },
  ): Promise<SkillManifest | null> {
    const cleanSlug = normalizeSlug(slug);
    const all = await this.listSkills(options);
    return all.find((s) => s.slug === cleanSlug) ?? null;
  }

  async toggleSkill(
    slug: string,
    enabled: boolean,
    options?: { userId?: string | null; sqlOverride?: SqlClient },
  ): Promise<SkillManifest> {
    const cleanSlug = normalizeSlug(slug);
    const existing = this.skillsBySlug.get(cleanSlug);
    if (!existing) {
      throw new SkillNotFoundError(cleanSlug);
    }

    this.memoryToggleOverrides.set(cleanSlug, enabled);
    existing.enabled = enabled;

    const sql = await resolveOptionalSql(options?.sqlOverride);
    if (sql) {
      const scopeUserId = options?.userId ?? null;
      const manifestJson = JSON.stringify({
        triggers: existing.triggers,
        tags: existing.tags,
        tools: existing.tools,
        description: existing.description,
      });

      const found = await sql.query<{ id: string }>(
        `select id from ide_skills
         where coalesce(user_id, '__global__') = coalesce($1, '__global__')
           and slug = $2
         limit 1`,
        [scopeUserId, cleanSlug],
      );

      if (found[0]) {
        await sql.query(
          `update ide_skills
           set enabled = $1, updated_at = now()
           where id = $2`,
          [enabled, found[0].id],
        );
      } else {
        await sql.query(
          `insert into ide_skills (id, user_id, slug, name, category, source_type, source_path, manifest_json, enabled, version)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            `skill_${randomUUID()}`,
            scopeUserId,
            existing.slug,
            existing.name,
            existing.category,
            existing.sourceType,
            existing.sourcePath,
            manifestJson,
            enabled,
            existing.version,
          ],
        );
      }
    }

    return { ...existing, enabled };
  }

  async installSkill(
    rawInput: unknown,
    options?: { userId?: string | null; sqlOverride?: SqlClient },
  ): Promise<SkillManifest> {
    const parsed = SkillInstallInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new SkillValidationError(parsed.error.issues[0]?.message || "Invalid skill manifest input.");
    }
    const input = parsed.data;

    let targetFile: string;
    if (input.scope === "workspace") {
      const safe = resolveSafeWorkspacePath(this.workspaceRoot, `.thryvexa/skills/${input.slug}/SKILL.md`);
      targetFile = safe.absolutePath;
    } else {
      targetFile = resolve(this.userHomeDir, ".thryvexa", "skills", input.slug, "SKILL.md");
    }

    mkdirSync(dirname(targetFile), { recursive: true });
    const markdown = serializeSkillMarkdown({
      name: input.name,
      description: input.description,
      category: input.category,
      triggers: input.triggers,
      tags: input.tags,
      tools: input.tools,
      version: input.version,
      instructions: input.instructions,
    });
    writeFileSync(targetFile, markdown, "utf8");

    await this.reloadSkills({
      userId: options?.userId,
      sqlOverride: options?.sqlOverride,
      syncDb: true,
    });

    const installed = await this.getSkill(input.slug, options);
    if (!installed) {
      throw new SkillNotFoundError(input.slug);
    }
    return installed;
  }

  async resolveSkillsPromptBlock(
    slugs: string[],
    options?: { userId?: string | null; sqlOverride?: SqlClient },
  ): Promise<string> {
    if (!slugs.length) return "";
    const normalized = new Set(slugs.map((s) => normalizeSlug(s)));
    const active = await this.listSkills({
      userId: options?.userId,
      sqlOverride: options?.sqlOverride,
      enabledOnly: true,
    });
    const matched = active.filter((skill) => normalized.has(skill.slug));
    if (matched.length === 0) return "";

    return matched
      .map(
        (skill) =>
          `## Skill: ${skill.name} (${skill.slug} v${skill.version})\n${skill.instructions}`.trim(),
      )
      .join("\n\n");
  }
}

let singletonRegistry: SkillRegistry | null = null;

export function getSkillRegistry(options?: SkillRegistryOptions): SkillRegistry {
  if (!singletonRegistry) {
    singletonRegistry = new SkillRegistry({
      watch: process.env.NODE_ENV !== "test",
      ...options,
    });
    return singletonRegistry;
  }
  if (options?.workspaceRoot) {
    singletonRegistry.setWorkspaceRoot(options.workspaceRoot);
  }
  return singletonRegistry;
}

import { z } from "zod";
import {
  FallbackPolicySchema,
  RoutingModeSchema,
  type FallbackPolicy,
  type RoutingMode,
} from "../model-gateway/types.ts";
import { ensureProjectUserProfile, type SqlClient } from "../projects/projects.server.ts";

export const ThemePreferenceSchema = z.enum(["dark", "light", "system"]);
export const AccentColorSchema = z.enum(["lime", "blue", "violet", "emerald", "amber"]);
export const UiDensitySchema = z.enum(["comfortable", "compact"]);
export const ChatModeSchema = z.enum(["ask", "plan", "build", "debug", "review", "agent"]);

export type ThemePreference = z.infer<typeof ThemePreferenceSchema>;
export type AccentColor = z.infer<typeof AccentColorSchema>;
export type UiDensity = z.infer<typeof UiDensitySchema>;
export type IdeChatMode = z.infer<typeof ChatModeSchema>;

export const RoleModelsSchema = z
  .object({
    supervisor: z.string().max(140).optional(),
    planner: z.string().max(140).optional(),
    architect: z.string().max(140).optional(),
    researcher: z.string().max(140).optional(),
    "ui-ux": z.string().max(140).optional(),
    frontend: z.string().max(140).optional(),
    backend: z.string().max(140).optional(),
    database: z.string().max(140).optional(),
    debugger: z.string().max(140).optional(),
    testing: z.string().max(140).optional(),
    browser: z.string().max(140).optional(),
    security: z.string().max(140).optional(),
    "code-review": z.string().max(140).optional(),
    devops: z.string().max(140).optional(),
    documentation: z.string().max(140).optional(),
    assistant: z.string().max(140).optional(),
  })
  .default({});

export const LayoutAndUiPreferencesSchema = z.object({
  theme: ThemePreferenceSchema.default("dark"),
  accent: AccentColorSchema.default("lime"),
  editorFontSize: z.number().int().min(10).max(24).default(13),
  editorFontFamily: z.enum(["JetBrains Mono", "IBM Plex Mono", "Fira Code", "monospace"]).default("JetBrains Mono"),
  editorWordWrap: z.boolean().default(true),
  density: UiDensitySchema.default("comfortable"),
  reducedMotion: z.boolean().default(false),
  autosave: z.boolean().default(false),
  confirmDestructiveActions: z.boolean().default(true),
  language: z.string().min(2).max(16).default("en"),
  defaultWorkspacePath: z.string().max(240).default("."),
  excludedGlobs: z.array(z.string().max(80)).max(20).default(["node_modules", ".git", ".vercel"]),
  maxConcurrentAgents: z.number().int().min(1).max(6).default(3),
  agentTimeoutMs: z.number().int().min(15000).max(300000).default(120000),
  chatDefaultMode: ChatModeSchema.default("agent"),
  fallbackPolicy: FallbackPolicySchema.optional(),
  roleModels: RoleModelsSchema,
  temperature: z.number().min(0).max(1.5).default(0.3),
  outputTokenLimit: z.number().int().min(256).max(16384).default(2400),
  maxRetries: z.number().int().min(0).max(4).default(2),
  ollamaBaseUrl: z
    .string()
    .trim()
    .url("Invalid Ollama Base URL.")
    .refine((u) => u.startsWith("http://") || u.startsWith("https://"), "Ollama Base URL must use http:// or https://")
    .default("http://127.0.0.1:11434"),
  ollamaDefaultModel: z.string().max(140).default(""),
  ollamaFallbackModel: z.string().max(140).default(""),
  ollamaEmbeddingModel: z.string().max(140).default("nomic-embed-text"),
  ollamaNumCtx: z.number().int().min(1024).max(262144).default(8192),
  ollamaTemperature: z.number().min(0).max(2).default(0.2),
  ollamaNumPredict: z.number().int().min(128).max(32768).default(2048),
  ollamaKeepAlive: z.string().max(24).default("5m"),
  ollamaTimeoutMs: z.number().int().min(5000).max(300000).default(60000),
});

export type LayoutAndUiPreferences = z.infer<typeof LayoutAndUiPreferencesSchema>;

export const UpdateUserSettingsSchema = z.object({
  defaultRoutingMode: RoutingModeSchema.optional(),
  defaultModelId: z.string().trim().min(1).max(140).optional(),
  fallbackPolicy: FallbackPolicySchema.optional(),
  dailyTokenQuota: z.number().int().min(1000).max(10_000_000).optional(),
  preferences: LayoutAndUiPreferencesSchema.partial().optional(),
});

export interface UserSettingsRecord {
  userId: string;
  defaultRoutingMode: RoutingMode;
  defaultModelId: string;
  fallbackPolicy: FallbackPolicy;
  dailyTokenQuota: number;
  preferences: LayoutAndUiPreferences;
  updatedAt: string;
}

export const DEFAULT_UI_PREFERENCES: LayoutAndUiPreferences = LayoutAndUiPreferencesSchema.parse({});

async function resolveSql(sqlOverride?: SqlClient): Promise<SqlClient> {
  if (sqlOverride) return sqlOverride;
  const { getSql } = await import("@/lib/db");
  return getSql();
}

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string" && v) return v;
  return new Date().toISOString();
}

function parsePrefs(raw: unknown): LayoutAndUiPreferences {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw) as unknown;
    } catch {
      obj = {};
    }
  }
  const parsed = LayoutAndUiPreferencesSchema.safeParse(obj && typeof obj === "object" ? obj : {});
  const data = parsed.success ? parsed.data : DEFAULT_UI_PREFERENCES;
  return {
    ...data,
    fallbackPolicy: data.fallbackPolicy ?? "auto",
  };
}

export async function getUserSettings(
  user: { id: string; email?: string | null; name?: string | null },
  sqlOverride?: SqlClient,
): Promise<UserSettingsRecord> {
  const sql = await resolveSql(sqlOverride);
  await ensureProjectUserProfile(sql, user);

  const rows = await sql.query<{
    user_id: string;
    default_routing_mode: RoutingMode;
    default_model_id: string;
    layout_preferences: unknown;
    daily_token_quota: number;
    updated_at: unknown;
  }>("select * from ide_user_settings where user_id = $1 limit 1", [user.id]);

  if (rows.length === 0) {
    const inserted = await sql.query<{
      user_id: string;
      default_routing_mode: RoutingMode;
      default_model_id: string;
      layout_preferences: unknown;
      daily_token_quota: number;
      updated_at: unknown;
    }>(
      `insert into ide_user_settings (user_id, default_routing_mode, default_model_id, layout_preferences, daily_token_quota)
       values ($1, 'smart', 'groq-gpt-120b', $2::jsonb, 500000)
       on conflict (user_id) do update set updated_at = ide_user_settings.updated_at
       returning *`,
      [user.id, JSON.stringify(DEFAULT_UI_PREFERENCES)],
    );
    const r = inserted[0];
    const prefs = parsePrefs(r.layout_preferences);
    return {
      userId: r.user_id,
      defaultRoutingMode: r.default_routing_mode,
      defaultModelId: r.default_model_id,
      fallbackPolicy: prefs.fallbackPolicy ?? "auto",
      dailyTokenQuota: Number(r.daily_token_quota) || 500_000,
      preferences: prefs,
      updatedAt: iso(r.updated_at),
    };
  }

  const r = rows[0];
  const prefs = parsePrefs(r.layout_preferences);
  return {
    userId: r.user_id,
    defaultRoutingMode: r.default_routing_mode,
    defaultModelId: r.default_model_id,
    fallbackPolicy: prefs.fallbackPolicy ?? "auto",
    dailyTokenQuota: Number(r.daily_token_quota) || 500_000,
    preferences: prefs,
    updatedAt: iso(r.updated_at),
  };
}

export async function updateUserSettings(
  user: { id: string; email?: string | null; name?: string | null },
  rawInput: unknown,
  sqlOverride?: SqlClient,
): Promise<UserSettingsRecord> {
  const parsed = UpdateUserSettingsSchema.parse(rawInput);
  const current = await getUserSettings(user, sqlOverride);
  const sql = await resolveSql(sqlOverride);

  const nextFallbackPolicy: FallbackPolicy =
    parsed.fallbackPolicy ??
    parsed.preferences?.fallbackPolicy ??
    current.fallbackPolicy ??
    "auto";

  const nextPrefs = LayoutAndUiPreferencesSchema.parse({
    ...current.preferences,
    ...(parsed.preferences ?? {}),
    fallbackPolicy: nextFallbackPolicy,
    roleModels: {
      ...current.preferences.roleModels,
      ...(parsed.preferences?.roleModels ?? {}),
    },
  });

  const rows = await sql.query<{
    user_id: string;
    default_routing_mode: RoutingMode;
    default_model_id: string;
    layout_preferences: unknown;
    daily_token_quota: number;
    updated_at: unknown;
  }>(
    `update ide_user_settings
     set default_routing_mode = $2,
         default_model_id = $3,
         layout_preferences = $4::jsonb,
         daily_token_quota = $5,
         updated_at = now()
     where user_id = $1
     returning *`,
    [
      user.id,
      parsed.defaultRoutingMode ?? current.defaultRoutingMode,
      parsed.defaultModelId ?? current.defaultModelId,
      JSON.stringify(nextPrefs),
      parsed.dailyTokenQuota ?? current.dailyTokenQuota,
    ],
  );

  const r = rows[0];
  const prefs = parsePrefs(r.layout_preferences);
  return {
    userId: r.user_id,
    defaultRoutingMode: r.default_routing_mode,
    defaultModelId: r.default_model_id,
    fallbackPolicy: prefs.fallbackPolicy ?? nextFallbackPolicy,
    dailyTokenQuota: Number(r.daily_token_quota) || 500_000,
    preferences: prefs,
    updatedAt: iso(r.updated_at),
  };
}

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { RoutingMode } from "@/modules/model-gateway/types";
import type {
  AccentColor,
  IdeChatMode,
  LayoutAndUiPreferences,
  ThemePreference,
  UiDensity,
  UserSettingsRecord,
} from "@/modules/settings/user-settings.server";

export interface PreferencesState {
  defaultRoutingMode: RoutingMode;
  defaultModelId: string;
  dailyTokenQuota: number;
  preferences: LayoutAndUiPreferences;
  loaded: boolean;
  saving: boolean;

  setTheme: (theme: ThemePreference) => void;
  setAccent: (accent: AccentColor) => void;
  setDensity: (density: UiDensity) => void;
  updatePreferences: (patch: Partial<LayoutAndUiPreferences>, persistServer?: boolean) => Promise<void>;
  updateModelDefaults: (patch: {
    defaultRoutingMode?: RoutingMode;
    defaultModelId?: string;
    dailyTokenQuota?: number;
  }) => Promise<void>;
  loadFromServer: () => Promise<void>;
  applyDomPreferences: () => void;
}

const DEFAULT_PREFS: LayoutAndUiPreferences = {
  theme: "dark",
  accent: "lime",
  editorFontSize: 13,
  editorFontFamily: "JetBrains Mono",
  editorWordWrap: true,
  density: "comfortable",
  reducedMotion: false,
  autosave: false,
  confirmDestructiveActions: true,
  language: "en",
  defaultWorkspacePath: ".",
  excludedGlobs: ["node_modules", ".git", ".vercel"],
  maxConcurrentAgents: 3,
  agentTimeoutMs: 120000,
  chatDefaultMode: "agent" as IdeChatMode,
  roleModels: {},
  temperature: 0.3,
  outputTokenLimit: 2400,
  maxRetries: 2,
  ollamaBaseUrl: "http://127.0.0.1:11434",
  ollamaDefaultModel: "",
  ollamaFallbackModel: "",
  ollamaEmbeddingModel: "nomic-embed-text",
  ollamaNumCtx: 8192,
  ollamaTemperature: 0.2,
  ollamaNumPredict: 2048,
  ollamaKeepAlive: "5m",
  ollamaTimeoutMs: 60000,
};

function applyPreferencesToDom(prefs: LayoutAndUiPreferences) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const systemDark =
    typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)")?.matches;
  const resolved = prefs.theme === "system" ? (systemDark ? "dark" : "light") : prefs.theme;
  root.classList.toggle("light", resolved === "light");
  root.style.colorScheme = resolved;
  root.dataset.accent = prefs.accent;
  root.dataset.density = prefs.density;
  root.dataset.reducedMotion = prefs.reducedMotion ? "true" : "false";
}

export const usePreferencesStore = create<PreferencesState>()(
  persist(
    (set, get) => ({
      defaultRoutingMode: "smart",
      defaultModelId: "groq-gpt-120b",
      dailyTokenQuota: 500_000,
      preferences: DEFAULT_PREFS,
      loaded: false,
      saving: false,

      applyDomPreferences: () => applyPreferencesToDom(get().preferences),

      setTheme: (theme) => {
        void get().updatePreferences({ theme });
      },

      setAccent: (accent) => {
        void get().updatePreferences({ accent });
      },

      setDensity: (density) => {
        void get().updatePreferences({ density });
      },

      updatePreferences: async (patch, persistServer = true) => {
        const current = get().preferences;
        const next: LayoutAndUiPreferences = {
          ...current,
          ...patch,
          roleModels: {
            ...current.roleModels,
            ...(patch.roleModels ?? {}),
          },
        };
        set({ preferences: next });
        applyPreferencesToDom(next);

        if (!persistServer) return;
        set({ saving: true });
        try {
          const res = await fetch("/api/settings", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ preferences: next }),
          });
          if (res.ok) {
            const data = (await res.json()) as { ok?: boolean; settings?: UserSettingsRecord };
            if (data.ok && data.settings) {
              set({ preferences: data.settings.preferences });
              applyPreferencesToDom(data.settings.preferences);
            }
          }
        } catch {
          /* ignore if offline/anonymous */
        } finally {
          set({ saving: false });
        }
      },

      updateModelDefaults: async (patch) => {
        set((s) => ({
          defaultRoutingMode: patch.defaultRoutingMode ?? s.defaultRoutingMode,
          defaultModelId: patch.defaultModelId ?? s.defaultModelId,
          dailyTokenQuota: patch.dailyTokenQuota ?? s.dailyTokenQuota,
          saving: true,
        }));
        try {
          await fetch("/api/settings", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(patch),
          });
        } catch {
          /* ignore */
        } finally {
          set({ saving: false });
        }
      },

      loadFromServer: async () => {
        try {
          const res = await fetch("/api/settings");
          if (!res.ok) {
            set({ loaded: true });
            applyPreferencesToDom(get().preferences);
            return;
          }
          const data = (await res.json()) as { ok?: boolean; settings?: UserSettingsRecord };
          if (data.ok && data.settings) {
            set({
              defaultRoutingMode: data.settings.defaultRoutingMode,
              defaultModelId: data.settings.defaultModelId,
              dailyTokenQuota: data.settings.dailyTokenQuota,
              preferences: data.settings.preferences,
              loaded: true,
            });
            applyPreferencesToDom(data.settings.preferences);
          }
        } catch {
          set({ loaded: true });
        }
      },
    }),
    {
      name: "nexus-ui-preferences-v1",
      skipHydration: true,
    },
  ),
);

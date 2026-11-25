import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  APP_CATALOG,
  describeWorkspace,
  isAppId,
  isDatadogSite,
  type AppId,
  type DatadogLink,
  type McpServer,
} from "./integrations";
import { uid } from "./utils";

type IntegrationsState = {
  servers: McpServer[];
  apps: AppId[];
  datadog: DatadogLink;
  addServer: (input: { name: string; url: string; token: string }) => string;
  removeServer: (id: string) => void;
  toggleServer: (id: string) => void;
  markServer: (id: string, status: McpServer["status"], detail: string) => void;
  toggleApp: (id: AppId) => void;
  setApps: (ids: AppId[]) => void;
  setDatadog: (patch: Partial<DatadogLink>) => void;
};

const EMPTY_DATADOG: DatadogLink = {
  site: "datadoghq.com",
  apiKey: "",
  appKey: "",
  service: "tyc-ai",
  env: "production",
  attached: false,
  eventPosted: false,
  detail: "",
  checkedAt: null,
};

function clip(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function cleanServer(value: unknown): McpServer | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<McpServer>;
  const url = clip(row.url, 300);
  const name = clip(row.name, 60);
  if (!name || !url) return null;
  const status = row.status === "ok" || row.status === "error" ? row.status : "idle";
  return {
    id: clip(row.id, 40) || uid("mcp"),
    name,
    url,
    token: clip(row.token, 500),
    enabled: row.enabled !== false,
    status,
    detail: clip(row.detail, 180),
    checkedAt: typeof row.checkedAt === "number" ? row.checkedAt : null,
  };
}

export const useIntegrations = create<IntegrationsState>()(
  persist(
    (set, get) => ({
      servers: [],
      apps: [],
      datadog: EMPTY_DATADOG,
      addServer: ({ name, url, token }) => {
        const id = uid("mcp");
        const server: McpServer = {
          id,
          name: name.trim().slice(0, 60) || "MCP server",
          url: url.trim().slice(0, 300),
          token: token.trim().slice(0, 500),
          enabled: true,
          status: "idle",
          detail: "",
          checkedAt: null,
        };
        set({ servers: [server, ...get().servers].slice(0, 20) });
        return id;
      },
      removeServer: (id) => set({ servers: get().servers.filter((server) => server.id !== id) }),
      toggleServer: (id) =>
        set({
          servers: get().servers.map((server) =>
            server.id === id ? { ...server, enabled: !server.enabled } : server,
          ),
        }),
      markServer: (id, status, detail) =>
        set({
          servers: get().servers.map((server) =>
            server.id === id ? { ...server, status, detail: detail.slice(0, 180), checkedAt: Date.now() } : server,
          ),
        }),
      toggleApp: (id) => {
        const apps = get().apps.includes(id) ? get().apps.filter((app) => app !== id) : [...get().apps, id];
        set({ apps });
      },
      setApps: (ids) => set({ apps: ids }),
      setDatadog: (patch) => set({ datadog: { ...get().datadog, ...patch } }),
    }),
    {
      name: "tyc-integrations-v1",
      skipHydration: true,
      partialize: (state) => ({
        servers: state.servers,
        apps: state.apps,
        datadog: state.datadog,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        state.servers = (Array.isArray(state.servers) ? state.servers : [])
          .map(cleanServer)
          .filter((server): server is McpServer => Boolean(server))
          .slice(0, 20);
        state.apps = (Array.isArray(state.apps) ? state.apps : []).filter(
          (id): id is AppId => typeof id === "string" && isAppId(id),
        );
        const saved = state.datadog ?? EMPTY_DATADOG;
        state.datadog = {
          ...EMPTY_DATADOG,
          site: isDatadogSite(saved.site) ? saved.site : EMPTY_DATADOG.site,
          apiKey: clip(saved.apiKey, 200),
          appKey: clip(saved.appKey, 200),
          service: clip(saved.service, 40) || "tyc-ai",
          env: clip(saved.env, 40) || "production",
          attached: Boolean(saved.attached),
          eventPosted: Boolean(saved.eventPosted),
          detail: clip(saved.detail, 180),
          checkedAt: typeof saved.checkedAt === "number" ? saved.checkedAt : null,
        };
      },
    },
  ),
);

export const ALL_APP_IDS: AppId[] = APP_CATALOG.map((app) => app.id);

export function currentWorkspaceBrief() {
  const state = useIntegrations.getState();
  return describeWorkspace({
    apps: state.apps,
    servers: state.servers,
    datadog: state.datadog,
  });
}

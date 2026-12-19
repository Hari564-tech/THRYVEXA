import { useEffect, useState } from "react";
import {
  Activity,
  Bot,
  CheckCircle2,
  Cpu,
  ExternalLink,
  FileText,
  GitBranch,
  Layers,
  Rocket,
  ShieldCheck,
  Sparkles,
  TestTube2,
  Wrench,
} from "lucide-react";
import {
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useIdeStore } from "@/lib/ide-store";
import { useTYC } from "@/lib/store";
import { cn, formatCompact } from "@/lib/utils";
import { SPECIALIZED_AGENTS } from "@/modules/agents/catalog";
import { DEFAULT_MODEL_CATALOG } from "@/modules/model-gateway/registry";
import { ModelProvidersVaultPanel } from "@/components/settings/ModelProvidersVaultPanel";
import { DeployReadinessPanel } from "@/components/ide/DeployReadinessPanel";
import { GitSyncPanel } from "@/components/ide/GitSyncPanel";
import type { RoutingMode } from "@/modules/model-gateway/types";

function ViewFrame({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <section className="custom-scroll min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto w-full max-w-5xl space-y-6">
        <div className="border-b border-line pb-4">
          <h1 className="text-xl font-semibold tracking-tight text-ink sm:text-2xl">{title}</h1>
          <p className="mt-1 text-sm text-mist">{subtitle}</p>
        </div>
        {children}
      </div>
    </section>
  );
}

export function AgentsDirectoryView() {
  const [selectedId, setSelectedId] = useState(SPECIALIZED_AGENTS[0].id);
  const selected = SPECIALIZED_AGENTS.find((a) => a.id === selectedId) ?? SPECIALIZED_AGENTS[0];
  const setView = useTYC((s) => s.setView);
  const setRightTab = useIdeStore((s) => s.setRightTab);
  const setIntelligenceTab = useIdeStore((s) => s.setIntelligenceTab);

  return (
    <ViewFrame
      title="Autonomous Agent Roster (15 Specialists)"
      subtitle="Typed agent definitions, prompt-injection security preambles, scoped tool permissions, and bounded execution budgets."
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
        <div className="space-y-1.5">
          {SPECIALIZED_AGENTS.map((agent) => (
            <button
              key={agent.id}
              type="button"
              onClick={() => setSelectedId(agent.id)}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors",
                selected.id === agent.id
                  ? "border-accent/50 bg-raised text-ink"
                  : "border-line bg-panel text-mist hover:bg-raised hover:text-ink",
              )}
            >
              <div className="min-w-0">
                <div className="text-sm font-medium text-ink">{agent.name}</div>
                <div className="truncate text-xs text-mist">{agent.role}</div>
              </div>
              <span className="shrink-0 rounded border border-line bg-void px-1.5 py-0.5 font-mono text-[10px] uppercase">
                {agent.defaultRoutingMode}
              </span>
            </button>
          ))}
        </div>

        <div className="space-y-4 rounded-2xl border border-line bg-panel p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <span className="font-mono text-[11px] text-accent uppercase">{selected.id}</span>
              <h2 className="mt-0.5 text-lg font-semibold text-ink">{selected.name}</h2>
              <p className="mt-1 text-xs text-mist">{selected.description}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (typeof window !== "undefined") {
                  try {
                    window.sessionStorage.setItem("thryvexa:selected-agent", selected.id);
                  } catch {
                    /* ignore */
                  }
                  window.dispatchEvent(
                    new CustomEvent("thryvexa:select-agent", {
                      detail: { agentId: selected.id },
                    }),
                  );
                }
                setRightTab("intelligence");
                setIntelligenceTab("chat");
                setView("ide");
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-medium text-accent-fg hover:opacity-90"
            >
              <Sparkles className="size-3.5" />
              Open in IDE Chat
            </button>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <div className="rounded-lg border border-line bg-void p-2.5">
              <div className="text-[11px] text-dim">Max Iterations</div>
              <div className="mt-0.5 font-mono text-sm text-ink">{selected.maxIterations}</div>
            </div>
            <div className="rounded-lg border border-line bg-void p-2.5">
              <div className="text-[11px] text-dim">Timeout</div>
              <div className="mt-0.5 font-mono text-sm text-ink">{Math.round(selected.timeoutMs / 1000)}s</div>
            </div>
            <div className="rounded-lg border border-line bg-void p-2.5">
              <div className="text-[11px] text-dim">Failure Policy</div>
              <div className="mt-0.5 font-mono text-xs text-ink">{selected.failurePolicy}</div>
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-mist">Scoped Tool Permissions</div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {selected.toolPermissions.map((perm) => (
                <span key={perm} className="rounded-md border border-line bg-void px-2 py-1 font-mono text-[11px] text-ink">
                  {perm}
                </span>
              ))}
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-mist">Input / Output Contracts</div>
            <div className="mt-2 space-y-1.5 rounded-lg border border-line bg-void p-3 font-mono text-[11px] text-mist">
              <div>
                <span className="text-accent">IN: </span>
                {selected.inputSchemaSummary}
              </div>
              <div>
                <span className="text-violet">OUT: </span>
                {selected.outputSchemaSummary}
              </div>
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-mist">System Prompt & Security Preamble</div>
            <pre className="custom-scroll mt-2 max-h-48 overflow-y-auto rounded-lg border border-line bg-void p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-mist">
              {selected.systemPrompt}
            </pre>
          </div>
        </div>
      </div>
    </ViewFrame>
  );
}

export function MarketplaceView() {
  const setView = useTYC((s) => s.setView);

  return (
    <ViewFrame
      title="Agent Templates & Marketplace"
      subtitle="Built-in, audited THRYVEXA agent blueprints and DB-backed Custom Agent Builder ready locally."
    >
      <div className="rounded-xl border border-line bg-panel p-4 text-xs text-mist">
        Create and version DB-backed Custom Agents under <strong className="text-ink">Agents</strong>, with strict per-user isolation and tool permissions.
        No simulated marketplace installers are included. Below are the 15 operational specifications currently registered in <code className="text-ink">src/modules/agents/catalog.ts</code>.
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {SPECIALIZED_AGENTS.map((agent) => (
          <div key={agent.id} className="flex flex-col justify-between rounded-xl border border-line bg-panel p-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink">
                  <Bot className="size-4 text-accent" />
                  {agent.name}
                </span>
                <span className="rounded bg-void px-1.5 py-0.5 font-mono text-[10px] text-ok">Built-in</span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-mist">{agent.description}</p>
            </div>
            <div className="mt-4 flex items-center justify-between border-t border-line pt-3">
              <span className="font-mono text-[10px] text-dim">{agent.toolPermissions.length} scoped tools</span>
              <button
                type="button"
                onClick={() => setView("agents")}
                className="text-xs font-medium text-accent hover:underline"
              >
                Inspect spec
              </button>
            </div>
          </div>
        ))}
      </div>
    </ViewFrame>
  );
}

const ROUTING_MODES: { id: RoutingMode; label: string; desc: string }[] = [
  { id: "smart", label: "Smart Mode", desc: "Balances task complexity, tool capabilities, and cost automatically." },
  { id: "expert", label: "Expert Mode", desc: "Pins execution strictly to your selected model identifier." },
  { id: "budget", label: "Budget Mode", desc: "Prefers free/low-cost models while respecting capability requirements." },
  { id: "quality", label: "Quality Mode", desc: "Selects flagship reasoning & coding models across configured providers." },
  { id: "fallback", label: "Fallback Mode", desc: "Routes sequentially down an eligible fallback chain on errors." },
];

export function ModelsGatewayView() {
  const routingMode = useIdeStore((s) => s.routingMode);
  const setRoutingMode = useIdeStore((s) => s.setRoutingMode);
  const byokKeyMasked = useIdeStore((s) => s.byokKeyMasked);
  const byokStatus = useIdeStore((s) => s.byokStatus);
  const byokTesting = useIdeStore((s) => s.byokTesting);
  const testAndSaveByokKey = useIdeStore((s) => s.testAndSaveByokKey);
  const clearByokKey = useIdeStore((s) => s.clearByokKey);
  const liveModels = useIdeStore((s) => s.liveModels);
  const liveModelsSynced = useIdeStore((s) => s.liveModelsSynced);
  const liveModelsLoading = useIdeStore((s) => s.liveModelsLoading);
  const syncOpenRouterModels = useIdeStore((s) => s.syncOpenRouterModels);
  const model = useTYC((s) => s.model);
  const setModel = useTYC((s) => s.setModel);

  const [keyInput, setKeyInput] = useState("");
  const [filterQ, setFilterQ] = useState("");
  const [capFilter, setCapFilter] = useState<"all" | "free" | "tools" | "reasoning">("all");

  const catalog = liveModels.length > 0 ? liveModels : DEFAULT_MODEL_CATALOG;
  const filteredModels = catalog.filter((m) => {
    if (capFilter === "free" && !m.pricing.isFreeTier) return false;
    if (capFilter === "tools" && !m.capabilities.toolCalling) return false;
    if (capFilter === "reasoning" && !m.capabilities.reasoning) return false;
    if (filterQ.trim()) {
      const q = filterQ.trim().toLowerCase();
      return m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q) || m.provider.includes(q);
    }
    return true;
  });

  const handleSaveKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyInput.trim()) return;
    const ok = await testAndSaveByokKey(keyInput);
    if (ok) setKeyInput("");
  };

  return (
    <ViewFrame
      title="OpenRouter BYOK & Model Gateway"
      subtitle="Session-only BYOK credentials (never persisted to disk/database), live OpenRouter /api/v1/models catalog, capability filtering, and multi-provider fallback routing."
    >
      <div className="rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-ink">OpenRouter BYOK Key Vault (Session-Only)</h2>
            <p className="text-xs text-mist">
              Stored exclusively in browser session memory and sent via `x-openrouter-key`. Zero plaintext storage in SQL or localStorage.
            </p>
          </div>
          {byokKeyMasked ? (
            <span className="rounded border border-ok/40 bg-ok/10 px-2 py-0.5 font-mono text-[11px] text-ok">
              Active BYOK: {byokKeyMasked}
            </span>
          ) : (
            <span className="rounded border border-line bg-void px-2 py-0.5 font-mono text-[11px] text-mist">
              Using server Groq/Gemini keys
            </span>
          )}
        </div>

        <form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={(e) => void handleSaveKey(e)}>
          <input
            type="password"
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            placeholder="sk-or-v1-... (Enter OpenRouter API key)"
            autoComplete="off"
            className="h-9 flex-1 rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none placeholder:text-dim focus:border-accent"
          />
          <button
            type="submit"
            disabled={byokTesting || !keyInput.trim()}
            className="h-9 shrink-0 rounded-lg bg-accent px-4 text-xs font-medium text-accent-fg disabled:opacity-40"
          >
            {byokTesting ? "Verifying..." : "Test & Enable Key"}
          </button>
          {byokKeyMasked ? (
            <button
              type="button"
              onClick={() => void clearByokKey()}
              className="h-9 shrink-0 rounded-lg border border-line bg-void px-3 text-xs text-mist hover:bg-raised hover:text-danger"
            >
              Clear Session Key
            </button>
          ) : null}
        </form>

        {byokStatus ? (
          <div
            className={cn(
              "mt-2.5 rounded-lg border px-3 py-2 text-xs",
              byokStatus.ok ? "border-ok/30 bg-ok/5 text-ok" : "border-danger/40 bg-danger/10 text-danger",
            )}
          >
            {byokStatus.ok
              ? `Verified (${byokStatus.label ?? "OpenRouter"}) · ${byokStatus.isFreeTier ? "Free Tier" : "Credit Account"}${byokStatus.limitRemainingUsd != null ? ` · $${byokStatus.limitRemainingUsd.toFixed(2)} remaining` : ""}`
              : byokStatus.error || "Key check failed."}
          </div>
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {ROUTING_MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setRoutingMode(m.id)}
            className={cn(
              "rounded-xl border p-3 text-left transition-colors",
              routingMode === m.id
                ? "border-accent bg-raised text-ink"
                : "border-line bg-panel text-mist hover:bg-raised",
            )}
          >
            <div className="text-xs font-semibold text-ink">{m.label}</div>
            <p className="mt-1 text-[11px] leading-snug text-mist">{m.desc}</p>
          </button>
        ))}
      </div>

      <div className="rounded-2xl border border-line bg-panel p-4">
        <ModelProvidersVaultPanel />
      </div>

      <div className="space-y-3 rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(["all", "free", "tools", "reasoning"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setCapFilter(f)}
                className={cn(
                  "rounded-md border px-2.5 py-1 text-xs capitalize",
                  capFilter === f
                    ? "border-accent bg-accent/10 text-ink"
                    : "border-line bg-void text-mist hover:text-ink",
                )}
              >
                {f === "free" ? "Free Tier ($0)" : f}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <input
              value={filterQ}
              onChange={(e) => setFilterQ(e.target.value)}
              placeholder="Filter models..."
              className="h-8 w-48 rounded-md border border-line bg-void px-2.5 text-xs text-ink outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={() => void syncOpenRouterModels()}
              disabled={liveModelsLoading}
              className="h-8 rounded-md border border-line bg-void px-3 text-xs font-medium text-ink hover:bg-raised disabled:opacity-50"
            >
              {liveModelsLoading ? "Syncing..." : liveModelsSynced ? "Re-sync OpenRouter" : "Sync OpenRouter /models"}
            </button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-line bg-void">
          <table className="w-full min-w-[640px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-line bg-panel text-[11px] text-dim uppercase">
                <th className="px-4 py-2.5">Model</th>
                <th className="px-4 py-2.5">Provider</th>
                <th className="px-4 py-2.5">Context</th>
                <th className="px-4 py-2.5">Capabilities</th>
                <th className="px-4 py-2.5">Catalog $/1M (In / Out)</th>
                <th className="px-4 py-2.5">Select</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {filteredModels.slice(0, 60).map((m) => (
                <tr key={m.id} className="hover:bg-raised/40">
                  <td className="px-4 py-2.5 font-mono text-ink">{m.id}</td>
                  <td className="px-4 py-2.5 text-mist uppercase">{m.provider}</td>
                  <td className="px-4 py-2.5 font-mono text-mist">{formatCompact(m.capabilities.contextWindow)}</td>
                  <td className="px-4 py-2.5 font-mono text-[11px] text-mist">
                    {[
                      m.capabilities.toolCalling ? "tools" : null,
                      m.capabilities.structuredOutput ? "json" : null,
                      m.capabilities.vision ? "vision" : null,
                      m.capabilities.reasoning ? "reason" : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "text"}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-mist">
                    {m.pricing.isFreeTier
                      ? "Free"
                      : `$${m.pricing.promptPer1MUsd.toFixed(2)} / $${m.pricing.completionPer1MUsd.toFixed(2)}`}
                  </td>
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => setModel(m.id)}
                      className={cn(
                        "rounded px-2 py-1 text-[11px]",
                        model === m.id ? "bg-accent text-accent-fg" : "bg-panel text-mist hover:text-ink",
                      )}
                    >
                      {model === m.id ? "Selected" : "Use"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </ViewFrame>
  );
}

export function SkillsExplorerView() {
  const ideStatus = useIdeStore((s) => s.ideStatus);
  const openFile = useIdeStore((s) => s.openFile);
  const setView = useTYC((s) => s.setView);

  const grokSkills = ideStatus?.skills?.grokSkills ?? [];
  const agentRules = ideStatus?.skills?.agentRules ?? [];

  const openSkill = (path: string) => {
    setView("ide");
    void openFile(path);
  };

  return (
    <ViewFrame
      title="Workspace Skills & Engineering Rules"
      subtitle="Inspect project-scoped `.agents/rules/` and `.grok/skills/` markdown contracts directly in Monaco."
    >
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <ShieldCheck className="size-4 text-violet" />
            <span>Project Rules (.agents/rules)</span>
          </div>
          <div className="mt-3 space-y-1.5">
            {agentRules.length === 0 ? (
              <p className="text-xs text-mist">No rules discovered.</p>
            ) : (
              agentRules.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => openSkill(`.agents/rules/${name}`)}
                  className="flex w-full items-center justify-between rounded-lg border border-line bg-void px-3 py-2 text-left text-xs hover:bg-raised"
                >
                  <span className="font-mono text-ink">{name}</span>
                  <ExternalLink className="size-3.5 text-mist" />
                </button>
              ))
            )}
          </div>
        </div>

        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <Wrench className="size-4 text-accent" />
            <span>Workspace Skills (.grok/skills)</span>
          </div>
          <div className="mt-3 space-y-1.5">
            {grokSkills.length === 0 ? (
              <p className="text-xs text-mist">No workspace skill folders discovered.</p>
            ) : (
              grokSkills.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => openSkill(`.grok/skills/${name}/SKILL.md`)}
                  className="flex w-full items-center justify-between rounded-lg border border-line bg-void px-3 py-2 text-left text-xs hover:bg-raised"
                >
                  <span className="font-mono text-ink">{name}</span>
                  <FileText className="size-3.5 text-mist" />
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    </ViewFrame>
  );
}

export function GitHubPanelView() {
  const ideStatus = useIdeStore((s) => s.ideStatus);
  const loadStatus = useIdeStore((s) => s.loadStatus);
  const openFile = useIdeStore((s) => s.openFile);
  const setView = useTYC((s) => s.setView);

  return (
    <ViewFrame
      title="Git & GitHub Repository State"
      subtitle="Live repository branch, changed files, local commits, and approval-gated GitHub pushes/PRs."
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="text-xs text-mist">Current Branch</div>
          <div className="mt-1 flex items-center gap-2 font-mono text-sm font-medium text-ink">
            <GitBranch className="size-4 text-accent" />
            {ideStatus?.branch ?? "Loading..."}
          </div>
        </div>
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="text-xs text-mist">HEAD Commit</div>
          <div className="mt-1 font-mono text-sm font-medium text-ink">{ideStatus?.headSha ?? "—"}</div>
        </div>
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="text-xs text-mist">Working Tree</div>
          <div className="mt-1 font-mono text-sm font-medium text-ink">
            {ideStatus ? `${ideStatus.dirtyCount} changed file(s)` : "—"}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-line bg-panel p-4">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-ink">Modified & Untracked Files</span>
          <button
            type="button"
            onClick={() => void loadStatus()}
            className="rounded-lg border border-line bg-void px-3 py-1 text-xs text-mist hover:text-ink"
          >
            Refresh git status
          </button>
        </div>
        <div className="mt-3 space-y-1 font-mono text-xs">
          {!ideStatus || ideStatus.changedFiles.length === 0 ? (
            <p className="text-mist">Working tree clean or loading.</p>
          ) : (
            ideStatus.changedFiles.map((line) => {
              const filePath = line.slice(3).trim();
              return (
                <button
                  key={line}
                  type="button"
                  onClick={() => {
                    setView("ide");
                    void openFile(filePath);
                  }}
                  className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-raised"
                >
                  <span className="text-ink">{line}</span>
                  <span className="text-[11px] text-accent">Inspect in Editor</span>
                </button>
              );
            })
          )}
        </div>
      </div>

      <GitSyncPanel />
    </ViewFrame>
  );
}

const ACCEPTANCE_TESTS = [
  "TEST 1: User registers & signs in (M3)",
  "TEST 2: User creates a project (TYC Projects ready; DB scope M3)",
  "TEST 3: User adds OpenRouter API key (M4)",
  "TEST 4: Platform validates key without exposing it (redactSecrets M1; probe M4)",
  "TEST 5-6: Model discovery & selection (Catalog M1; live M4)",
  "TEST 7-10: Supervisor DAG & workspace file creation (DAG M1; runtime M5/M7)",
  "TEST 11-12: Local runner executes approved build/start (Policy M1; runner M8)",
  "TEST 13-16: Browser QA & debugger auto-repair loop (M9/M10)",
  "TEST 17-20: Diff review, GitHub export, isolation & secret safety (Partial M1 -> M13)",
];

export function TestingView() {
  const openFile = useIdeStore((s) => s.openFile);
  const setView = useTYC((s) => s.setView);
  const setBottomTab = useIdeStore((s) => s.setBottomTab);
  const executeTerminalCommand = useIdeStore((s) => s.executeTerminalCommand);
  const runnerExecuting = useIdeStore((s) => s.runnerExecuting);

  const runLiveSuite = (cmd: string) => {
    setView("ide");
    setBottomTab("terminal");
    void executeTerminalCommand(cmd, false);
  };

  return (
    <ViewFrame
      title="Testing & Acceptance Matrix"
      subtitle="Run live workspace verification (`npm run typecheck`, `npm run lint`, `npm test`) via the restricted runner or inspect audit coverage."
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="flex items-center gap-2 text-sm font-medium text-ink">
            <TestTube2 className="size-4 text-ok" />
            <span>Active Automated Suites</span>
          </div>
          <ul className="mt-3 space-y-1.5 font-mono text-xs text-mist">
            <li>• `src/modules/security/security.test.ts`</li>
            <li>• `src/modules/orchestrator/orchestrator-runtime.test.ts`</li>
            <li>• `src/modules/file-system/workspace-writer.test.ts`</li>
            <li>• `src/modules/terminal/runner.test.ts` &amp; `project-context/context.test.ts`</li>
            <li>• `src/modules/db/migration.test.ts` &amp; `src/modules/projects/projects.test.ts`</li>
          </ul>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runnerExecuting}
              onClick={() => runLiveSuite("npm run typecheck")}
              className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg disabled:opacity-40"
            >
              Run Typecheck Now
            </button>
            <button
              type="button"
              onClick={() => {
                setView("ide");
                void openFile("PROGRESS.md");
              }}
              className="rounded-lg border border-line bg-void px-3 py-1.5 text-xs text-ink hover:bg-raised"
            >
              Open PROGRESS.md
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="flex items-center gap-2 text-sm font-medium text-ink">
            <CheckCircle2 className="size-4 text-accent" />
            <span>Beta Acceptance Roadmap (TEST 1–20)</span>
          </div>
          <ul className="mt-3 space-y-1 text-xs text-mist">
            {ACCEPTANCE_TESTS.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      </div>
    </ViewFrame>
  );
}

export function DeploymentView() {
  const ideStatus = useIdeStore((s) => s.ideStatus);
  const setView = useTYC((s) => s.setView);
  const [report, setReport] = useState<{
    ok?: boolean;
    buildArtifactsReady?: boolean;
    secretFindings?: string[];
    checks?: { name: string; ok: boolean; detail: string }[];
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [logOut, setLogOut] = useState<string>("");

  const loadReadiness = async () => {
    setBusy("check");
    try {
      const res = await fetch("/api/deploy/readiness");
      const data = await res.json();
      setReport(data);
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    void loadReadiness();
  }, []);

  const runAction = async (kind: "build" | "health" | "prepare") => {
    setBusy(kind);
    setLogOut("");
    try {
      if (kind === "build") {
        const res = await fetch("/api/runner", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ command: "npm run build" }),
        });
        const data = await res.json();
        setLogOut(data.ok ? `Build passed cleanly:\n${data.stdout || ""}` : `Build failed:\n${data.stderr || data.error || ""}`);
        await loadReadiness();
      } else if (kind === "health") {
        const res = await fetch("/api/deploy/readiness", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "health_probe" }),
        });
        const data = await res.json();
        setLogOut(JSON.stringify(data, null, 2));
      } else {
        const res = await fetch("/api/deploy/readiness", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "prepare_publish", approved: true }),
        });
        const data = await res.json();
        setLogOut(
          data.ok
            ? `${data.message}\n\nCloudflare command:\n${data.cloudflareCommand}\n\nVercel command:\nnpx vercel --prod`
            : data.error || "Preflight publish checks did not pass.",
        );
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <ViewFrame
      title="Deployment Center & Production Preflight"
      subtitle="Run real workspace preflight checks, build production assets, probe server health, and publish via GitHub / Cloudflare / Vercel."
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="flex items-center gap-2 text-xs text-mist">
            <Layers className="size-4 text-accent" />
            <span>Build Artifacts</span>
          </div>
          <div className="mt-1.5 text-sm font-semibold text-ink">
            {report?.buildArtifactsReady ? "Built (.vercel/output ready)" : "Not built yet — run Build"}
          </div>
        </div>
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="flex items-center gap-2 text-xs text-mist">
            <Cpu className="size-4 text-violet" />
            <span>Database Target</span>
          </div>
          <div className="mt-1.5 text-sm font-semibold text-ink">
            {ideStatus?.database === "neon" ? "Neon / Postgres" : "PGLite Local + SQL Migrations"}
          </div>
        </div>
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="flex items-center gap-2 text-xs text-mist">
            <Rocket className={cn("size-4", report?.ok ? "text-ok" : "text-amber-300")} />
            <span>Readiness Gate</span>
          </div>
          <div className={cn("mt-1.5 text-sm font-semibold", report?.ok ? "text-ok" : "text-ink")}>
            {report ? (report.ok ? "All Preflight Checks Passed" : "Needs Attention") : "Checking..."}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void loadReadiness()}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-xs text-ink hover:bg-raised disabled:opacity-50"
        >
          {busy === "check" ? "Checking..." : "Refresh Preflight"}
        </button>
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void runAction("build")}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-fg disabled:opacity-50"
        >
          {busy === "build" ? "Building..." : "1. Build Production Bundle"}
        </button>
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void runAction("health")}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-xs text-ink hover:bg-raised disabled:opacity-50"
        >
          {busy === "health" ? "Probing..." : "2. Probe /api/health"}
        </button>
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void runAction("prepare")}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ok/40 bg-ok/15 px-3 text-xs font-medium text-ok hover:bg-ok/25 disabled:opacity-50"
        >
          {busy === "prepare" ? "Preparing..." : "3. Prepare & Get Publish Command"}
        </button>
        <button
          type="button"
          onClick={() => setView("github")}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-void px-3 text-xs text-mist hover:bg-raised hover:text-ink"
        >
          <GitBranch className="size-3.5" />
          Open GitHub Sync & Push
        </button>
      </div>

      {report?.checks?.length ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {report.checks.map((c) => (
            <div key={c.name} className="rounded-xl border border-line bg-panel p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-ink">{c.name}</span>
                <span className={cn("font-mono text-[11px]", c.ok ? "text-ok" : "text-danger")}>
                  {c.ok ? "PASS" : "FAIL"}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-mist">{c.detail}</p>
            </div>
          ))}
        </div>
      ) : null}

      {logOut ? (
        <pre className="custom-scroll max-h-60 overflow-auto rounded-xl border border-line bg-void p-3 font-mono text-[11px] whitespace-pre-wrap text-ink">
          {logOut}
        </pre>
      ) : null}

      <DeployReadinessPanel />
    </ViewFrame>
  );
}

export function AnalyticsView() {
  const tokensUsed = useTYC((s) => s.tokensUsed);
  const lastLatency = useTYC((s) => s.lastLatency);
  const ideStatus = useIdeStore((s) => s.ideStatus);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const chartData = DEFAULT_MODEL_CATALOG.filter((m) => m.pricing.completionPer1MUsd > 0).map((m) => ({
    name: m.id.split("/").pop()?.slice(0, 14) ?? m.id,
    inCost: m.pricing.promptPer1MUsd,
    outCost: m.pricing.completionPer1MUsd,
  }));

  return (
    <ViewFrame
      title="Usage & Cost Telemetry"
      subtitle="Recorded session and database token usage plus catalog model pricing comparison."
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="text-xs text-mist">Session Tokens Recorded</div>
          <div className="mt-1 font-mono text-lg font-semibold text-ink">{formatCompact(tokensUsed)}</div>
        </div>
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="text-xs text-mist">Server DB Usage Log</div>
          <div className="mt-1 font-mono text-lg font-semibold text-ink">
            {formatCompact(ideStatus?.tokens ?? 0)} tokens
          </div>
        </div>
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="text-xs text-mist">Last Response Latency</div>
          <div className="mt-1 font-mono text-lg font-semibold text-ink">
            {lastLatency !== null ? `${lastLatency.toFixed(2)}s` : "Usage unavailable"}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-line bg-panel p-4">
        <div className="mb-3 flex items-center gap-2 text-xs font-medium text-mist">
          <Activity className="size-4 text-accent" />
          <span>Catalog Model Pricing ($ USD per 1M Output Tokens)</span>
        </div>
        <div className="h-64 w-full">
          {mounted ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} />
                <YAxis stroke="#94a3b8" fontSize={11} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0c111c",
                    borderColor: "#1e273a",
                    color: "#eef2f8",
                    fontSize: "12px",
                  }}
                />
                <Bar dataKey="outCost" fill="#3b82f6" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="grid h-full place-items-center text-xs text-mist">Preparing chart...</div>
          )}
        </div>
      </div>
    </ViewFrame>
  );
}

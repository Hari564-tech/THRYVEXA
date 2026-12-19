import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { ApprovalInlineBanner } from "@/components/ide/ApprovalInlineBanner";
import { cn } from "@/lib/utils";
import type { DeploymentReadinessReport } from "@/modules/deploy/readiness.server";
import type {
  ApprovalRecord,
  DeploymentEnvironment,
  DeploymentRecord,
  DeploymentTarget,
  ProjectEnvVarSummary,
} from "@/modules/shared/contracts";

const DEPLOY_TARGETS: Array<{ id: DeploymentTarget; label: string }> = [
  { id: "vercel", label: "Vercel" },
  { id: "netlify", label: "Netlify" },
  { id: "cloudflare", label: "Cloudflare Pages" },
  { id: "docker", label: "Docker" },
  { id: "github", label: "GitHub CI" },
];

export function DeployReadinessPanel() {
  const [report, setReport] = useState<DeploymentReadinessReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [probeUrl, setProbeUrl] = useState("");
  const [probeResult, setProbeResult] = useState<{
    ok: boolean;
    status: number;
    latencyMs: number;
    url: string;
    health?: Record<string, unknown>;
    error?: string;
  } | null>(null);
  const [probing, setProbing] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [publishSummary, setPublishSummary] = useState<string | null>(null);

  // Deployment Engine state
  const [target, setTarget] = useState<DeploymentTarget>("vercel");
  const [environment, setEnvironment] = useState<DeploymentEnvironment>("preview");
  const [projectName, setProjectName] = useState("");
  const [siteId, setSiteId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [imageName, setImageName] = useState("");
  const [githubOwner, setGithubOwner] = useState("");
  const [githubRepo, setGithubRepo] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [deploying, setDeploying] = useState(false);
  const [deployments, setDeployments] = useState<DeploymentRecord[]>([]);
  const [selectedDeployment, setSelectedDeployment] = useState<DeploymentRecord | null>(null);
  const [pendingDeployPayloads, setPendingDeployPayloads] = useState<
    Record<string, Record<string, unknown>>
  >({});

  // Encrypted Env Vars state
  const [envVars, setEnvVars] = useState<ProjectEnvVarSummary[]>([]);
  const [newEnvKey, setNewEnvKey] = useState("");
  const [newEnvValue, setNewEnvValue] = useState("");
  const [savingEnv, setSavingEnv] = useState(false);

  const loadReadiness = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/deploy/readiness");
      const data = (await res.json()) as DeploymentReadinessReport & { error?: string };
      if (!res.ok) {
        setError(data.error || "Sign in to run deployment readiness diagnostics.");
        return;
      }
      setReport(data);
    } catch {
      setError("Failed to query /api/deploy/readiness.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDeployments = useCallback(async () => {
    try {
      const res = await fetch("/api/deploy/execute");
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; deployments?: DeploymentRecord[] };
      if (data.ok && Array.isArray(data.deployments)) {
        setDeployments(data.deployments);
        setSelectedDeployment((prev) => {
          if (!prev) return data.deployments?.[0] ?? null;
          return data.deployments?.find((d) => d.id === prev.id) ?? data.deployments?.[0] ?? null;
        });
      }
    } catch {
      /* ignore unauthenticated */
    }
  }, []);

  const loadEnvVars = useCallback(async () => {
    try {
      const params = new URLSearchParams({ target, environment });
      const res = await fetch(`/api/deploy/env?${params.toString()}`);
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; envVars?: ProjectEnvVarSummary[] };
      if (data.ok && Array.isArray(data.envVars)) {
        setEnvVars(data.envVars);
      }
    } catch {
      /* ignore */
    }
  }, [target, environment]);

  useEffect(() => {
    void loadReadiness();
    void loadDeployments();
  }, [loadReadiness, loadDeployments]);

  useEffect(() => {
    void loadEnvVars();
  }, [loadEnvVars]);

  const buildDeployPayload = () => ({
    target,
    environment,
    ...(projectName.trim() ? { projectName: projectName.trim() } : {}),
    ...(siteId.trim() ? { siteId: siteId.trim() } : {}),
    ...(accountId.trim() ? { accountId: accountId.trim() } : {}),
    ...(imageName.trim() ? { imageName: imageName.trim() } : {}),
    ...(githubOwner.trim() ? { githubOwner: githubOwner.trim() } : {}),
    ...(githubRepo.trim() ? { githubRepo: githubRepo.trim() } : {}),
    ...(tokenInput.trim() ? { token: tokenInput.trim() } : {}),
  });

  const executeDeployRequest = async (payload: Record<string, unknown>, approvalId?: string) => {
    setDeploying(true);
    setError("");
    try {
      const res = await fetch("/api/deploy/execute", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(approvalId ? { ...payload, approvalId } : payload),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        requiresApproval?: boolean;
        approvalId?: string;
        deployment?: DeploymentRecord;
        error?: string;
      };
      if (res.status === 409 && data.requiresApproval && data.approvalId) {
        setPendingDeployPayloads((prev) => ({
          ...prev,
          [data.approvalId!]: payload,
        }));
        if (data.deployment) {
          setSelectedDeployment(data.deployment);
        }
        window.dispatchEvent(new CustomEvent("thryvexa:approval-required"));
        toast.info("Production deployment paused for HITL approval.");
        await loadDeployments();
        return;
      }
      if (data.deployment) {
        setSelectedDeployment(data.deployment);
      }
      await loadDeployments();
      if (!res.ok || !data.ok) {
        setError(data.error || data.deployment?.error || "Deployment failed.");
        return;
      }
      toast.success(
        `Deployed (${data.deployment?.target}:${data.deployment?.environment})`,
      );
      setTokenInput("");
    } finally {
      setDeploying(false);
    }
  };

  const handleDeployApprovalDecided = async (approval: ApprovalRecord) => {
    if (approval.status !== "approved") {
      await loadDeployments();
      return;
    }
    const savedPayload = pendingDeployPayloads[approval.id] ?? buildDeployPayload();
    await executeDeployRequest(savedPayload, approval.id);
    setPendingDeployPayloads((prev) => {
      const next = { ...prev };
      delete next[approval.id];
      return next;
    });
  };

  const handleSaveEnvVar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEnvKey.trim() || !newEnvValue) return;
    setSavingEnv(true);
    setError("");
    try {
      const res = await fetch("/api/deploy/env", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          target,
          environment,
          envKey: newEnvKey.trim(),
          value: newEnvValue,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error || "Failed to save encrypted environment variable.");
        return;
      }
      toast.success(`Saved encrypted env var ${newEnvKey.trim()}`);
      setNewEnvKey("");
      setNewEnvValue("");
      await loadEnvVars();
    } finally {
      setSavingEnv(false);
    }
  };

  const handleDeleteEnvVar = async (envKey: string) => {
    const res = await fetch("/api/deploy/env", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ target, environment, envKey }),
    });
    if (res.ok) {
      toast.success(`Removed ${envKey}`);
      await loadEnvVars();
    }
  };

  const runHealthProbe = async () => {
    setProbing(true);
    setError("");
    try {
      const res = await fetch("/api/deploy/readiness", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "health_probe",
          url: probeUrl.trim() || window.location.origin,
        }),
      });
      const data = (await res.json()) as NonNullable<typeof probeResult> & { error?: string };
      setProbeResult(data);
      if (data.ok) {
        toast.success(`Health probe OK (${data.latencyMs}ms)`);
      } else {
        setError(data.error || "Health probe returned non-200.");
      }
    } finally {
      setProbing(false);
    }
  };

  const preparePublish = async () => {
    setPreparing(true);
    setError("");
    setPublishSummary(null);
    try {
      const res = await fetch("/api/deploy/readiness", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "prepare_publish", approved: true }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        cloudflareCommand?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || "Deployment preflight failed.");
        return;
      }
      setPublishSummary(`${data.message} CLI: ${data.cloudflareCommand}`);
      setConfirmPublish(false);
      toast.success("Release preflight approved.");
    } finally {
      setPreparing(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header & Readiness Score */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel p-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <Rocket className="size-4 text-accent" />
            <span>Deployment Engine &amp; Readiness ({report ? `${report.readyScore}%` : "Checking..."})</span>
          </div>
          <p className="text-xs text-mist">
            Execute real deployments to Vercel, Netlify, Cloudflare Pages, Docker, and GitHub CI with vault-encrypted env vars and HITL production gates.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadReadiness()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-void px-2.5 py-1.5 text-xs text-ink hover:bg-raised disabled:opacity-50"
          >
            <RefreshCw className="size-3.5" /> Rescan
          </button>
          <button
            type="button"
            disabled={!report}
            onClick={() => setConfirmPublish(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/15 px-3 py-1.5 text-xs font-medium text-ink hover:bg-accent/25 disabled:opacity-50"
          >
            <ShieldCheck className="size-3.5 text-accent" /> Preflight Release
          </button>
        </div>
      </div>

      <ApprovalInlineBanner
        source="deploy"
        onDecided={(approval) => void handleDeployApprovalDecided(approval)}
      />

      {confirmPublish ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn/40 bg-warn/10 p-3 text-xs">
          <div className="flex items-center gap-2 text-ink">
            <ShieldAlert className="size-4 text-warn" />
            <span>Approve running release preflight gate and generating Cloudflare Free deployment command?</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={preparing}
              onClick={() => void preparePublish()}
              className="rounded bg-warn px-2.5 py-1 font-medium text-void"
            >
              {preparing ? "Verifying..." : "Approve Preflight"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmPublish(false)}
              className="rounded border border-line bg-panel px-2.5 py-1 text-mist"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {publishSummary ? (
        <div className="rounded-lg border border-ok/40 bg-ok/10 p-3 font-mono text-xs text-ink">{publishSummary}</div>
      ) : null}

      {error ? (
        <div className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-xs text-danger">{error}</div>
      ) : null}

      {/* Deployment Launcher */}
      <div className="space-y-3 rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {DEPLOY_TARGETS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTarget(item.id)}
                className={cn(
                  "rounded-lg border px-2.5 py-1 text-xs font-medium",
                  target === item.id
                    ? "border-accent bg-accent/15 text-ink"
                    : "border-line bg-void text-mist hover:text-ink",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex items-center rounded-lg border border-line bg-void p-0.5 text-xs">
            {(["preview", "production"] as const).map((env) => (
              <button
                key={env}
                type="button"
                onClick={() => setEnvironment(env)}
                className={cn(
                  "rounded px-2.5 py-1 capitalize",
                  environment === env
                    ? env === "production"
                      ? "bg-warn/20 font-medium text-warn"
                      : "bg-raised font-medium text-ink"
                    : "text-mist hover:text-ink",
                )}
              >
                {env}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {(target === "vercel" || target === "cloudflare") && (
            <input
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="Project name (optional)"
              className="h-8 rounded border border-line bg-void px-2.5 text-xs text-ink outline-none focus:border-accent"
            />
          )}
          {target === "netlify" && (
            <input
              value={siteId}
              onChange={(e) => setSiteId(e.target.value)}
              placeholder="Netlify Site ID"
              className="h-8 rounded border border-line bg-void px-2.5 text-xs text-ink outline-none focus:border-accent"
            />
          )}
          {target === "cloudflare" && (
            <input
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              placeholder="Cloudflare Account ID"
              className="h-8 rounded border border-line bg-void px-2.5 text-xs text-ink outline-none focus:border-accent"
            />
          )}
          {target === "docker" && (
            <input
              value={imageName}
              onChange={(e) => setImageName(e.target.value)}
              placeholder="Docker image name (e.g. thryvexa-app)"
              className="h-8 rounded border border-line bg-void px-2.5 text-xs text-ink outline-none focus:border-accent"
            />
          )}
          {target === "github" && (
            <>
              <input
                value={githubOwner}
                onChange={(e) => setGithubOwner(e.target.value)}
                placeholder="GitHub owner"
                className="h-8 rounded border border-line bg-void px-2.5 text-xs text-ink outline-none focus:border-accent"
              />
              <input
                value={githubRepo}
                onChange={(e) => setGithubRepo(e.target.value)}
                placeholder="GitHub repo"
                className="h-8 rounded border border-line bg-void px-2.5 text-xs text-ink outline-none focus:border-accent"
              />
            </>
          )}
          {target !== "docker" && (
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="API Token (or save encrypted below)"
              autoComplete="off"
              className="h-8 rounded border border-line bg-void px-2.5 font-mono text-xs text-ink outline-none focus:border-accent"
            />
          )}
          <button
            type="button"
            disabled={deploying}
            onClick={() => void executeDeployRequest(buildDeployPayload())}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-50"
          >
            <Rocket className="size-3.5" />
            {deploying
              ? "Deploying..."
              : environment === "production"
                ? `Deploy ${target} (Production · HITL)`
                : `Deploy ${target} (Preview)`}
          </button>
        </div>
      </div>

      {/* Live Build Logs & Recent Deployments */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-2 rounded-xl border border-line bg-panel p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-ink">Deployment History ({deployments.length})</span>
            <button
              type="button"
              onClick={() => void loadDeployments()}
              className="text-[11px] text-accent hover:underline"
            >
              Refresh
            </button>
          </div>
          {deployments.length === 0 ? (
            <p className="text-xs text-mist">No deployments executed yet for this workspace.</p>
          ) : (
            <div className="max-h-52 space-y-1.5 overflow-y-auto">
              {deployments.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setSelectedDeployment(d)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs",
                    selectedDeployment?.id === d.id
                      ? "border-accent/50 bg-raised"
                      : "border-line bg-void hover:bg-raised",
                  )}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium text-ink">
                      <span className="uppercase">{d.target}</span>
                      <span className="text-dim">·</span>
                      <span>{d.environment}</span>
                    </div>
                    <div className="truncate font-mono text-[10px] text-dim">
                      {d.deploymentUrl || d.externalId || d.id}
                    </div>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] uppercase",
                      d.status === "succeeded"
                        ? "bg-ok/15 text-ok"
                        : d.status === "pending_approval"
                          ? "bg-warn/15 text-warn"
                          : d.status === "building"
                            ? "bg-accent/15 text-accent"
                            : "bg-danger/15 text-danger",
                    )}
                  >
                    {d.status}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-2 rounded-xl border border-line bg-panel p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink">Live Build &amp; Deploy Logs</span>
            {selectedDeployment?.deploymentUrl ? (
              <a
                href={selectedDeployment.deploymentUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
              >
                Open URL <ExternalLink className="size-3" />
              </a>
            ) : null}
          </div>
          <pre className="custom-scroll h-44 overflow-auto rounded-lg border border-line bg-void p-2.5 font-mono text-[11px] whitespace-pre-wrap text-mist">
            {selectedDeployment
              ? selectedDeployment.buildLogs || selectedDeployment.error || "No logs captured."
              : "Select or trigger a deployment to inspect streamed provider logs."}
          </pre>
        </div>
      </div>

      {/* Encrypted Environment Variables (Vault-Backed) */}
      <div className="space-y-3 rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-ink">
            <KeyRound className="size-3.5 text-accent" />
            <span>
              Encrypted Environment Variables ({target} · {environment})
            </span>
          </div>
          <span className="font-mono text-[10px] text-dim">AES-256-GCM encrypted at rest · masked on read</span>
        </div>

        <form className="flex flex-wrap gap-2" onSubmit={(e) => void handleSaveEnvVar(e)}>
          <input
            value={newEnvKey}
            onChange={(e) => setNewEnvKey(e.target.value)}
            placeholder="ENV_KEY (e.g. VERCEL_TOKEN)"
            className="h-8 min-w-36 flex-1 rounded border border-line bg-void px-2.5 font-mono text-xs text-ink outline-none focus:border-accent"
          />
          <input
            type="password"
            value={newEnvValue}
            onChange={(e) => setNewEnvValue(e.target.value)}
            placeholder="Secret value"
            autoComplete="off"
            className="h-8 min-w-44 flex-1 rounded border border-line bg-void px-2.5 font-mono text-xs text-ink outline-none focus:border-accent"
          />
          <button
            type="submit"
            disabled={savingEnv || !newEnvKey.trim() || !newEnvValue}
            className="inline-flex h-8 items-center gap-1 rounded-lg bg-accent px-3 text-xs font-medium text-accent-fg disabled:opacity-50"
          >
            <Plus className="size-3.5" />
            {savingEnv ? "Saving..." : "Save Env"}
          </button>
        </form>

        {envVars.length > 0 ? (
          <div className="divide-y divide-line rounded-lg border border-line bg-void">
            {envVars.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-2 px-3 py-2 font-mono text-xs">
                <span className="text-ink">{item.envKey}</span>
                <div className="flex items-center gap-3">
                  <span className="text-dim">{item.maskedValue}</span>
                  <button
                    type="button"
                    aria-label={`Delete ${item.envKey}`}
                    onClick={() => void handleDeleteEnvVar(item.envKey)}
                    className="text-dim hover:text-danger"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-mist">No encrypted environment variables saved for {target} ({environment}).</p>
        )}
      </div>

      {/* Preflight Checks */}
      {report ? (
        <div className="grid gap-3 md:grid-cols-2">
          {report.checks.map((c) => (
            <div key={c.id} className="flex items-start gap-2.5 rounded-xl border border-line bg-panel p-3.5 text-xs">
              {c.status === "pass" ? (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" />
              ) : c.status === "warn" ? (
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" />
              ) : (
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" />
              )}
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-ink">{c.label}</span>
                  <span
                    className={cn(
                      "rounded px-1.5 py-0.5 font-mono text-[10px] uppercase",
                      c.status === "pass"
                        ? "bg-ok/15 text-ok"
                        : c.status === "warn"
                          ? "bg-warn/15 text-amber"
                          : "bg-danger/15 text-danger",
                    )}
                  >
                    {c.status}
                  </span>
                </div>
                <p className="text-mist">{c.detail}</p>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2 rounded-xl border border-line bg-panel p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-ink">
            <Activity className="size-3.5 text-accent" />
            <span>Live /api/health Endpoint Probe</span>
          </div>
          <div className="flex gap-2">
            <input
              value={probeUrl}
              onChange={(e) => setProbeUrl(e.target.value)}
              placeholder="Current origin (e.g. http://127.0.0.1:8080)"
              className="h-8 min-w-0 flex-1 rounded border border-line bg-void px-2.5 font-mono text-xs text-ink outline-none focus:border-accent"
            />
            <button
              type="button"
              disabled={probing}
              onClick={() => void runHealthProbe()}
              className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-white disabled:opacity-50"
            >
              {probing ? "Probing..." : "Probe"}
            </button>
          </div>
          {probeResult ? (
            <div className="rounded border border-line bg-void p-2.5 font-mono text-[11px] text-mist">
              HTTP {probeResult.status} · {probeResult.latencyMs}ms · db={String(probeResult.health?.database ?? "?")} ·
              tokens={String(probeResult.health?.tokens ?? 0)}
            </div>
          ) : null}
        </div>

        <div className="space-y-1.5 rounded-xl border border-line bg-panel p-4">
          <div className="font-mono text-[10px] text-dim uppercase">Rollback &amp; Incident Plan</div>
          {(report?.rollbackChecklist ?? []).map((item) => (
            <div key={item} className="text-xs text-mist">
              • {item}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

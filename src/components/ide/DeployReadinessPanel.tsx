import { useCallback, useEffect, useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, RefreshCw, Rocket, ShieldAlert, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import type { DeploymentReadinessReport } from "@/modules/deploy/readiness.server";
import { cn } from "@/lib/utils";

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

  useEffect(() => {
    void loadReadiness();
  }, [loadReadiness]);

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
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel p-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <Rocket className="size-4 text-accent" />
            <span>Zero-Budget Deployment Readiness ({report ? `${report.readyScore}%` : "Checking..."})</span>
          </div>
          <p className="text-xs text-mist">
            Validates built Nitro/static bundle, <code>wrangler.toml</code>, Supabase RLS (<code>auth.uid()</code>),{" "}
            <code>.env.example</code>, and zero leaked secrets.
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

      {confirmPublish ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber/40 bg-amber/10 p-3 text-xs">
          <div className="flex items-center gap-2 text-ink">
            <ShieldAlert className="size-4 text-amber" />
            <span>Approve running release preflight gate and generating Cloudflare Free deployment command?</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={preparing}
              onClick={() => void preparePublish()}
              className="rounded bg-amber px-2.5 py-1 font-medium text-void"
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

      {report ? (
        <div className="grid gap-3 md:grid-cols-2">
          {report.checks.map((c) => (
            <div key={c.id} className="flex items-start gap-2.5 rounded-xl border border-line bg-panel p-3.5 text-xs">
              {c.status === "pass" ? (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" />
              ) : c.status === "warn" ? (
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber" />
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
                          ? "bg-amber/15 text-amber"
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
          <div className="font-mono text-[10px] text-dim uppercase">Rollback & Incident Plan</div>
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

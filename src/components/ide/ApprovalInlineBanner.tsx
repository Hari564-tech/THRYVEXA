import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ShieldAlert, XCircle } from "lucide-react";
import type { ApprovalRecord, ApprovalSource } from "@/modules/shared/contracts";
import { cn } from "@/lib/utils";

export interface ApprovalInlineBannerProps {
  source?: ApprovalSource;
  projectId?: string;
  runId?: string;
  onDecided?: (approval: ApprovalRecord) => void;
  className?: string;
}

const SOURCE_LABELS: Record<ApprovalSource, string> = {
  workspace_agent: "Workspace Agent",
  loop_engine: "Loop Engine",
  terminal: "Terminal",
  plugin: "Plugin",
  deploy: "Deployment",
  mcp: "MCP Server",
};

export function ApprovalInlineBanner({
  source,
  projectId,
  runId,
  onDecided,
  className,
}: ApprovalInlineBannerProps) {
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPending = useCallback(async () => {
    const params = new URLSearchParams({ status: "pending", limit: "10" });
    if (source) params.set("source", source);
    if (projectId) params.set("projectId", projectId);
    if (runId) params.set("runId", runId);

    try {
      const res = await fetch(`/api/approvals?${params.toString()}`);
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; approvals?: ApprovalRecord[] };
      if (data.ok && Array.isArray(data.approvals)) {
        setApprovals(data.approvals);
      }
    } catch {
      /* ignore transient polling failures */
    }
  }, [source, projectId, runId]);

  useEffect(() => {
    void loadPending();
    const timer = window.setInterval(() => {
      void loadPending();
    }, 3000);
    const onApprovalRequired = () => {
      void loadPending();
    };
    window.addEventListener("thryvexa:approval-required", onApprovalRequired);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("thryvexa:approval-required", onApprovalRequired);
    };
  }, [loadPending]);

  const handleDecision = async (id: string, decision: "approved" | "denied") => {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch("/api/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, decision }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        approval?: ApprovalRecord;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.approval) {
        setError(data.error ?? "Failed to update approval.");
        return;
      }
      setApprovals((prev) => prev.filter((item) => item.id !== id));
      onDecided?.(data.approval);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit approval decision.");
    } finally {
      setBusyId(null);
    }
  };

  if (approvals.length === 0 && !error) return null;

  return (
    <div className={cn("space-y-2", className)}>
      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          {error}
        </div>
      ) : null}

      {approvals.map((item) => {
        const isBusy = busyId === item.id;
        return (
          <div
            key={item.id}
            role="region"
            aria-label={`Approval required for ${item.actionType}`}
            className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-xs text-ink"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warn" />
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5 font-medium">
                    <span>Approval Required</span>
                    <span className="rounded bg-void/70 px-1.5 py-0.5 text-[10px] text-mist uppercase">
                      {SOURCE_LABELS[item.source] ?? item.source}
                    </span>
                    <span className="rounded bg-void/70 px-1.5 py-0.5 text-[10px] text-mist">
                      L{item.authorityLevel} · {item.actionType}
                    </span>
                  </div>
                  <p className="font-mono text-[11px] break-all text-ink">{item.target}</p>
                  {item.payloadPreview ? (
                    <pre className="max-h-24 overflow-auto rounded border border-line bg-void/80 p-2 font-mono text-[11px] whitespace-pre-wrap text-mist">
                      {item.payloadPreview}
                    </pre>
                  ) : null}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleDecision(item.id, "approved")}
                  className="inline-flex h-7 items-center gap-1 rounded-md bg-ok px-2.5 text-[11px] font-medium text-void hover:opacity-90 disabled:opacity-50"
                >
                  <CheckCircle2 className="size-3.5" />
                  Approve
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleDecision(item.id, "denied")}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-danger/40 bg-danger/10 px-2.5 text-[11px] font-medium text-danger hover:bg-danger/20 disabled:opacity-50"
                >
                  <XCircle className="size-3.5" />
                  Deny
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

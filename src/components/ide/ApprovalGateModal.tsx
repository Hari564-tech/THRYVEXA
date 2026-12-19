import { useCallback, useEffect, useState } from "react";
import { Check, ShieldAlert, X } from "lucide-react";
import { toast } from "sonner";
import { useThryvexaDesktop } from "@/lib/desktop-bridge";
import { cn } from "@/lib/utils";

interface PendingApprovalItem {
  id: string;
  source: "workspace_agent" | "loop_engine" | "terminal" | "plugin" | "deploy" | "mcp";
  actionType: string;
  authorityLevel: number;
  target: string;
  payloadPreview: string;
  artifactHash: string;
  status: "pending" | "approved" | "denied" | "expired";
  createdAt: string;
}

const SOURCE_LABELS: Record<PendingApprovalItem["source"], string> = {
  workspace_agent: "Workspace Agent",
  loop_engine: "Loop Engine",
  terminal: "Terminal",
  plugin: "Plugin SDK",
  deploy: "Deployment",
  mcp: "MCP Server",
};

export function ApprovalGateModal({ enabled = true }: { enabled?: boolean }) {
  const desktop = useThryvexaDesktop();
  const [queue, setQueue] = useState<PendingApprovalItem[]>([]);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const fetchPending = useCallback(async () => {
    if (!enabled) return;
    try {
      const res = await fetch("/api/approvals?status=pending");
      if (!res.ok) return;
      const data = (await res.json()) as { approvals?: PendingApprovalItem[] };
      if (Array.isArray(data.approvals)) {
        setQueue(data.approvals.filter((a) => a.status === "pending"));
      }
    } catch {
      /* ignore transient polling failures */
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    void fetchPending();
    const timer = window.setInterval(() => {
      void fetchPending();
    }, 3000);
    const onRequired = () => {
      void fetchPending();
    };
    window.addEventListener("thryvexa:approval-required", onRequired);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("thryvexa:approval-required", onRequired);
    };
  }, [enabled, fetchPending]);

  const active = queue.find((item) => !dismissedIds.includes(item.id)) ?? null;

  useEffect(() => {
    if (!active) return;
    void desktop?.previewSetVisible?.(false);
    return () => {
      /* PreviewBrowserPanel restores visibility automatically when overlays unmount */
    };
  }, [active, desktop]);

  if (!active) return null;

  const decide = async (decision: "approved" | "denied") => {
    setSubmitting(true);
    try {
      const res = await fetch("/api/approvals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: active.id,
          decision,
          note: note.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(data.error || "Failed to record approval decision.");
        return;
      }
      setQueue((prev) => prev.filter((item) => item.id !== active.id));
      setNote("");
      toast.success(decision === "approved" ? "Action approved." : "Action denied.");
      window.dispatchEvent(
        new CustomEvent("thryvexa:approval-decided", {
          detail: { id: active.id, decision, source: active.source },
        }),
      );
    } catch {
      toast.error("Network error while recording decision.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-black/75 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="approval-gate-title"
    >
      <div className="tvx-dialog-enter w-full max-w-lg rounded-xl border border-amber/40 bg-panel shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-amber/15 text-amber">
              <ShieldAlert className="size-4" />
            </span>
            <div className="min-w-0">
              <h2 id="approval-gate-title" className="truncate text-sm font-semibold text-ink">
                Approval Required
              </h2>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-mist">
                <span className="rounded border border-line bg-void px-1.5 py-0.5 font-mono text-[10px] text-ink">
                  {SOURCE_LABELS[active.source] ?? active.source}
                </span>
                <span
                  className={cn(
                    "rounded border px-1.5 py-0.5 font-mono text-[10px] tabular-nums",
                    active.authorityLevel >= 4
                      ? "border-danger/40 bg-danger/10 text-danger"
                      : "border-amber/40 bg-amber/10 text-amber",
                  )}
                >
                  Level {active.authorityLevel}
                </span>
                {queue.length > 1 ? (
                  <span className="tabular-nums text-dim">
                    {queue.length} pending
                  </span>
                ) : null}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setDismissedIds((prev) => [...prev, active.id])}
            className="grid size-7 place-items-center rounded-md text-mist hover:bg-raised hover:text-ink"
            aria-label="Hide approval dialog temporarily"
          >
            <X className="size-4" />
          </button>
        </header>

        <div className="space-y-3 p-4">
          <div>
            <div className="text-[11px] font-medium text-dim uppercase">Action &amp; Target</div>
            <div className="mt-1 rounded-lg border border-line bg-void px-3 py-2 font-mono text-xs text-ink break-all">
              <span className="text-accent">{active.actionType}</span> · {active.target}
            </div>
          </div>

          {active.payloadPreview ? (
            <div>
              <div className="text-[11px] font-medium text-dim uppercase">Redacted Preview</div>
              <pre className="custom-scroll mt-1 max-h-40 overflow-auto rounded-lg border border-line bg-void p-3 font-mono text-[11px] leading-relaxed text-mist whitespace-pre-wrap break-all">
                {active.payloadPreview}
              </pre>
            </div>
          ) : null}

          <div>
            <label htmlFor="approval-note" className="text-[11px] font-medium text-dim uppercase">
              Optional Note
            </label>
            <input
              id="approval-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Reason for approval or denial..."
              className="mt-1 h-9 w-full rounded-lg border border-line bg-void px-3 text-xs text-ink outline-none placeholder:text-dim focus:border-accent"
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="truncate font-mono text-[10px] text-dim" title={active.artifactHash}>
              sha256:{active.artifactHash.slice(0, 12)}…
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void decide("denied")}
                className="tvx-interactive h-9 rounded-lg border border-danger/40 bg-danger/10 px-3.5 text-xs font-medium text-danger hover:bg-danger/20 disabled:opacity-50"
              >
                Deny
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void decide("approved")}
                className="tvx-interactive inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-xs font-semibold text-accent-fg hover:opacity-90 disabled:opacity-50"
              >
                <Check className="size-3.5" />
                Approve
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

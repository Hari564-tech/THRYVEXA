import { useCallback, useEffect, useState } from "react";
import {
  Check,
  FileDiff as FileDiffIcon,
  GitCompare,
  RefreshCw,
  RotateCcw,
  Undo2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useIdeStore } from "@/lib/ide-store";
import { cn } from "@/lib/utils";
import type { ChangeSetRecord } from "@/modules/file-system/workspace-writer.server";
import type { ParsedUnifiedDiffFile } from "@/modules/git/git.server";

export interface DiffReviewPanelProps {
  initialMode?: "changesets" | "git";
  filterPath?: string;
  className?: string;
}

function UnifiedPatchViewer({ patch }: { patch: string }) {
  const lines = patch.split(/\r?\n/);
  return (
    <div className="custom-scroll max-h-72 overflow-auto rounded-lg border border-line bg-void font-mono text-[11px] leading-5">
      {lines.map((line, idx) => {
        const isAdd = line.startsWith("+") && !line.startsWith("+++");
        const isDel = line.startsWith("-") && !line.startsWith("---");
        const isHunk = line.startsWith("@@");
        const isHeader = line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("diff --git");
        return (
          <div
            key={`${idx}-${line.slice(0, 16)}`}
            className={cn(
              "px-3 whitespace-pre",
              isAdd
                ? "bg-ok/15 text-ok"
                : isDel
                  ? "bg-danger/15 text-danger"
                  : isHunk
                    ? "bg-accent/10 text-accent"
                    : isHeader
                      ? "bg-panel text-dim"
                      : "text-mist",
            )}
          >
            {line || " "}
          </div>
        );
      })}
    </div>
  );
}

export function DiffReviewPanel({
  initialMode = "changesets",
  filterPath,
  className,
}: DiffReviewPanelProps) {
  const changeSets = useIdeStore((s) => s.changeSets);
  const loadChangeSets = useIdeStore((s) => s.loadChangeSets);
  const loadTree = useIdeStore((s) => s.loadTree);
  const loadStatus = useIdeStore((s) => s.loadStatus);
  const openFile = useIdeStore((s) => s.openFile);

  const [mode, setMode] = useState<"changesets" | "git">(initialMode);
  const [gitFiles, setGitFiles] = useState<ParsedUnifiedDiffFile[]>([]);
  const [gitLoading, setGitLoading] = useState(false);
  const [stagedOnly, setStagedOnly] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadGitDiff = useCallback(async () => {
    setGitLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ action: "diff" });
      if (stagedOnly) params.set("staged", "true");
      if (filterPath) params.set("path", filterPath);
      const res = await fetch(`/api/git?${params.toString()}`);
      const data = (await res.json()) as {
        ok?: boolean;
        files?: ParsedUnifiedDiffFile[];
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Sign in to inspect working tree diffs.");
        return;
      }
      setGitFiles(Array.isArray(data.files) ? data.files : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load git diff.");
    } finally {
      setGitLoading(false);
    }
  }, [stagedOnly, filterPath]);

  useEffect(() => {
    void loadChangeSets();
    void loadGitDiff();
  }, [loadChangeSets, loadGitDiff]);

  const handleChangeSetAction = async (
    cs: ChangeSetRecord,
    action: "apply" | "reject" | "rollback",
  ) => {
    setBusyId(`${cs.id}:${action}`);
    setError(null);
    try {
      const res = await fetch("/api/ide-files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, changeSetId: cs.id }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error ?? `Failed to ${action} change set.`);
        return;
      }
      toast.success(
        action === "apply"
          ? `Applied ${cs.summary}`
          : action === "reject"
            ? `Rejected ${cs.summary}`
            : `Rolled back ${cs.summary}`,
      );
      await Promise.all([loadChangeSets(), loadTree(), loadStatus(), loadGitDiff()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "ChangeSet operation failed.");
    } finally {
      setBusyId(null);
    }
  };

  const handleRevertGitFile = async (filePath: string) => {
    setBusyId(`revert:${filePath}`);
    setError(null);
    try {
      const res = await fetch("/api/git", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revert_file", path: filePath }),
      });
      const data = (await res.json()) as { ok?: boolean; output?: string; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error ?? data.output ?? "Failed to revert file.");
        return;
      }
      toast.success(`Reverted ${filePath}`);
      await Promise.all([loadGitDiff(), loadTree(), loadStatus()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revert file.");
    } finally {
      setBusyId(null);
    }
  };

  const visibleChangeSets = filterPath
    ? changeSets.filter((cs) => cs.diffs.some((d) => d.path === filterPath))
    : changeSets;

  return (
    <div className={cn("flex h-full min-h-0 flex-col bg-void text-xs", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-panel px-3 py-2">
        <div className="flex items-center gap-1.5">
          <GitCompare className="size-4 text-accent" />
          <span className="font-semibold text-ink">Diff &amp; Patch Review</span>
          <div className="ml-2 flex items-center rounded-md border border-line bg-void p-0.5">
            <button
              type="button"
              onClick={() => setMode("changesets")}
              className={cn(
                "rounded px-2 py-0.5 text-[11px] font-medium",
                mode === "changesets" ? "bg-raised text-ink" : "text-mist hover:text-ink",
              )}
            >
              ChangeSets ({visibleChangeSets.length})
            </button>
            <button
              type="button"
              onClick={() => setMode("git")}
              className={cn(
                "rounded px-2 py-0.5 text-[11px] font-medium",
                mode === "git" ? "bg-raised text-ink" : "text-mist hover:text-ink",
              )}
            >
              Git Working Tree ({gitFiles.length})
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {mode === "git" ? (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-mist">
              <input
                type="checkbox"
                checked={stagedOnly}
                onChange={(e) => setStagedOnly(e.target.checked)}
                className="accent-accent"
              />
              Staged only
            </label>
          ) : null}
          <button
            type="button"
            disabled={gitLoading}
            onClick={() => {
              void loadChangeSets();
              void loadGitDiff();
            }}
            className="inline-flex h-7 items-center gap-1 rounded border border-line bg-void px-2 text-[11px] text-ink hover:bg-raised disabled:opacity-50"
          >
            <RefreshCw className={cn("size-3", gitLoading && "animate-spin")} />
            Refresh
          </button>
        </div>
      </div>

      {error ? (
        <div className="m-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
          {error}
        </div>
      ) : null}

      <div className="custom-scroll min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {mode === "changesets" ? (
          visibleChangeSets.length === 0 ? (
            <div className="rounded-xl border border-line bg-panel p-4 text-center text-mist">
              No persisted AI or editor ChangeSets recorded for this project yet.
            </div>
          ) : (
            visibleChangeSets.map((cs) => (
              <div key={cs.id} className="space-y-2.5 rounded-xl border border-line bg-panel p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{cs.summary}</span>
                      <span
                        className={cn(
                          "rounded px-1.5 py-0.5 font-mono text-[10px] uppercase",
                          cs.status === "applied"
                            ? "bg-ok/15 text-ok"
                            : cs.status === "pending_review"
                              ? "bg-warn/15 text-warn"
                              : cs.status === "rolled_back"
                                ? "bg-raised text-mist"
                                : "bg-danger/15 text-danger",
                        )}
                      >
                        {cs.status}
                      </span>
                    </div>
                    <div className="font-mono text-[10px] text-dim">
                      {cs.agentId} · {new Date(cs.createdAt).toLocaleString()} · {cs.diffs.length} file(s)
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {(cs.status === "pending_review" || cs.status === "rolled_back") && (
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={() => void handleChangeSetAction(cs, "apply")}
                        className="inline-flex h-7 items-center gap-1 rounded bg-ok px-2.5 text-[11px] font-medium text-void hover:opacity-90 disabled:opacity-50"
                      >
                        <Check className="size-3" />
                        Apply
                      </button>
                    )}
                    {cs.status === "pending_review" && (
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={() => void handleChangeSetAction(cs, "reject")}
                        className="inline-flex h-7 items-center gap-1 rounded border border-danger/40 bg-danger/10 px-2.5 text-[11px] font-medium text-danger hover:bg-danger/20 disabled:opacity-50"
                      >
                        <XCircle className="size-3" />
                        Reject
                      </button>
                    )}
                    {cs.status === "applied" && (
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={() => void handleChangeSetAction(cs, "rollback")}
                        className="inline-flex h-7 items-center gap-1 rounded border border-line bg-void px-2.5 text-[11px] font-medium text-ink hover:bg-raised disabled:opacity-50"
                      >
                        <Undo2 className="size-3" />
                        Rollback
                      </button>
                    )}
                  </div>
                </div>

                {cs.diffs.map((d, idx) => (
                  <div key={`${cs.id}-${d.path}-${idx}`} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <button
                        type="button"
                        onClick={() => void openFile(d.path)}
                        className="inline-flex items-center gap-1.5 text-accent hover:underline"
                      >
                        <FileDiffIcon className="size-3.5" />
                        <span>{d.path}</span>
                      </button>
                      <span className="text-[10px] text-dim uppercase">{d.op}</span>
                    </div>
                    {d.unifiedDiff ? <UnifiedPatchViewer patch={d.unifiedDiff} /> : null}
                  </div>
                ))}
              </div>
            ))
          )
        ) : gitFiles.length === 0 ? (
          <div className="rounded-xl border border-line bg-panel p-4 text-center text-mist">
            No {stagedOnly ? "staged " : ""}working tree unified diffs detected.
          </div>
        ) : (
          gitFiles.map((file) => (
            <div key={file.path} className="space-y-2 rounded-xl border border-line bg-panel p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-mono">
                  <button
                    type="button"
                    onClick={() => void openFile(file.path)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-ink hover:text-accent"
                  >
                    <FileDiffIcon className="size-3.5 text-accent" />
                    <span>{file.path}</span>
                  </button>
                  <span className="rounded bg-void px-1.5 py-0.5 text-[10px] text-dim uppercase">
                    {file.operation}
                  </span>
                  <span className="text-[11px] text-ok">+{file.additions}</span>
                  <span className="text-[11px] text-danger">-{file.deletions}</span>
                </div>

                <button
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => void handleRevertGitFile(file.path)}
                  className="inline-flex h-7 items-center gap-1 rounded border border-danger/40 bg-danger/10 px-2 text-[11px] text-danger hover:bg-danger/20 disabled:opacity-50"
                >
                  <RotateCcw className="size-3" />
                  Revert File
                </button>
              </div>
              <UnifiedPatchViewer patch={file.rawPatch} />
            </div>
          ))
        )}
      </div>
    </div>
  );
}

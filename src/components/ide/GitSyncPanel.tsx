import { useCallback, useEffect, useState } from "react";
import { GitBranch, GitCommit, GitPullRequest, RefreshCw, ShieldAlert, UploadCloud } from "lucide-react";
import { toast } from "sonner";
import { DiffReviewPanel } from "@/components/ide/DiffReviewPanel";
import type { WorkspaceGitSnapshot } from "@/modules/git/git.server";

export function GitSyncPanel() {
  const [snapshot, setSnapshot] = useState<WorkspaceGitSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [commitMsg, setCommitMsg] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmPush, setConfirmPush] = useState(false);

  const loadGit = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/git");
      const data = (await res.json()) as WorkspaceGitSnapshot & { error?: string };
      if (!res.ok) {
        setError(data.error || "Sign in to inspect local Git & GitHub repository status.");
        return;
      }
      setSnapshot(data);
    } catch {
      setError("Failed to query /api/git.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGit();
  }, [loadGit]);

  const handleCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commitMsg.trim()) return;
    setBusyAction("commit");
    setError("");
    try {
      const res = await fetch("/api/git", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "commit", message: commitMsg.trim() }),
      });
      const data = (await res.json()) as { ok?: boolean; output?: string; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error || data.output || "Commit failed.");
        return;
      }
      toast.success(data.output || "Committed changes locally.");
      setCommitMsg("");
      await loadGit();
    } finally {
      setBusyAction(null);
    }
  };

  const handlePush = async () => {
    setBusyAction("push");
    setError("");
    try {
      const res = await fetch("/api/git", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "push", approved: true }),
      });
      const data = (await res.json()) as { ok?: boolean; output?: string; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error || data.output || "Push failed.");
        return;
      }
      toast.success(`Pushed branch ${snapshot?.branch ?? ""}`);
      setConfirmPush(false);
      await loadGit();
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel p-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <GitBranch className="size-4 text-accent" />
            <span>{snapshot?.branch || "Repository Sync"}</span>
            {snapshot?.headSha ? (
              <span className="rounded border border-line bg-void px-1.5 py-0.5 font-mono text-[10px] text-dim">
                {snapshot.headSha}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-mist">
            Protected paths (.env, .grok/, .git) are blocked from automated staging. Remote push requires explicit human consent.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadGit()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-void px-2.5 py-1.5 text-xs text-ink hover:bg-raised disabled:opacity-50"
          >
            <RefreshCw className="size-3.5" /> Refresh
          </button>
          <button
            type="button"
            disabled={busyAction !== null || !snapshot}
            onClick={() => setConfirmPush(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/15 px-3 py-1.5 text-xs font-medium text-ink hover:bg-accent/25 disabled:opacity-50"
          >
            <UploadCloud className="size-3.5" /> Push Branch
          </button>
        </div>
      </div>

      {confirmPush ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber/40 bg-amber/10 p-3 text-xs">
          <div className="flex items-center gap-2 text-ink">
            <ShieldAlert className="size-4 text-amber" />
            <span>Approve pushing local commits on branch {snapshot?.branch} to remote origin?</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busyAction === "push"}
              onClick={() => void handlePush()}
              className="rounded bg-amber px-2.5 py-1 font-medium text-void"
            >
              {busyAction === "push" ? "Pushing..." : "Confirm Push"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmPush(false)}
              className="rounded border border-line bg-panel px-2.5 py-1 text-mist"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-xs text-danger">{error}</div>
      ) : null}

      <form onSubmit={(e) => void handleCommit(e)} className="flex flex-wrap gap-2 rounded-xl border border-line bg-panel p-3">
        <input
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
          placeholder="Single-line commit message (stages clean non-protected modified files)"
          className="h-8 min-w-48 flex-1 rounded border border-line bg-void px-2.5 text-xs text-ink outline-none focus:border-accent"
        />
        <button
          type="submit"
          disabled={busyAction !== null || !commitMsg.trim()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          <GitCommit className="size-3.5" />
          {busyAction === "commit" ? "Committing..." : "Commit Local"}
        </button>
      </form>

      {snapshot ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-line bg-panel p-4">
            <div className="mb-2 font-mono text-[10px] text-dim uppercase">
              Working Tree ({snapshot.dirtyFiles.length} changed)
            </div>
            {snapshot.dirtyFiles.length === 0 ? (
              <p className="text-xs text-mist">Working tree clean.</p>
            ) : (
              <ul className="max-h-48 space-y-1 overflow-y-auto font-mono text-[11px] text-mist">
                {snapshot.dirtyFiles.map((f) => (
                  <li key={`${f.status}-${f.path}`} className="flex items-center gap-2">
                    <span className="w-6 text-accent">{f.status}</span>
                    <span className="truncate">{f.path}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-line bg-panel p-4">
            <div className="mb-2 flex items-center justify-between font-mono text-[10px] text-dim uppercase">
              <span>GitHub CLI & Pull Requests</span>
              <span>{snapshot.ghAuthenticated ? "gh authenticated" : "local only"}</span>
            </div>
            {snapshot.pullRequests.length > 0 ? (
              <ul className="space-y-1.5 text-xs">
                {snapshot.pullRequests.map((pr) => (
                  <li key={pr.number} className="flex items-center justify-between gap-2">
                    <a
                      href={pr.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-w-0 items-center gap-1.5 truncate text-ink hover:text-accent"
                    >
                      <GitPullRequest className="size-3.5 shrink-0 text-accent" />
                      <span className="truncate">#{pr.number} {pr.title}</span>
                    </a>
                    <span className="shrink-0 font-mono text-[10px] text-dim">{pr.state}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="space-y-1.5">
                {snapshot.recentCommits.slice(0, 4).map((c) => (
                  <div key={c.sha} className="flex items-center justify-between gap-2 font-mono text-[11px] text-mist">
                    <span className="truncate">{c.sha} {c.message}</span>
                    <span className="shrink-0 text-[10px] text-dim">{c.date}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}

      <div className="overflow-hidden rounded-xl border border-line bg-panel">
        <DiffReviewPanel initialMode="git" className="max-h-[460px]" />
      </div>
    </div>
  );
}

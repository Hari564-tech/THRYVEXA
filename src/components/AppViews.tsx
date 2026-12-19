import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Database, FolderLock, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { IndexedProjectFile, ProjectMemoryRecord } from "@/modules/project-context/context.server";
import type { IdeProjectRecord } from "@/modules/projects/projects.server";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { useIdeStore } from "@/lib/ide-store";
import { siteTitleFrom } from "@/lib/parse-site";
import { useTYC } from "@/lib/store";

export function KnowledgeHub() {
  const { user, isPending } = useCurrentUserState();
  const [dbMemories, setDbMemories] = useState<ProjectMemoryRecord[]>([]);
  const [indexedFiles, setIndexedFiles] = useState<IndexedProjectFile[]>([]);
  const [indexing, setIndexing] = useState(false);
  const [memScope, setMemScope] = useState<"architecture" | "decision" | "convention" | "defect" | "summary">(
    "architecture",
  );
  const [memTitle, setMemTitle] = useState("");
  const [memContent, setMemContent] = useState("");

  useEffect(() => {
    if (!user || user.isDevFallback) return;
    let cancel = false;
    void fetch("/api/context/memory")
      .then(async (r) => {
        const d = (await r.json()) as {
          ok?: boolean;
          memories?: ProjectMemoryRecord[];
          files?: IndexedProjectFile[];
        };
        if (!cancel && r.ok && d.ok) {
          setDbMemories(d.memories ?? []);
          setIndexedFiles(d.files ?? []);
        }
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, [user]);

  const runIndexer = async () => {
    setIndexing(true);
    try {
      const res = await fetch("/api/context/memory", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "index_workspace" }),
      });
      const d = (await res.json()) as { ok?: boolean; files?: IndexedProjectFile[] };
      if (res.ok && d.ok) {
        setIndexedFiles(d.files ?? []);
      }
    } finally {
      setIndexing(false);
    }
  };

  const saveDbMem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memTitle.trim() || !memContent.trim()) return;
    const res = await fetch("/api/context/memory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "save_memory",
        scope: memScope,
        title: memTitle.trim(),
        content: memContent.trim(),
      }),
    });
    const d = (await res.json()) as { ok?: boolean; memory?: ProjectMemoryRecord };
    if (res.ok && d.ok && d.memory) {
      setDbMemories((prev) => [d.memory!, ...prev]);
      setMemTitle("");
      setMemContent("");
    }
  };

  const deleteDbMem = async (memoryId: string) => {
    const res = await fetch("/api/context/memory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "delete_memory", memoryId }),
    });
    if (res.ok) {
      setDbMemories((prev) => prev.filter((m) => m.id !== memoryId));
    }
  };

  return (
    <ViewShell
      title="Memory & Codebase Context"
      copy="Persistent architecture decisions and symbol indexes injected into the 15-agent DAG and custom agents."
    >
      <div className="mb-6 space-y-3 rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-medium text-ink">
            <Database className="size-4 text-accent" />
            <span>Codebase Indexer &amp; Scoped Project Memory</span>
          </div>
          {user && !user.isDevFallback ? (
            <button
              type="button"
              onClick={() => void runIndexer()}
              disabled={indexing}
              className="tvx-interactive inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-void px-3 text-xs font-medium text-ink hover:bg-raised disabled:opacity-50"
            >
              <RefreshCw className={indexing ? "size-3.5 animate-spin" : "size-3.5"} />
              {indexing ? "Indexing symbols..." : `Index Workspace (${indexedFiles.length} files)`}
            </button>
          ) : null}
        </div>

        {!isPending && (!user || user.isDevFallback) ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-void px-3 py-2 text-xs text-mist">
            <span>Sign in to persist per-project architecture memory &amp; symbol indexes.</span>
            <Link to="/login" className="rounded bg-accent px-2.5 py-1 text-xs font-medium text-accent-fg">
              Sign in
            </Link>
          </div>
        ) : (
          <>
            <form className="space-y-2 rounded-lg border border-line bg-void p-3" onSubmit={(e) => void saveDbMem(e)}>
              <div className="grid gap-2 sm:grid-cols-[10rem_1fr]">
                <select
                  aria-label="Memory scope"
                  value={memScope}
                  onChange={(e) => setMemScope(e.target.value as typeof memScope)}
                  className="h-9 rounded-md border border-line bg-panel px-2 text-xs text-ink outline-none"
                >
                  <option value="architecture">Architecture</option>
                  <option value="decision">Decision</option>
                  <option value="convention">Convention</option>
                  <option value="defect">Defect Note</option>
                  <option value="summary">Summary</option>
                </select>
                <input
                  value={memTitle}
                  onChange={(e) => setMemTitle(e.target.value)}
                  placeholder="Memory entry title (e.g. Auth middleware boundary)..."
                  className="h-9 rounded-md border border-line bg-panel px-3 text-xs text-ink outline-none focus:border-accent"
                />
              </div>
              <textarea
                rows={2}
                value={memContent}
                onChange={(e) => setMemContent(e.target.value)}
                placeholder="Scoped fact or architectural decision retrieved automatically by Supervisor & Specialist agents..."
                className="w-full resize-y rounded-md border border-line bg-panel px-3 py-2 text-xs text-ink outline-none focus:border-accent"
              />
              <button
                type="submit"
                disabled={!memTitle.trim() || !memContent.trim()}
                className="tvx-interactive inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg disabled:opacity-40"
              >
                <Plus className="size-3.5" />
                Save Scoped Memory
              </button>
            </form>

            {dbMemories.length > 0 ? (
              <div className="space-y-1.5">
                {dbMemories.map((m) => (
                  <div key={m.id} className="flex items-start justify-between gap-2 rounded-lg border border-line bg-void p-2.5 text-xs">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-[10px] text-accent uppercase">
                          {m.scope}
                        </span>
                        <span className="font-medium text-ink">{m.title}</span>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap text-mist">{m.content}</p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Delete memory ${m.title}`}
                      onClick={() => void deleteDbMem(m.id)}
                      className="grid size-7 shrink-0 place-items-center text-dim hover:text-danger"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-dim">No scoped memory entries saved yet.</p>
            )}

            {indexedFiles.length > 0 ? (
              <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-line bg-void p-2.5 font-mono text-[11px]">
                {indexedFiles.slice(0, 25).map((f) => (
                  <div key={f.id} className="flex items-center justify-between gap-2 text-mist">
                    <span className="truncate text-ink">{f.relativePath}</span>
                    <span className="truncate text-dim">{f.symbols.slice(0, 4).join(", ") || f.language}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        )}
      </div>
    </ViewShell>
  );
}

export function SitesView() {
  const sites = useTYC((s) => s.sites);
  const setPreview = useTYC((s) => s.setPreview);
  const deleteSite = useTYC((s) => s.deleteSite);
  const setMode = useTYC((s) => s.setMode);
  const newChat = useTYC((s) => s.newChat);

  return (
    <ViewShell title="Sites" copy="Generated web applications and HTML previews saved in this workspace.">
      <button
        type="button"
        className="tvx-interactive mb-4 inline-flex h-10 items-center rounded-lg bg-accent px-4 text-sm font-medium text-accent-fg"
        onClick={() => {
          setMode("build");
          newChat();
        }}
      >
        New website
      </button>
      {sites.length === 0 ? (
        <p className="text-sm text-mist">No sites yet. Ask THRYVEXA in Build mode to create one.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {sites.map((site) => (
            <article key={site.id} className="overflow-hidden rounded-xl border border-line bg-raised">
              <button
                type="button"
                className="block w-full"
                onClick={() => setPreview(site.html, siteTitleFrom(site.html, site.title))}
              >
                <div className="h-36 overflow-hidden bg-void">
                  <iframe
                    title={site.title}
                    srcDoc={site.html}
                    sandbox=""
                    tabIndex={-1}
                    className="thumb-iframe bg-white"
                  />
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <div className="min-w-0 text-left">
                    <div className="truncate text-sm font-medium">{site.title}</div>
                    <div className="truncate text-xs text-mist">{site.prompt}</div>
                  </div>
                </div>
              </button>
              <div className="flex justify-end border-t border-line px-2 py-1">
                <button
                  type="button"
                  aria-label={`Delete ${site.title}`}
                  className="grid size-8 place-items-center rounded-md text-mist hover:text-danger"
                  onClick={() => deleteSite(site.id)}
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </ViewShell>
  );
}

export function ProjectsView() {
  const { user, isPending } = useCurrentUserState();
  const setActiveWorkspaceName = useIdeStore((s) => s.setActiveWorkspaceName);

  const [dbProjects, setDbProjects] = useState<IdeProjectRecord[]>([]);
  const [dbLoading, setDbLoading] = useState(false);
  const [dbError, setDbError] = useState<string | null>(null);
  const [dbName, setDbName] = useState("");
  const [dbDesc, setDbDesc] = useState("");

  useEffect(() => {
    if (!user || user.isDevFallback) {
      setDbProjects([]);
      return;
    }
    let cancel = false;
    setDbLoading(true);
    void fetch("/api/projects")
      .then(async (r) => {
        const d = (await r.json()) as { ok?: boolean; projects?: IdeProjectRecord[]; error?: string };
        if (!cancel) {
          if (r.ok && d.ok) setDbProjects(d.projects ?? []);
          else setDbError(d.error || "Unable to load isolated projects.");
        }
      })
      .catch(() => {
        if (!cancel) setDbError("Failed to fetch projects.");
      })
      .finally(() => {
        if (!cancel) setDbLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [user]);

  const createDbProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dbName.trim()) return;
    setDbError(null);
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: dbName.trim(), description: dbDesc.trim() }),
    });
    const d = (await res.json()) as { ok?: boolean; project?: IdeProjectRecord; error?: string };
    if (!res.ok || !d.ok || !d.project) {
      setDbError(d.error || "Unable to create isolated project.");
      return;
    }
    setDbProjects((prev) => [d.project!, ...prev]);
    setDbName("");
    setDbDesc("");
  };

  const deleteDbProject = async (id: string) => {
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (res.ok) {
      setDbProjects((prev) => prev.filter((item) => item.id !== id));
    }
  };

  return (
    <ViewShell
      title="Projects"
      copy="Manage isolated, authenticated THRYVEXA workspaces backed by PGLite / PostgreSQL."
    >
      <div className="mb-6 rounded-xl border border-line bg-panel p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-medium text-ink">
            <FolderLock className="size-4 text-accent" />
            <span>Isolated User Projects (DB-Enforced)</span>
          </div>
          {user && !user.isDevFallback ? (
            <span className="font-mono text-[11px] text-ok">Owner scoped: {user.primaryEmail || user.id}</span>
          ) : null}
        </div>

        {!isPending && (!user || user.isDevFallback) ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-void px-3 py-2.5 text-xs text-mist">
            <span>Sign in to create persistent, strictly isolated projects in PGLite/Postgres.</span>
            <Link
              to="/login"
              className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg hover:opacity-90"
            >
              Sign in
            </Link>
          </div>
        ) : (
          <>
            <form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={(e) => void createDbProject(e)}>
              <input
                value={dbName}
                onChange={(e) => setDbName(e.target.value)}
                placeholder="New isolated project name..."
                maxLength={80}
                className="h-9 flex-1 rounded-lg border border-line bg-void px-3 text-xs text-ink outline-none focus:border-accent"
              />
              <input
                value={dbDesc}
                onChange={(e) => setDbDesc(e.target.value)}
                placeholder="Description (optional)"
                maxLength={200}
                className="h-9 flex-1 rounded-lg border border-line bg-void px-3 text-xs text-ink outline-none focus:border-accent"
              />
              <button
                type="submit"
                disabled={!dbName.trim()}
                className="tvx-interactive inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-medium text-accent-fg disabled:opacity-40"
              >
                <Plus className="size-3.5" />
                Create Project
              </button>
            </form>
            {dbError ? <p className="mt-2 text-xs text-danger">{dbError}</p> : null}
            <div className="mt-3 space-y-1.5">
              {dbLoading ? (
                <p className="text-xs text-mist">Loading user projects...</p>
              ) : dbProjects.length === 0 ? (
                <p className="text-xs text-dim">No database projects created yet for this account.</p>
              ) : (
                dbProjects.map((proj) => (
                  <div
                    key={proj.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-line bg-void px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-xs font-medium text-ink">
                        <span className="truncate">{proj.name}</span>
                        <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-[10px] text-mist uppercase">
                          {proj.role}
                        </span>
                      </div>
                      {proj.description ? (
                        <p className="truncate text-[11px] text-mist">{proj.description}</p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveWorkspaceName(proj.name);
                          useTYC.getState().setView("ide");
                        }}
                        className="rounded border border-line px-2 py-1 text-[11px] text-mist hover:bg-raised hover:text-ink"
                      >
                        Open IDE
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete isolated project ${proj.name}`}
                        onClick={() => void deleteDbProject(proj.id)}
                        className="grid size-7 place-items-center rounded text-dim hover:text-danger"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </div>
    </ViewShell>
  );
}

function ViewShell({ title, copy, children }: { title: string; copy: string; children: React.ReactNode }) {
  return (
    <section className="custom-scroll min-h-0 flex-1 overflow-y-auto px-6 py-10">
      <div className="mx-auto max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-sm text-mist">{copy}</p>
        <div className="mt-8">{children}</div>
      </div>
    </section>
  );
}

import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { BookOpen, Database, FolderLock, MessagesSquare, Plus, RefreshCw, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import type { IndexedProjectFile, ProjectMemoryRecord } from "@/modules/project-context/context.server";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { findBot, isBotId, type BotId } from "@/lib/bots";
import type { LaneId } from "@/lib/crew";
import { useCrew } from "@/lib/crew-store";
import { useIdeStore } from "@/lib/ide-store";
import { SEED_KNOWLEDGE, useLibrary } from "@/lib/library-store";
import { useTYC } from "@/lib/store";
import { sendPrompt } from "@/lib/send-prompt";
import { siteTitleFrom } from "@/lib/parse-site";
import type { IdeProjectRecord } from "@/modules/projects/projects.server";
import { BotStage } from "./BotStage";

export function KnowledgeHub() {
  const { user, isPending } = useCurrentUserState();
  const notes = useLibrary((s) => s.knowledge);
  const addNote = useLibrary((s) => s.addNote);
  const removeNote = useLibrary((s) => s.removeNote);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [openId, setOpenId] = useState<string | null>(notes[0]?.id ?? null);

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
      copy="Persistent architecture decisions, codebase symbol index injected into the 15-agent DAG, and shared TYC workspace notes."
    >
      <div className="mb-6 space-y-3 rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-medium text-ink">
            <Database className="size-4 text-accent" />
            <span>Codebase Indexer & Scoped Project Memory</span>
          </div>
          {user && !user.isDevFallback ? (
            <button
              type="button"
              onClick={() => void runIndexer()}
              disabled={indexing}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-void px-3 text-xs font-medium text-ink hover:bg-raised disabled:opacity-50"
            >
              <RefreshCw className={indexing ? "size-3.5 animate-spin" : "size-3.5"} />
              {indexing ? "Indexing symbols..." : `Index Workspace (${indexedFiles.length} files)`}
            </button>
          ) : null}
        </div>

        {!isPending && (!user || user.isDevFallback) ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-void px-3 py-2 text-xs text-mist">
            <span>Sign in to persist per-project architecture memory & symbol indexes.</span>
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
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg disabled:opacity-40"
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
            ) : null}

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

      <form
        className="mb-4 space-y-2 rounded-xl border border-line p-3"
        onSubmit={(event) => {
          event.preventDefault();
          addNote({ title, body });
          setTitle("");
          setBody("");
        }}
      >
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Note title"
          maxLength={120}
          className="h-10 w-full rounded-lg border border-line bg-void px-3 text-sm outline-none placeholder:text-dim"
        />
        <textarea
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="What should every bot treat as true?"
          maxLength={4000}
          className="min-h-24 w-full resize-y rounded-lg border border-line bg-void px-3 py-2 text-sm outline-none placeholder:text-dim"
        />
        <button
          type="submit"
          disabled={!title.trim() || !body.trim()}
          className="inline-flex h-10 items-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-40"
        >
          <Plus className="size-4" />
          Save note
        </button>
      </form>
      {notes.length === 0 ? (
        <div className="space-y-3 rounded-xl border border-dashed border-line bg-void p-4">
          <p className="text-sm text-mist">
            No workspace notes yet. Add project doctrine above or load labeled example notes for testing.
          </p>
          <button
            type="button"
            onClick={() => {
              for (const sample of [...SEED_KNOWLEDGE].reverse()) {
                addNote({
                  title: `[Example] ${sample.title}`,
                  body: sample.body,
                });
              }
              toast.success("Loaded labeled example notes");
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs text-mist transition hover:bg-raised hover:text-ink"
          >
            <BookOpen className="size-3.5" />
            Load Sample Notes (Example)
          </button>
        </div>
      ) : (
        <div className="divide-y divide-line rounded-xl border border-line">
          {notes.map((note) => {
            const open = openId === note.id;
            return (
              <article key={note.id} className="px-4 py-3">
                <div className="flex items-start gap-3">
                  <button type="button" className="flex min-w-0 flex-1 items-start gap-3 text-left" onClick={() => setOpenId(open ? null : note.id)}>
                    <BookOpen className="mt-0.5 size-4 shrink-0 text-mist" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{note.title}</span>
                      <span className="block text-xs text-mist">{open ? "Saved for the crew" : note.body.slice(0, 88)}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${note.title}`}
                    className="grid size-8 shrink-0 place-items-center rounded-md text-mist hover:text-danger"
                    onClick={() => removeNote(note.id)}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
                {open && <p className="mt-3 whitespace-pre-wrap pl-7 text-sm leading-6 text-mist">{note.body}</p>}
              </article>
            );
          })}
        </div>
      )}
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
    <ViewShell title="Sites" copy="Websites TYC AI has built in this workspace.">
      <button
        type="button"
        className="mb-4 inline-flex h-10 items-center rounded-lg bg-accent px-4 text-sm font-medium text-accent-fg"
        onClick={() => {
          setMode("build");
          newChat();
        }}
      >
        New website
      </button>
      {sites.length === 0 ? (
        <p className="text-sm text-mist">No sites yet. Ask TYC to build one.</p>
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
                  <div className="min-w-0">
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
  const setBot = useTYC((s) => s.setBot);
  const thinking = useTYC((s) => s.isThinking);
  const projects = useLibrary((s) => s.projects);
  const addProject = useLibrary((s) => s.addProject);
  const removeProject = useLibrary((s) => s.removeProject);
  const setActiveWorkspaceName = useIdeStore((s) => s.setActiveWorkspaceName);

  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [botId, setBotId] = useState<BotId>("kite");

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
      copy="Manage isolated authenticated database projects alongside quick TYC crew starter workspaces."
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
                className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-medium text-accent-fg disabled:opacity-40"
              >
                <Plus className="size-3.5" />
                Create Isolated Project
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

      <form
        className="mb-4 space-y-2 rounded-xl border border-line p-3"
        onSubmit={(event) => {
          event.preventDefault();
          addProject({ name, status: "Open", botId, prompt });
          setName("");
          setPrompt("");
        }}
      >
        <div className="grid gap-2 sm:grid-cols-[1fr_9rem]">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Project name"
            maxLength={80}
            className="h-10 w-full rounded-lg border border-line bg-void px-3 text-sm outline-none placeholder:text-dim"
          />
          <select
            value={botId}
            onChange={(event) => {
              if (isBotId(event.target.value)) setBotId(event.target.value);
            }}
            className="h-10 rounded-lg border border-line bg-void px-2 text-sm outline-none"
            aria-label="Lead bot"
          >
            {["kite", "veda", "forge", "anvil", "muse", "scribe", "sentinel"].map((id) => (
              <option key={id} value={id}>
                {findBot(id as BotId).name}
              </option>
            ))}
          </select>
        </div>
        <textarea
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="The brief this project starts from"
          maxLength={2000}
          className="min-h-20 w-full resize-y rounded-lg border border-line bg-void px-3 py-2 text-sm outline-none placeholder:text-dim"
        />
        <button
          type="submit"
          disabled={!name.trim() || !prompt.trim()}
          className="inline-flex h-10 items-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-40"
        >
          <Plus className="size-4" />
          Add project
        </button>
      </form>
      <button
        type="button"
        className="mb-2 flex h-12 w-full items-center gap-3 rounded-xl border border-line px-4 text-left hover:bg-raised"
        onClick={() => useTYC.getState().setView("crew")}
      >
        <Users className="size-4 text-mist" />
        <span>
          <span className="block text-sm font-medium">Open the crew</span>
          <span className="block text-xs text-mist">The shared board for one brief</span>
        </span>
      </button>
      <button
        type="button"
        className="mb-4 flex h-12 w-full items-center gap-3 rounded-xl border border-line px-4 text-left hover:bg-raised"
        onClick={() => useTYC.getState().setView("group")}
      >
        <MessagesSquare className="size-4 text-mist" />
        <span>
          <span className="block text-sm font-medium">Group bots chat</span>
          <span className="block text-xs text-mist">They share the work, fix bugs, and the UI</span>
        </span>
      </button>
      <div className="divide-y divide-line rounded-xl border border-line">
        {projects.map((p) => {
          const bot = findBot(p.botId);
          return (
            <div key={p.id} className="flex items-center gap-2 px-3 py-2">
              <button
                type="button"
                disabled={thinking}
                className="flex min-w-0 flex-1 items-center gap-3 py-1 text-left disabled:opacity-50"
                onClick={() => {
                  setBot(p.botId);
                  useTYC.getState().setView("home");
                  void sendPrompt(p.prompt);
                }}
              >
                <BotStage motion={bot.motion} className="size-10 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{p.name}</span>
                  <span className="block text-xs text-mist">
                    {bot.name} · {p.status}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="h-10 shrink-0 rounded-lg border border-line px-3 text-xs text-mist hover:bg-raised hover:text-ink"
                onClick={() => openShared(p, "crew")}
              >
                Crew
              </button>
              <button
                type="button"
                className="h-10 shrink-0 rounded-lg border border-line px-3 text-xs text-mist hover:bg-raised hover:text-ink"
                onClick={() => openShared(p, "group")}
              >
                Group
              </button>
              <button
                type="button"
                aria-label={`Delete ${p.name}`}
                className="grid size-8 shrink-0 place-items-center rounded-md text-mist hover:text-danger"
                onClick={() => removeProject(p.id)}
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ViewShell>
  );
}

function openShared(p: { name: string; status: string; prompt: string }, view: "crew" | "group") {
  const lanes: LaneId[] =
    view === "group"
      ? ["strategy", "frontend", "backend", "marketing", "brand", "review"]
      : p.status === "Build"
        ? ["frontend", "backend", "review"]
        : p.status === "Research"
          ? ["research", "strategy", "review"]
          : p.status === "Creative"
            ? ["brand", "marketing", "frontend"]
            : ["strategy", "marketing", "ops", "review"];
  useCrew.getState().create({ name: p.name, brief: p.prompt, lanes });
  useTYC.getState().setView(view);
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

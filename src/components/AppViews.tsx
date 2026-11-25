import { useState } from "react";
import { BookOpen, MessagesSquare, Plus, Trash2, Users } from "lucide-react";
import { findBot, isBotId, type BotId } from "@/lib/bots";
import type { LaneId } from "@/lib/crew";
import { useCrew } from "@/lib/crew-store";
import { useLibrary } from "@/lib/library-store";
import { useTYC } from "@/lib/store";
import { sendPrompt } from "@/lib/send-prompt";
import { siteTitleFrom } from "@/lib/parse-site";
import { BotStage } from "./BotStage";

export function KnowledgeHub() {
  const notes = useLibrary((s) => s.knowledge);
  const addNote = useLibrary((s) => s.addNote);
  const removeNote = useLibrary((s) => s.removeNote);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [openId, setOpenId] = useState<string | null>(notes[0]?.id ?? null);

  return (
    <ViewShell title="Knowledge" copy="Notes the bots read before they answer. Saved on the TYC server for this workspace.">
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
        <p className="text-sm text-mist">No notes yet.</p>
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
  const setBot = useTYC((s) => s.setBot);
  const thinking = useTYC((s) => s.isThinking);
  const projects = useLibrary((s) => s.projects);
  const addProject = useLibrary((s) => s.addProject);
  const removeProject = useLibrary((s) => s.removeProject);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [botId, setBotId] = useState<BotId>("kite");

  return (
    <ViewShell title="Projects" copy="A single bot, the crew board, or the group chat on one project. The list is stored with the workspace.">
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

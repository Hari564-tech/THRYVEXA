import { useEffect, useState } from "react";
import { ArrowUp, ExternalLink, Play, Plus, Sparkles, Square, Trash2 } from "lucide-react";
import { findBot, isBotId } from "@/lib/bots";
import { findLane, laneState, type ArtifactStatus, type CrewProject, type CrewTurn, type LaneId } from "@/lib/crew";
import { assignAndBuildGroupProject, runGroupRound, shipCrewPage, stopCrew, talkToGroup } from "@/lib/crew-run";
import { useCrew } from "@/lib/crew-store";
import { GROUP_ACTIONS, GROUP_LANES, SHARE_SLOTS, findGroupAction } from "@/lib/group";
import { siteTitleFrom } from "@/lib/parse-site";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";
import { useStickToBottom } from "@/hooks/use-stick-to-bottom";
import { BotStage } from "./BotStage";
import { Markdown } from "./markdown";

type Pane = "chat" | "shared" | "projects";
type Target = "room" | LaneId;

const STATUS: Record<ArtifactStatus | "empty", string> = {
  ready: "Ready",
  draft: "Draft",
  blocked: "Blocked",
  empty: "Open",
};

export function GroupRoom() {
  const projects = useCrew((s) => s.projects);
  const activeId = useCrew((s) => s.activeId);
  const previewOpen = useTYC((s) => s.previewOpen);
  const project = projects.find((p) => p.id === activeId) ?? projects[0];
  const [pane, setPane] = useState<Pane>("chat");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (useTYC.getState().commandOpen) return;
      if (useCrew.getState().running) stopCrew();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!project) {
    return (
      <section className="custom-scroll min-h-0 flex-1 overflow-y-auto px-4 py-8">
        <div className="mx-auto w-full max-w-lg">
          <h1 className="text-2xl font-semibold tracking-tight">One project. Every bot.</h1>
          <p className="mt-2 text-sm leading-relaxed text-mist">
            Frontend, backend, and marketing sit in the same chat. They share the work, fix bugs, and tighten the UI together.
          </p>
          <CreateGroup
            onCreate={() => {
              setPane("chat");
            }}
          />
        </div>
      </section>
    );
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <GroupHeader project={project} pane={pane} setPane={setPane} previewOpen={previewOpen} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col xl:flex-row">
        <ProjectRail
          projects={projects}
          activeId={project.id}
          className={pane === "projects" ? "flex" : previewOpen ? "hidden 2xl:flex" : "hidden xl:flex"}
          onOpen={() => setPane("chat")}
        />
        <GroupChat
          project={project}
          className={pane === "chat" ? "flex" : previewOpen ? "hidden 2xl:flex" : "hidden xl:flex"}
        />
        <SharedProject
          project={project}
          className={pane === "shared" ? "flex" : previewOpen ? "hidden 2xl:flex" : "hidden xl:flex"}
        />
      </div>
    </section>
  );
}

function GroupHeader({
  project,
  pane,
  setPane,
  previewOpen,
}: {
  project: CrewProject;
  pane: Pane;
  setPane: (pane: Pane) => void;
  previewOpen: boolean;
}) {
  const running = useCrew((s) => s.running);
  const phase = useCrew((s) => s.phase);
  const runningLane = useCrew((s) => s.runningLane);
  const seat = runningLane ? findBot(findLane(runningLane).botId).name : "The group";

  return (
    <div className="shrink-0 border-b border-line">
      <div className="flex items-start justify-between gap-3 px-3 py-3 sm:px-4">
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold tracking-tight">{project.name}</h1>
          <p className="mt-0.5 text-xs text-mist">
            {running ? (
              <span className="shimmer-text font-medium">
                {seat} · {phase || "Working"}
              </span>
            ) : (
              "Group bots · one project, shared work"
            )}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {running ? (
            <button
              type="button"
              onClick={() => stopCrew()}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-raised px-3 text-sm hover:bg-hover"
            >
              <Square className="size-3.5" />
              Stop
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void assignAndBuildGroupProject(project.id)}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-sm font-medium text-accent-fg hover:opacity-90 shadow-sm"
              >
                <Play className="size-3.5 fill-current" />
                Assign & Build
              </button>
              {project.siteHtml ? (
                <button
                  type="button"
                  onClick={() => {
                    const title = siteTitleFrom(project.siteHtml!, project.name);
                    useTYC.getState().setPreview(project.siteHtml!, title);
                  }}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-line bg-raised px-3 text-sm text-ink hover:bg-hover"
                >
                  <ExternalLink className="size-3.5" />
                  Preview site
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => useTYC.getState().setView("crew")}
                className="inline-flex h-10 items-center rounded-lg border border-line px-3 text-sm text-mist hover:bg-raised hover:text-ink"
              >
                Crew board
              </button>
            </>
          )}
        </div>
      </div>
      <div className={cn("flex gap-1 border-t border-line p-1", previewOpen ? "2xl:hidden" : "xl:hidden")}>
        {(
          [
            ["chat", "Chat"],
            ["shared", "Shared"],
            ["projects", "Projects"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setPane(id)}
            className={cn("h-10 flex-1 rounded-lg text-sm", pane === id ? "bg-raised text-ink" : "text-mist")}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

function GroupChat({ project, className }: { project: CrewProject; className?: string }) {
  const running = useCrew((s) => s.running);
  const { scrollerRef, contentRef, showJump, jump, arm } = useStickToBottom(running);

  useEffect(() => {
    arm();
  }, [project.id, project.turns.length, arm]);

  return (
    <div className={cn("relative min-h-0 min-w-0 flex-1 flex-col xl:min-w-[340px]", className)}>
      <ActionSection projectId={project.id} />
      <div ref={scrollerRef} className="chat-scroller custom-scroll min-h-0 flex-1 overflow-y-auto px-4">
        <div ref={contentRef} className="mx-auto flex w-full max-w-2xl flex-col gap-6 py-6">
          <p className="text-sm leading-relaxed text-mist">{project.brief}</p>
          {project.turns.length === 0 ? (
            <p className="text-sm text-dim">
              The room is quiet. Share the work, or tell the group what is still wrong.
            </p>
          ) : (
            project.turns.map((turn) => <TurnView key={turn.id} turn={turn} />)
          )}
          <div aria-hidden className={running ? "stream-spacer shrink-0" : "h-2"} />
        </div>
      </div>
      {showJump ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-28 flex justify-center">
          <button
            type="button"
            onClick={jump}
            className="pointer-events-auto h-9 rounded-full border border-line bg-panel px-3 text-xs text-mist"
          >
            Jump to latest
          </button>
        </div>
      ) : null}
      <Composer project={project} />
    </div>
  );
}

function ActionSection({ projectId }: { projectId: string }) {
  const running = useCrew((s) => s.running);
  return (
    <div className="shrink-0 border-b border-line px-3 py-3 sm:px-4">
      <div className="mx-auto w-full max-w-2xl">
        <div className="text-xs tracking-wide text-dim uppercase">Work together</div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {GROUP_ACTIONS.map((action) => (
            <button
              key={action.id}
              type="button"
              disabled={running}
              onClick={() => {
                if (action.id === "build") {
                  void assignAndBuildGroupProject(projectId, action.intro);
                } else {
                  void runGroupRound(projectId, action.intro, action.steps);
                }
              }}
              className={cn(
                "min-h-16 rounded-xl border border-line bg-panel px-3 py-2.5 text-left hover:bg-raised disabled:opacity-40",
                action.id === "build" && "col-span-2 border-accent/40 bg-accent/10 hover:bg-accent/20",
              )}
            >
              <div className="flex items-center justify-between">
                <span className="block text-sm font-medium">{action.label}</span>
                {action.id === "build" ? <Play className="size-3.5 fill-current text-accent" /> : null}
              </div>
              <span className="mt-0.5 block text-xs leading-snug text-mist">{action.detail}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function TurnView({ turn }: { turn: CrewTurn }) {
  const phase = useCrew((s) => s.phase);
  if (turn.author === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap">
          {turn.content}
        </div>
      </div>
    );
  }
  const bot = isBotId(turn.author) ? findBot(turn.author) : findBot("core");
  const empty = Boolean(turn.streaming && !turn.content);
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <BotStage motion={bot.motion} working={Boolean(turn.streaming)} className="size-7" />
        <span className="text-xs text-mist">{bot.name}</span>
        {turn.lane ? <span className="text-xs text-dim">{slotLabel(turn.lane)}</span> : null}
      </div>
      {empty ? (
        <span className="shimmer-text text-sm font-medium">{phase || bot.phases[0]}</span>
      ) : (
        <Markdown content={turn.content} caret={Boolean(turn.streaming)} />
      )}
    </div>
  );
}

function Composer({ project }: { project: CrewProject }) {
  const running = useCrew((s) => s.running);
  const [text, setText] = useState("");
  const [target, setTarget] = useState<Target>("room");

  useEffect(() => {
    setText("");
    setTarget("room");
  }, [project.id]);

  const send = () => {
    const value = text.trim();
    if (!value || running) return;
    setText("");
    void talkToGroup(project.id, value, target);
  };

  const seats: { id: Target; label: string }[] = [
    { id: "room", label: "The group" },
    ...SHARE_SLOTS.map((slot) => ({ id: slot.lane as Target, label: slot.label })),
  ];

  return (
    <form
      className="composer-pad shrink-0 border-t border-line px-3 pt-2"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <div className="custom-scroll mx-auto flex w-full max-w-2xl gap-1 overflow-x-auto pb-2">
        {seats.map((seat) => (
          <button
            key={seat.id}
            type="button"
            onClick={() => setTarget(seat.id)}
            className={cn(
              "h-8 shrink-0 rounded-full border px-3 text-xs",
              target === seat.id ? "border-ink/40 bg-raised text-ink" : "border-line text-mist",
            )}
          >
            {seat.label}
          </button>
        ))}
      </div>
      <div className="mx-auto flex w-full max-w-2xl items-end gap-2 rounded-2xl border border-line bg-raised p-2">
        <textarea
          value={text}
          rows={1}
          disabled={running}
          placeholder={
            target === "room"
              ? "Tell the group. Try @Forge, or ask them to fix the empty state."
              : `Tell ${slotLabel(target)} what to change`
          }
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          className="max-h-32 min-h-11 flex-1 resize-none bg-transparent px-2 py-2.5 text-sm outline-none placeholder:text-dim"
        />
        <button
          type="submit"
          disabled={running || !text.trim()}
          aria-label="Send to the group"
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg disabled:bg-hover disabled:text-dim"
        >
          <ArrowUp className="size-5" />
        </button>
      </div>
    </form>
  );
}

function SharedProject({ project, className }: { project: CrewProject; className?: string }) {
  const running = useCrew((s) => s.running);
  const runningLane = useCrew((s) => s.runningLane);
  const [open, setOpen] = useState<LaneId | null>("frontend");
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskLane, setNewTaskLane] = useState<LaneId>("frontend");

  return (
    <aside
      className={cn(
        "custom-scroll min-h-0 w-full shrink-0 flex-col overflow-y-auto border-line xl:w-72 xl:border-l 2xl:w-80",
        className,
      )}
    >
      <div className="px-4 py-4">
        {project.siteHtml ? (
          <div className="mb-4 rounded-xl border border-ok/30 bg-ok/5 p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-ok uppercase tracking-wider">Live Site Shipped</span>
              <span className="text-[11px] text-dim">{new Date(project.updatedAt).toLocaleTimeString()}</span>
            </div>
            <p className="mt-1 text-sm font-medium text-ink truncate">
              {siteTitleFrom(project.siteHtml, project.name)}
            </p>
            <div className="mt-2.5 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  const title = siteTitleFrom(project.siteHtml!, project.name);
                  useTYC.getState().setPreview(project.siteHtml!, title);
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 rounded-lg bg-accent text-accent-fg text-xs font-medium hover:opacity-90"
              >
                <ExternalLink className="size-3" />
                Open preview
              </button>
              <button
                type="button"
                disabled={running}
                onClick={() => void shipCrewPage(project.id)}
                className="inline-flex items-center justify-center gap-1 h-8 px-2.5 rounded-lg border border-line bg-panel text-xs text-mist hover:text-ink disabled:opacity-40"
              >
                Rebuild
              </button>
            </div>
          </div>
        ) : null}

        <div className="mb-5">
          <div className="flex items-center justify-between">
            <div className="text-xs tracking-wide text-dim uppercase">Assigned Work</div>
            <span className="text-xs text-mist">
              {project.tasks.filter((t) => t.status === "done").length} of {project.tasks.length} done
            </span>
          </div>
          <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-panel">
            {project.tasks.length === 0 ? (
              <li className="px-3 py-3 text-xs text-dim">
                No tasks assigned yet. Click "Assign & Build" or ask the group to allocate work.
              </li>
            ) : (
              project.tasks.map((task) => (
                <li key={task.id} className="flex items-center gap-2 px-2.5 py-1.5">
                  <button
                    type="button"
                    onClick={() => useCrew.getState().cycleTask(project.id, task.id)}
                    className={cn(
                      "h-6 shrink-0 rounded-full border px-2 text-[10px] font-medium transition-colors",
                      task.status === "done"
                        ? "border-ok/40 text-ok bg-ok/10"
                        : task.status === "doing"
                          ? "border-amber/40 text-amber bg-amber/10"
                          : "border-line text-mist",
                    )}
                  >
                    {task.status === "doing" ? "Doing" : task.status === "done" ? "Done" : "Open"}
                  </button>
                  <span className={cn("min-w-0 flex-1 text-xs", task.status === "done" && "text-dim line-through")}>
                    <span className="block truncate font-medium">{task.title}</span>
                    <span className="block text-[10px] text-dim">{findLane(task.lane).label}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${task.title}`}
                    className="grid size-6 place-items-center text-mist hover:text-danger"
                    onClick={() => useCrew.getState().removeTask(project.id, task.id)}
                  >
                    <Trash2 className="size-3" />
                  </button>
                </li>
              ))
            )}
          </ul>
          <form
            className="mt-2 flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (!newTaskTitle.trim()) return;
              useCrew.getState().addTask(project.id, { title: newTaskTitle, lane: newTaskLane });
              setNewTaskTitle("");
            }}
          >
            <input
              value={newTaskTitle}
              onChange={(e) => setNewTaskTitle(e.target.value)}
              placeholder="Assign new task..."
              className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-void px-2 text-xs outline-none placeholder:text-dim"
            />
            <select
              value={newTaskLane}
              onChange={(e) => setNewTaskLane(e.target.value as LaneId)}
              className="h-8 rounded-lg border border-line bg-void px-1 text-[11px] text-ink"
              aria-label="Assign to seat"
            >
              {SHARE_SLOTS.map((slot) => (
                <option key={slot.lane} value={slot.lane}>
                  {slot.label}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={!newTaskTitle.trim()}
              className="h-8 rounded-lg bg-raised px-2.5 text-xs font-medium disabled:opacity-40"
            >
              Add
            </button>
          </form>
        </div>

        <div className="text-xs tracking-wide text-dim uppercase">Shared specifications</div>
        <p className="mt-1 text-xs leading-relaxed text-mist">
          Specialist artifacts produced by the group.
        </p>
        <div className="mt-3 space-y-2">
          {SHARE_SLOTS.map((slot) => {
            const artifact = project.artifacts.find((item) => item.lane === slot.lane);
            const state = laneState(project, slot.lane);
            const bot = findBot(findLane(slot.lane).botId);
            const expanded = open === slot.lane;
            return (
              <article key={slot.lane} className="rounded-xl border border-line bg-panel">
                <button
                  type="button"
                  onClick={() => setOpen(expanded ? null : slot.lane)}
                  className="flex w-full items-center gap-2 px-3 py-2.5 text-left"
                >
                  <BotStage
                    motion={bot.motion}
                    working={runningLane === slot.lane}
                    active={state === "ready"}
                    className="size-8 shrink-0"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{slot.label}</span>
                    <span className="block truncate text-xs text-mist">
                      {bot.name} · {artifact?.title ?? slot.hint}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "text-xs",
                      state === "blocked" ? "text-danger" : state === "ready" ? "text-ok" : "text-dim",
                    )}
                  >
                    {STATUS[state]}
                  </span>
                </button>
                {expanded ? (
                  <div className="border-t border-line px-3 py-3">
                    {artifact ? (
                      <Markdown content={artifact.body} />
                    ) : (
                      <p className="text-sm text-dim">{bot.name} has not shared this yet.</p>
                    )}
                    <button
                      type="button"
                      disabled={running}
                      onClick={() => {
                        const action = findGroupAction(
                          slot.lane === "review" ? "bugs" : slot.lane === "brand" ? "ux" : "share",
                        );
                        const step = action.steps.find((item) => item.lane === slot.lane) ?? action.steps[0];
                        void runGroupRound(project.id, `Update ${slot.label.toLowerCase()}.`, [step]);
                      }}
                      className="mt-3 h-10 w-full rounded-lg border border-line text-sm text-mist hover:bg-raised hover:text-ink disabled:opacity-40"
                    >
                      Ask {bot.name} to update
                    </button>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      </div>
    </aside>
  );
}

function ProjectRail({
  projects,
  activeId,
  className,
  onOpen,
}: {
  projects: CrewProject[];
  activeId: string;
  className?: string;
  onOpen: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const running = useCrew((s) => s.running);

  return (
    <aside
      className={cn(
        "custom-scroll min-h-0 w-full shrink-0 flex-col overflow-y-auto border-line bg-panel xl:w-52 xl:border-r 2xl:w-60",
        className,
      )}
    >
      <div className="p-2">
        <button
          type="button"
          onClick={() => setCreating((value) => !value)}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-raised text-sm hover:bg-hover"
        >
          <Plus className="size-4" />
          New group
        </button>
      </div>
      {creating ? (
        <div className="px-2 pb-3">
          <CreateGroup
            compact
            onCreate={() => {
              setCreating(false);
              onOpen();
            }}
          />
        </div>
      ) : null}
      <div className="space-y-0.5 px-2 pb-3">
        {projects.map((item) => (
          <div
            key={item.id}
            className={cn("group relative rounded-lg", item.id === activeId ? "bg-raised" : "hover:bg-raised")}
          >
            <button
              type="button"
              onClick={() => {
                useCrew.getState().select(item.id);
                onOpen();
              }}
              className="block w-full px-2.5 py-2 pr-8 text-left"
            >
              <span className="block truncate text-sm">{item.name}</span>
              <span className="block truncate text-xs text-dim">Shared with the crew</span>
            </button>
            <button
              type="button"
              disabled={running}
              aria-label={`Delete ${item.name}`}
              className="absolute top-1.5 right-1 flex size-8 items-center justify-center rounded-md text-mist hover:text-danger disabled:opacity-40"
              onClick={() => useCrew.getState().remove(item.id)}
            >
              <Trash2 className="size-3.5" />
            </button>
          </div>
        ))}
      </div>
    </aside>
  );
}

const TEMPLATES = [
  {
    name: "Apex Ledger",
    label: "Crypto Tracker",
    brief: "Real-time cryptocurrency portfolio tracker with live market prices, asset allocation charts, and clean responsive UI.",
  },
  {
    name: "Orbit OS",
    label: "SaaS Workspace",
    brief: "AI workspace for startup operators with collaborative strategy docs, interactive prototypes, and system health metrics.",
  },
  {
    name: "Aura Commerce",
    label: "Brand Store",
    brief: "Direct-to-consumer lifestyle brand storefront with curated catalog, cart drawer, customer reviews, and fast checkout flow.",
  },
];

function CreateGroup({ onCreate, compact }: { onCreate: () => void; compact?: boolean }) {
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");

  return (
    <form
      className={cn("space-y-3", !compact && "mt-6")}
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim() || !brief.trim()) return;
        useCrew.getState().create({ name, brief, lanes: GROUP_LANES });
        onCreate();
      }}
    >
      <div className="flex flex-wrap items-center gap-1.5 pb-1">
        <span className="text-[11px] font-medium text-dim mr-1 flex items-center gap-1">
          <Sparkles className="size-3 text-accent" />
          Sample templates:
        </span>
        {TEMPLATES.map((t) => (
          <button
            key={t.name}
            type="button"
            onClick={() => {
              setName(t.name);
              setBrief(t.brief);
            }}
            className="rounded-full border border-line bg-raised px-2.5 py-1 text-xs text-mist hover:text-ink hover:border-ink/30 transition-colors"
          >
            {t.label}
          </button>
        ))}
      </div>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Project name (e.g. Apex Ledger)"
        className="h-11 w-full rounded-lg border border-line bg-void px-3 text-sm outline-none placeholder:text-dim"
      />
      <textarea
        value={brief}
        onChange={(e) => setBrief(e.target.value)}
        placeholder="What the group is building, who it is for, and key features to ship."
        rows={compact ? 4 : 5}
        className="w-full resize-none rounded-lg border border-line bg-void px-3 py-2 text-sm leading-relaxed outline-none placeholder:text-dim"
      />
      <button
        type="submit"
        disabled={!name.trim() || !brief.trim()}
        className="h-10 w-full rounded-lg bg-accent text-sm font-medium text-accent-fg disabled:bg-hover disabled:text-dim hover:opacity-90 transition-opacity"
      >
        Open the group
      </button>
    </form>
  );
}

function slotLabel(lane: LaneId) {
  return SHARE_SLOTS.find((slot) => slot.lane === lane)?.label ?? findLane(lane).label;
}

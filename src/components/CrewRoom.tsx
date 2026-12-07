import { useEffect, useState } from "react";
import { ArrowUp, Copy, Plus, Sparkles, Square, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { findBot, isBotId } from "@/lib/bots";
import {
  LANES,
  PRESETS,
  boardText,
  findLane,
  laneState,
  orderedLanes,
  type ArtifactStatus,
  type CrewProject,
  type CrewTurn,
  type LaneId,
} from "@/lib/crew";
import { askCrew, handoff, readRoom, runCrew, shipCrewPage, standup, stopCrew } from "@/lib/crew-run";
import { useCrew } from "@/lib/crew-store";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";
import { useStickToBottom } from "@/hooks/use-stick-to-bottom";
import { BotStage } from "./BotStage";
import { Markdown } from "./markdown";

type Pane = "chat" | "board" | "projects";
type Target = "room" | LaneId;

const STATUS: Record<ArtifactStatus | "empty", string> = {
  ready: "Ready",
  draft: "Draft",
  blocked: "Blocked",
  empty: "Open",
};

export function CrewRoom() {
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
          <h1 className="text-2xl font-semibold tracking-tight">One brief. Every seat.</h1>
          <p className="mt-2 text-sm text-mist">
            Strategy, research, frontend, backend, and marketing write into the same board. Each bot keeps its job.
          </p>
          <CreateForm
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
      <CrewHeader project={project} pane={pane} setPane={setPane} previewOpen={previewOpen} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col xl:flex-row">
        <ProjectRail
          projects={projects}
          activeId={project.id}
          className={pane === "projects" ? "flex" : previewOpen ? "hidden 2xl:flex" : "hidden xl:flex"}
          onOpen={() => setPane("chat")}
        />
        <Room
          project={project}
          className={pane === "chat" ? "flex" : previewOpen ? "hidden 2xl:flex" : "hidden xl:flex"}
        />
        <Board
          project={project}
          className={pane === "board" ? "flex" : previewOpen ? "hidden 2xl:flex" : "hidden xl:flex"}
        />
      </div>
    </section>
  );
}

function CrewHeader({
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
  const lanes = orderedLanes(project.lanes);
  const ready = lanes.filter((l) => laneState(project, l.id) === "ready").length;
  const blocked = lanes.filter((l) => laneState(project, l.id) === "blocked").length;
  const seat = runningLane ? findBot(findLane(runningLane).botId).name : "TYC";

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
              <>
                {ready} of {lanes.length} ready
                {blocked ? ` · ${blocked} blocked` : ""}
              </>
            )}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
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
            <button
              type="button"
              onClick={() => void runCrew(project.id, "open")}
              className="inline-flex h-10 items-center rounded-lg bg-accent px-3 text-sm font-medium text-accent-fg"
            >
              Run open lanes
            </button>
          )}
        </div>
      </div>
      <div className="custom-scroll flex gap-1 overflow-x-auto px-3 pb-3 sm:px-4">
        <TextButton disabled={running} onClick={() => useTYC.getState().setView("group")}>
          Group bots
        </TextButton>
        <TextButton disabled={running} onClick={() => void runCrew(project.id, "all")}>
          Full crew
        </TextButton>
        <TextButton disabled={running} onClick={() => void readRoom(project.id)}>
          Read the room
        </TextButton>
        <TextButton disabled={running} onClick={() => void standup(project.id)}>
          This week
        </TextButton>
        <TextButton
          disabled={running}
          onClick={() => {
            if (!project.lanes.includes("frontend")) {
              useCrew.getState().setLanes(project.id, [...project.lanes, "frontend"]);
            }
            void shipCrewPage(project.id);
          }}
        >
          Ship page
        </TextButton>
        {project.siteHtml ? (
          <TextButton
            onClick={() => useTYC.getState().setPreview(project.siteHtml ?? null, project.name)}
          >
            Open page
          </TextButton>
        ) : null}
        <TextButton
          onClick={async () => {
            await navigator.clipboard.writeText(boardText(project));
            toast.success("Board copied");
          }}
        >
          <Copy className="size-3.5" />
          Copy board
        </TextButton>
      </div>
      {running ? (
        <div className="build-bar">
          <span />
        </div>
      ) : null}
      <div className={cn("flex gap-1 border-t border-line p-1", previewOpen ? "2xl:hidden" : "xl:hidden")}>
        {(
          [
            ["chat", "Room"],
            ["board", "Board"],
            ["projects", "Projects"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setPane(id)}
            className={cn(
              "h-10 flex-1 rounded-lg text-sm",
              pane === id ? "bg-raised text-ink" : "text-mist",
            )}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

function TextButton({
  children,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line px-3 text-xs text-mist hover:bg-raised hover:text-ink disabled:opacity-40"
    >
      {children}
    </button>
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
    <aside className={cn("custom-scroll min-h-0 w-full shrink-0 flex-col overflow-y-auto border-line bg-panel xl:w-52 xl:border-r 2xl:w-60", className)}>
      <div className="p-2">
        <button
          type="button"
          onClick={() => setCreating((v) => !v)}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-raised text-sm hover:bg-hover"
        >
          <Plus className="size-4" />
          New crew
        </button>
      </div>
      {creating ? (
        <div className="px-2 pb-3">
          <CreateForm
            compact
            onCreate={() => {
              setCreating(false);
              onOpen();
            }}
          />
        </div>
      ) : null}
      <div className="space-y-0.5 px-2 pb-3">
        {projects.map((p) => {
          const ready = p.artifacts.filter((a) => a.status === "ready" && p.lanes.includes(a.lane)).length;
          return (
            <div
              key={p.id}
              className={cn("group relative rounded-lg", p.id === activeId ? "bg-raised" : "hover:bg-raised")}
            >
              <button
                type="button"
                onClick={() => {
                  useCrew.getState().select(p.id);
                  onOpen();
                }}
                className="block w-full px-2.5 py-2 pr-8 text-left"
              >
                <span className="block truncate text-sm">{p.name}</span>
                <span className="block truncate text-xs text-dim">
                  {p.lanes.length} seats · {ready} ready
                </span>
              </button>
              <button
                type="button"
                disabled={running}
                aria-label={`Delete ${p.name}`}
                className="absolute top-1.5 right-1 flex size-8 items-center justify-center rounded-md text-mist hover:text-danger disabled:opacity-40"
                onClick={() => useCrew.getState().remove(p.id)}
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

function CreateForm({ onCreate, compact }: { onCreate: () => void; compact?: boolean }) {
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [lanes, setLanes] = useState<LaneId[]>(PRESETS[0].lanes);
  const preset = PRESETS.find((p) => p.lanes.join() === lanes.join())?.id;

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

  return (
    <form
      className={cn("space-y-3", !compact && "mt-6")}
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim() || !brief.trim() || !lanes.length) return;
        useCrew.getState().create({ name, brief, lanes });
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
      <div className="flex flex-wrap gap-1">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setLanes(p.lanes)}
            className={cn(
              "h-8 rounded-full border px-3 text-xs",
              preset === p.id ? "border-ink/40 bg-raised text-ink" : "border-line text-mist",
            )}
          >
            {p.label}
          </button>
        ))}
      </div>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Project name"
        className="h-11 w-full rounded-lg border border-line bg-void px-3 text-sm outline-none placeholder:text-dim"
      />
      <textarea
        value={brief}
        onChange={(e) => setBrief(e.target.value)}
        placeholder="The brief every bot will share. What it is, who it is for, and what must not be claimed."
        rows={compact ? 4 : 6}
        className="w-full resize-none rounded-lg border border-line bg-void px-3 py-2 text-sm leading-relaxed outline-none placeholder:text-dim"
      />
      <div className="flex flex-wrap gap-1">
        {LANES.map((lane) => {
          const on = lanes.includes(lane.id);
          return (
            <button
              key={lane.id}
              type="button"
              onClick={() =>
                setLanes((curr) => {
                  const next = on ? curr.filter((id) => id !== lane.id) : [...curr, lane.id];
                  return next.length ? next : curr;
                })
              }
              className={cn(
                "h-8 rounded-full border px-2.5 text-xs",
                on ? "border-ink/30 text-ink" : "border-transparent text-dim",
              )}
            >
              {lane.label}
            </button>
          );
        })}
      </div>
      <button
        type="submit"
        disabled={!name.trim() || !brief.trim()}
        className="h-10 w-full rounded-lg bg-accent text-sm font-medium text-accent-fg disabled:bg-hover disabled:text-dim"
      >
        Open the room
      </button>
    </form>
  );
}

function Room({ project, className }: { project: CrewProject; className?: string }) {
  const running = useCrew((s) => s.running);
  const { scrollerRef, contentRef, showJump, jump, arm } = useStickToBottom(running);

  useEffect(() => {
    arm();
  }, [project.id, project.turns.length, arm]);

  return (
    <div className={cn("relative min-h-0 min-w-0 flex-1 flex-col xl:min-w-[340px]", className)}>
      <SeatStrip project={project} />
      <div ref={scrollerRef} className="chat-scroller custom-scroll min-h-0 flex-1 overflow-y-auto px-4">
        <div ref={contentRef} className="mx-auto flex w-full max-w-2xl flex-col gap-6 py-6">
          <p className="text-sm leading-relaxed text-mist">{project.brief}</p>
          {project.turns.length === 0 ? (
            <p className="text-sm text-dim">
              The board is empty. Run the open lanes, or tell a seat what to change.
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

function SeatStrip({ project }: { project: CrewProject }) {
  const runningLane = useCrew((s) => s.runningLane);
  const lanes = orderedLanes(project.lanes);
  return (
    <div className="custom-scroll flex gap-2 overflow-x-auto border-b border-line px-3 py-2">
      {lanes.map((lane) => {
        const bot = findBot(lane.botId);
        const state = laneState(project, lane.id);
        const live = runningLane === lane.id;
        return (
          <div key={lane.id} title={`${lane.label} · ${STATUS[state]}`} className="flex h-12 shrink-0 items-center gap-2 rounded-full border border-line pr-3 pl-1">
            <BotStage motion={bot.motion} working={live} active={state === "ready"} className="size-8" />
            <span className="text-xs">
              <span className="block leading-none font-medium">{bot.name}</span>
              <span
                className={cn(
                  "mt-1 block leading-none",
                  state === "blocked" ? "text-danger" : state === "ready" ? "text-ok" : "text-dim",
                )}
              >
                {live ? "Writing" : lane.label}
              </span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

function TurnView({ turn }: { turn: CrewTurn }) {
  const phase = useCrew((s) => s.phase);
  if (turn.author === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%]">
          {turn.lane ? (
            <div className="mb-1 text-right text-xs text-dim">to {findLane(turn.lane).label}</div>
          ) : null}
          <div className="rounded-2xl bg-raised px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap">
            {turn.content}
          </div>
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
        {turn.lane ? <span className="text-xs text-dim">{findLane(turn.lane).label}</span> : null}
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
  const lanes = orderedLanes(project.lanes);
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
    void askCrew(project.id, value, target);
  };

  return (
    <form
      className="composer-pad shrink-0 border-t border-line px-3 pt-2"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <div className="custom-scroll mx-auto flex w-full max-w-2xl gap-1 overflow-x-auto pb-2">
        <Chip on={target === "room"} onClick={() => setTarget("room")}>
          The room
        </Chip>
        {lanes.map((lane) => (
          <Chip key={lane.id} on={target === lane.id} onClick={() => setTarget(lane.id)}>
            {findBot(lane.botId).name}
          </Chip>
        ))}
      </div>
      <div className="mx-auto flex w-full max-w-2xl items-end gap-2 rounded-2xl border border-line bg-raised p-2">
        <textarea
          value={text}
          rows={1}
          disabled={running}
          placeholder={
            target === "room"
              ? "Talk to the room. Start with @Forge to seat a specialist."
              : `Tell ${findBot(findLane(target).botId).name} what to change`
          }
          onChange={(e) => {
            const value = e.target.value;
            setText(value);
            const mentioned = mentionTarget(value, lanes.map((l) => l.id));
            if (mentioned) setTarget(mentioned);
          }}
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
          aria-label="Send to the crew"
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg disabled:bg-hover disabled:text-dim"
        >
          <ArrowUp className="size-5" />
        </button>
      </div>
    </form>
  );
}

function Chip({ children, on, onClick }: { children: React.ReactNode; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "h-8 shrink-0 rounded-full border px-3 text-xs",
        on ? "border-ink/40 bg-raised text-ink" : "border-line text-mist",
      )}
    >
      {children}
    </button>
  );
}

function mentionTarget(value: string, lanes: LaneId[]): Target | null {
  const match = value.match(/^@([A-Za-z]+)/);
  if (!match) return null;
  const name = match[1].toLowerCase();
  if (name === "tyc" || name === "room") return "room";
  const lane = lanes
    .map((id) => findLane(id))
    .find((item) => findBot(item.botId).name.toLowerCase() === name);
  return lane?.id ?? null;
}

function Board({ project, className }: { project: CrewProject; className?: string }) {
  const running = useCrew((s) => s.running);
  const runningLane = useCrew((s) => s.runningLane);
  const lanes = orderedLanes(project.lanes);
  const blocked = lanes.filter((l) => laneState(project, l.id) === "blocked");
  const [open, setOpen] = useState<LaneId | null>(null);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskLane, setTaskLane] = useState<LaneId>(lanes[0]?.id ?? "frontend");
  const shown = open ?? runningLane ?? blocked[0]?.id ?? null;
  const laneValue = project.lanes.includes(taskLane) ? taskLane : (lanes[0]?.id ?? "frontend");

  useEffect(() => {
    setTaskLane(orderedLanes(project.lanes)[0]?.id ?? "frontend");
  }, [project.id, project.lanes]);

  return (
    <aside className={cn("custom-scroll min-h-0 w-full shrink-0 flex-col overflow-y-auto border-line xl:w-80 xl:border-l 2xl:w-96", className)}>
      <div className="space-y-4 px-4 py-4">
        <div>
          <div className="text-xs tracking-wide text-dim uppercase">Shared brief</div>
          <textarea
            value={project.brief}
            onChange={(e) => useCrew.getState().setBrief(project.id, e.target.value)}
            rows={4}
            className="mt-2 w-full resize-none rounded-xl border border-line bg-void px-3 py-2 text-sm leading-relaxed outline-none"
          />
        </div>

        {blocked.length ? (
          <div className="rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
            {blocked.map((l) => findLane(l.id).label).join(", ")} blocked a claim. Ship will leave it out.
          </div>
        ) : null}

        <div>
          <div className="text-xs tracking-wide text-dim uppercase">The board</div>
          <div className="mt-2 space-y-2">
            {lanes.map((lane) => {
              const artifact = project.artifacts.find((a) => a.lane === lane.id);
              const state = laneState(project, lane.id);
              const bot = findBot(lane.botId);
              const expanded = shown === lane.id;
              return (
                <article key={lane.id} className="rounded-xl border border-line bg-panel">
                  <button
                    type="button"
                    onClick={() => setOpen(expanded ? null : lane.id)}
                    className="flex w-full items-center gap-2 px-3 py-2.5 text-left"
                  >
                    <BotStage motion={bot.motion} working={runningLane === lane.id} className="size-8 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {artifact?.title ?? lane.label}
                      </span>
                      <span className="block truncate text-xs text-mist">
                        {bot.name} · {lane.hint}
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
                  {expanded && artifact ? (
                    <div className="border-t border-line px-3 py-3">
                      <Markdown content={artifact.body} />
                      <label className="mt-3 block text-xs text-dim">
                        Hand to
                        <select
                          className="mt-1 h-10 w-full rounded-lg border border-line bg-void px-2 text-sm text-ink"
                          value=""
                          disabled={running}
                          onChange={(e) => {
                            const to = e.target.value as LaneId;
                            if (to) void handoff(project.id, lane.id, to);
                          }}
                        >
                          <option value="">Choose a seat</option>
                          {lanes
                            .filter((l) => l.id !== lane.id)
                            .map((l) => (
                              <option key={l.id} value={l.id}>
                                {findBot(l.botId).name} · {l.label}
                              </option>
                            ))}
                        </select>
                      </label>
                    </div>
                  ) : null}
                  {expanded && !artifact ? (
                    <p className="border-t border-line px-3 py-3 text-sm text-dim">
                      {bot.name} has not written this yet.
                    </p>
                  ) : null}
                </article>
              );
            })}
          </div>
        </div>

        <div>
          <div className="text-xs tracking-wide text-dim uppercase">Shared work</div>
          <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
            {project.tasks.length === 0 ? (
              <li className="px-3 py-3 text-sm text-dim">No shared tasks yet.</li>
            ) : (
              project.tasks.map((task) => (
                <li key={task.id} className="flex items-center gap-2 px-2 py-1.5">
                  <button
                    type="button"
                    onClick={() => useCrew.getState().cycleTask(project.id, task.id)}
                    className={cn(
                      "h-8 shrink-0 rounded-full border px-2.5 text-xs",
                      task.status === "done"
                        ? "border-ok/40 text-ok"
                        : task.status === "doing"
                          ? "border-amber/40 text-amber"
                          : "border-line text-mist",
                    )}
                  >
                    {task.status === "doing" ? "Doing" : task.status === "done" ? "Done" : "Open"}
                  </button>
                  <span className={cn("min-w-0 flex-1 text-sm", task.status === "done" && "text-dim line-through")}>
                    <span className="block truncate">{task.title}</span>
                    <span className="block text-xs text-dim">{findLane(task.lane).label}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${task.title}`}
                    className="grid size-8 place-items-center text-mist hover:text-danger"
                    onClick={() => useCrew.getState().removeTask(project.id, task.id)}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              ))
            )}
          </ul>
          <form
            className="mt-2 flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              useCrew.getState().addTask(project.id, { title: taskTitle, lane: laneValue });
              setTaskTitle("");
            }}
          >
            <input
              value={taskTitle}
              onChange={(e) => setTaskTitle(e.target.value)}
              placeholder="Add work for a seat"
              className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-void px-2 text-sm outline-none placeholder:text-dim"
            />
            <select
              value={laneValue}
              onChange={(e) => setTaskLane(e.target.value as LaneId)}
              className="h-10 rounded-lg border border-line bg-void px-1 text-xs text-ink"
              aria-label="Assign to"
            >
              {lanes.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={!taskTitle.trim()}
              className="h-10 rounded-lg bg-raised px-3 text-sm disabled:text-dim"
            >
              Add
            </button>
          </form>
        </div>

        <div>
          <div className="text-xs tracking-wide text-dim uppercase">Seats in the room</div>
          <div className="mt-2 flex flex-wrap gap-1">
            {LANES.map((lane) => {
              const on = project.lanes.includes(lane.id);
              return (
                <button
                  key={lane.id}
                  type="button"
                  disabled={running}
                  onClick={() => useCrew.getState().toggleLane(project.id, lane.id)}
                  className={cn(
                    "h-8 rounded-full border px-2.5 text-xs disabled:opacity-40",
                    on ? "border-ink/30 text-ink" : "border-line text-dim",
                  )}
                >
                  {findBot(lane.botId).name}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
}

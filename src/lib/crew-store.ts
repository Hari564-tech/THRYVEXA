import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  LANE_ORDER,
  PRESETS,
  SEED_CREW,
  type ArtifactStatus,
  type CrewProject,
  type CrewTask,
  type CrewTurn,
  type LaneId,
  type TaskStatus,
} from "./crew";
import { uid } from "./utils";

type CrewState = {
  projects: CrewProject[];
  activeId: string | null;
  running: boolean;
  runningLane: LaneId | null;
  phase: string;
  select: (id: string) => void;
  create: (input: { name: string; brief: string; lanes: LaneId[] }) => string;
  remove: (id: string) => void;
  setName: (id: string, name: string) => void;
  setBrief: (id: string, brief: string) => void;
  setLanes: (id: string, lanes: LaneId[]) => void;
  toggleLane: (id: string, lane: LaneId) => void;
  pushTurn: (projectId: string, turn: Omit<CrewTurn, "id" | "createdAt"> & { id?: string }) => string;
  patchTurn: (projectId: string, turnId: string, content: string, streaming: boolean) => void;
  upsertArtifact: (
    projectId: string,
    artifact: { lane: LaneId; title: string; body: string; status: ArtifactStatus },
  ) => void;
  setSite: (projectId: string, html: string) => void;
  addTask: (projectId: string, task: { title: string; lane: LaneId }) => void;
  cycleTask: (projectId: string, taskId: string) => void;
  removeTask: (projectId: string, taskId: string) => void;
  setRun: (running: boolean, lane?: LaneId | null, phase?: string) => void;
};

function sortLanes(lanes: LaneId[]) {
  return LANE_ORDER.filter((id) => lanes.includes(id));
}

function touch(project: CrewProject, patch: Partial<CrewProject>): CrewProject {
  return { ...project, ...patch, updatedAt: Date.now() };
}

export const useCrew = create<CrewState>()(
  persist(
    (set, get) => ({
      projects: SEED_CREW,
      activeId: SEED_CREW[0]?.id ?? null,
      running: false,
      runningLane: null,
      phase: "",
      select: (id) => set({ activeId: id }),
      create: ({ name, brief, lanes }) => {
        const id = uid("crew");
        const project: CrewProject = {
          id,
          name: name.trim() || "Untitled crew",
          brief: brief.trim(),
          lanes: sortLanes(lanes.length ? lanes : PRESETS[0].lanes),
          turns: [],
          artifacts: [],
          tasks: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        set({ projects: [project, ...get().projects], activeId: id });
        return id;
      },
      remove: (id) => {
        const projects = get().projects.filter((p) => p.id !== id);
        set({
          projects,
          activeId: get().activeId === id ? (projects[0]?.id ?? null) : get().activeId,
        });
      },
      setName: (id, name) =>
        set({
          projects: get().projects.map((p) =>
            p.id === id ? touch(p, { name: name.trim() || p.name }) : p,
          ),
        }),
      setBrief: (id, brief) =>
        set({
          projects: get().projects.map((p) => (p.id === id ? touch(p, { brief }) : p)),
        }),
      setLanes: (id, lanes) =>
        set({
          projects: get().projects.map((p) =>
            p.id === id ? touch(p, { lanes: sortLanes(lanes) }) : p,
          ),
        }),
      toggleLane: (id, lane) => {
        const project = get().projects.find((p) => p.id === id);
        if (!project) return;
        const has = project.lanes.includes(lane);
        const lanes = has ? project.lanes.filter((l) => l !== lane) : [...project.lanes, lane];
        if (!lanes.length) return;
        get().setLanes(id, lanes);
      },
      pushTurn: (projectId, turn) => {
        const id = turn.id ?? uid("t");
        const next: CrewTurn = {
          id,
          author: turn.author,
          lane: turn.lane,
          content: turn.content,
          streaming: turn.streaming,
          createdAt: Date.now(),
        };
        set({
          projects: get().projects.map((p) =>
            p.id === projectId ? touch(p, { turns: [...p.turns, next] }) : p,
          ),
        });
        return id;
      },
      patchTurn: (projectId, turnId, content, streaming) =>
        set({
          projects: get().projects.map((p) =>
            p.id !== projectId
              ? p
              : touch(p, {
                  turns: p.turns.map((t) => (t.id === turnId ? { ...t, content, streaming } : t)),
                }),
          ),
        }),
      upsertArtifact: (projectId, artifact) =>
        set({
          projects: get().projects.map((p) => {
            if (p.id !== projectId) return p;
            const next = { ...artifact, updatedAt: Date.now() };
            const exists = p.artifacts.some((a) => a.lane === artifact.lane);
            return touch(p, {
              artifacts: exists
                ? p.artifacts.map((a) => (a.lane === artifact.lane ? next : a))
                : [...p.artifacts, next],
            });
          }),
        }),
      setSite: (projectId, html) =>
        set({
          projects: get().projects.map((p) => (p.id === projectId ? touch(p, { siteHtml: html }) : p)),
        }),
      addTask: (projectId, task) => {
        const title = task.title.trim().slice(0, 140);
        if (!title) return;
        const next: CrewTask = { id: uid("task"), title, lane: task.lane, status: "open" };
        set({
          projects: get().projects.map((p) =>
            p.id === projectId ? touch(p, { tasks: [...(p.tasks ?? []), next] }) : p,
          ),
        });
      },
      cycleTask: (projectId, taskId) => {
        const order: TaskStatus[] = ["open", "doing", "done"];
        set({
          projects: get().projects.map((p) => {
            if (p.id !== projectId) return p;
            return touch(p, {
              tasks: (p.tasks ?? []).map((t) => {
                if (t.id !== taskId) return t;
                const i = order.indexOf(t.status);
                return { ...t, status: order[(i + 1) % order.length] };
              }),
            });
          }),
        });
      },
      removeTask: (projectId, taskId) =>
        set({
          projects: get().projects.map((p) =>
            p.id === projectId
              ? touch(p, { tasks: (p.tasks ?? []).filter((t) => t.id !== taskId) })
              : p,
          ),
        }),
      setRun: (running, lane = null, phase = "") => set({ running, runningLane: lane, phase }),
    }),
    {
      name: "tyc-crew-v2",
      skipHydration: true,
      partialize: (s) => ({
        projects: s.projects,
        activeId: s.activeId,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        state.running = false;
        state.runningLane = null;
        state.phase = "";
        if (!Array.isArray(state.projects)) {
          state.projects = [];
          state.activeId = null;
        }
        state.projects = state.projects
          .filter((p) => p && p.id !== "crew_fieldglass")
          .map((p) => {
            const lanes = sortLanes((p.lanes ?? []).filter((id): id is LaneId => LANE_ORDER.includes(id)));
            return {
              ...p,
              lanes: lanes.length ? lanes : PRESETS[0].lanes,
              turns: (p.turns ?? []).map((t) => ({ ...t, streaming: false })),
              artifacts: p.artifacts ?? [],
              tasks: (p.tasks ?? []).filter(
                (t) => t && LANE_ORDER.includes(t.lane) && (t.status === "open" || t.status === "doing" || t.status === "done"),
              ),
            };
          });
        if (state.activeId && !state.projects.some((p) => p.id === state.activeId)) {
          state.activeId = state.projects[0]?.id ?? null;
        }
      },
    },
  ),
);

export function activeCrew(): CrewProject | undefined {
  const { projects, activeId } = useCrew.getState();
  return projects.find((p) => p.id === activeId);
}

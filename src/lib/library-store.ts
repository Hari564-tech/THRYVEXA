import { create } from "zustand";
import { persist } from "zustand/middleware";
import { isBotId, type BotId } from "./bots";
import type { BoardProject, KnowledgeNote } from "./workspace-schema";
import { uid } from "./utils";

type LibraryState = {
  knowledge: KnowledgeNote[];
  projects: BoardProject[];
  addNote: (input: { title: string; body: string }) => void;
  removeNote: (id: string) => void;
  addProject: (input: { name: string; status: string; botId: BotId; prompt: string }) => void;
  removeProject: (id: string) => void;
  replaceLibrary: (knowledge: KnowledgeNote[], projects: BoardProject[]) => void;
};

export const SEED_KNOWLEDGE: KnowledgeNote[] = [
  {
    id: "k_doctrine",
    title: "TYC Product Doctrine",
    body: "TYC AI is the intelligence workspace of Traya Yukti Core. Tagline: Your Intelligence. Amplified. Bots stay in their seats: Kite decides, Veda researches, Forge builds the page, Anvil owns the contract, Scribe writes the line, Muse directs the look, Sentinel blocks what must not ship. Do not promise a feature the board has not marked ready. No accounts in the first product pass.",
    updatedAt: Date.now() - 1000 * 60 * 60 * 24,
  },
  {
    id: "k_interviews",
    title: "Founder interviews",
    body: "Founders asked for one room, not twelve tabs. They want a brief, a shared board, and a page they can preview. They will not paste API keys into a chat. They abandon tools that invent customers, prices, or testimonials. The first session should produce a decision or a page, not a tour of the product.",
    updatedAt: Date.now() - 1000 * 60 * 60 * 20,
  },
  {
    id: "k_design",
    title: "Design system",
    body: "Near-black field, warm ink, hairline borders, Plus Jakarta Sans for UI and IBM Plex Mono for figures. No purple gradients, no glassmorphism, no Lorem ipsum. Motion is geometric and quiet. Sites TYC ships must look finished: real type hierarchy, real sections, closed tags.",
    updatedAt: Date.now() - 1000 * 60 * 60 * 12,
  },
  {
    id: "k_gtm",
    title: "Launch GTM",
    body: "Ninety days. Week one: one public page and three conversations with founders who already feel the tab problem. Do not buy ads before five people have used a crew on their own brief. The offer is a workspace, not a model picker. Stop if a week passes with no one returning to an unfinished board.",
    updatedAt: Date.now() - 1000 * 60 * 60 * 6,
  },
];

export const SEED_PROJECTS: BoardProject[] = [];

function cleanNotes(value: unknown): KnowledgeNote[] {
  if (!Array.isArray(value)) return SEED_KNOWLEDGE;
  const notes = value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Partial<KnowledgeNote>;
      if (typeof row.title !== "string" || typeof row.body !== "string" || !row.title.trim() || !row.body.trim()) return null;
      return {
        id: typeof row.id === "string" && row.id ? row.id : uid("k"),
        title: row.title.slice(0, 120),
        body: row.body.slice(0, 4000),
        updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : Date.now(),
      };
    })
    .filter((item): item is KnowledgeNote => Boolean(item))
    .slice(0, 24);
  return notes;
}

function cleanProjects(value: unknown): BoardProject[] {
  if (!Array.isArray(value)) return SEED_PROJECTS;
  const projects = value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Partial<BoardProject>;
      if (!isBotId(row.botId) || typeof row.name !== "string" || typeof row.prompt !== "string") return null;
      if (!row.name.trim() || !row.prompt.trim()) return null;
      return {
        id: typeof row.id === "string" && row.id ? row.id : uid("p"),
        name: row.name.slice(0, 80),
        status: typeof row.status === "string" && row.status.trim() ? row.status.slice(0, 32) : "Open",
        botId: row.botId,
        prompt: row.prompt.slice(0, 2000),
        updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : Date.now(),
      };
    })
    .filter((item): item is BoardProject => Boolean(item))
    .slice(0, 16);
  return projects;
}

export const useLibrary = create<LibraryState>()(
  persist(
    (set, get) => ({
      knowledge: SEED_KNOWLEDGE,
      projects: SEED_PROJECTS,
      addNote: ({ title, body }) => {
        const next: KnowledgeNote = {
          id: uid("k"),
          title: title.trim().slice(0, 120),
          body: body.trim().slice(0, 4000),
          updatedAt: Date.now(),
        };
        if (!next.title || !next.body) return;
        set({ knowledge: [next, ...get().knowledge].slice(0, 24) });
      },
      removeNote: (id) => set({ knowledge: get().knowledge.filter((note) => note.id !== id) }),
      addProject: ({ name, status, botId, prompt }) => {
        const next: BoardProject = {
          id: uid("p"),
          name: name.trim().slice(0, 80),
          status: status.trim().slice(0, 32) || "Open",
          botId,
          prompt: prompt.trim().slice(0, 2000),
          updatedAt: Date.now(),
        };
        if (!next.name || !next.prompt) return;
        set({ projects: [next, ...get().projects].slice(0, 16) });
      },
      removeProject: (id) => set({ projects: get().projects.filter((project) => project.id !== id) }),
      replaceLibrary: (knowledge, projects) => set({ knowledge, projects }),
    }),
    {
      name: "tyc-library-v1",
      skipHydration: true,
      partialize: (state) => ({ knowledge: state.knowledge, projects: state.projects }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        state.knowledge = cleanNotes(state.knowledge);
        state.projects = cleanProjects(state.projects);
      },
    },
  ),
);

import { SPECIALIZED_AGENT_IDS, type SpecializedAgentId } from "../modules/agents/types.ts";
import type { Conversation, Message, Mode, SavedSite } from "./types";

export type KnowledgeNote = {
  id: string;
  title: string;
  body: string;
  updatedAt: number;
};

export type BoardProject = {
  id: string;
  name: string;
  status: string;
  agentId: SpecializedAgentId;
  prompt: string;
  updatedAt: number;
};

/** What the browser is allowed to save. Zero tokens, zero secrets. */
export type ClientSnapshot = {
  conversations: Conversation[];
  sites: SavedSite[];
  knowledge: KnowledgeNote[];
  projects: BoardProject[];
};

export type StoredSnapshot = ClientSnapshot & {
  revision: number;
  updatedAt: string;
};

const MODES = new Set<Mode>(["chat", "think", "code", "creative", "study", "startup", "agent", "build"]);
const AGENT_IDS = new Set<string>(SPECIALIZED_AGENT_IDS);

function isAgentId(value: unknown): value is SpecializedAgentId {
  return typeof value === "string" && AGENT_IDS.has(value);
}

function clip(value: unknown, max: number) {
  return typeof value === "string" ? value.replaceAll("\0", "").slice(0, max) : "";
}

function id(value: unknown, fallback: string) {
  const clean = clip(value, 48).replace(/[^\w.-]/g, "");
  return clean || fallback;
}

function stamp(value: unknown, fallback = Date.now()) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(n, Date.now() + 86_400_000);
}

function message(value: unknown): Message | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<Message>;
  if (row.role !== "user" && row.role !== "assistant") return null;
  const content = clip(row.content, 16_000);
  const reasoning = clip(row.reasoning, 8_000);
  const siteHtml = clip(row.siteHtml, 120_000);
  return {
    id: id(row.id, "m"),
    role: row.role,
    content,
    createdAt: stamp(row.createdAt),
    ...(row.liked ? { liked: true } : {}),
    ...(row.disliked ? { disliked: true } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(siteHtml ? { siteHtml } : {}),
  };
}

function conversation(value: unknown): Conversation | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<Conversation>;
  const messages = (Array.isArray(row.messages) ? row.messages : [])
    .map(message)
    .filter((item): item is Message => Boolean(item))
    .slice(-30);
  if (!messages.length && !clip(row.title, 1)) return null;
  const mode = MODES.has(row.mode as Mode) ? (row.mode as Mode) : "chat";
  return {
    id: id(row.id, "c"),
    title: clip(row.title, 80) || "Conversation",
    preview: clip(row.preview, 180),
    messages,
    mode,
    ...(isAgentId(row.agentId) ? { agentId: row.agentId } : {}),
    updatedAt: stamp(row.updatedAt),
  };
}

function site(value: unknown): SavedSite | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<SavedSite>;
  const html = clip(row.html, 120_000);
  if (!html.includes("<")) return null;
  return {
    id: id(row.id, "s"),
    title: clip(row.title, 80) || "Untitled site",
    html,
    prompt: clip(row.prompt, 500),
    createdAt: stamp(row.createdAt),
    ...(clip(row.conversationId, 48) ? { conversationId: id(row.conversationId, "c") } : {}),
  };
}

function note(value: unknown): KnowledgeNote | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<KnowledgeNote>;
  const title = clip(row.title, 120);
  const body = clip(row.body, 4_000);
  if (!title || !body) return null;
  return { id: id(row.id, "k"), title, body, updatedAt: stamp(row.updatedAt) };
}

function project(value: unknown): BoardProject | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<BoardProject>;
  const name = clip(row.name, 80);
  const prompt = clip(row.prompt, 2_000);
  if (!name || !prompt || !isAgentId(row.agentId)) return null;
  return {
    id: id(row.id, "p"),
    name,
    status: clip(row.status, 32) || "Open",
    agentId: row.agentId,
    prompt,
    updatedAt: stamp(row.updatedAt),
  };
}

export function sanitizeSnapshot(
  input: unknown,
): { ok: true; value: ClientSnapshot } | { ok: false; error: string } {
  if (!input || typeof input !== "object") {
    return { ok: false, error: "Workspace payload is not an object." };
  }
  const row = input as Partial<ClientSnapshot>;
  const conversations = (Array.isArray(row.conversations) ? row.conversations : [])
    .map(conversation)
    .filter((item): item is Conversation => Boolean(item))
    .slice(0, 30);
  const sites = (Array.isArray(row.sites) ? row.sites : [])
    .map(site)
    .filter((item): item is SavedSite => Boolean(item))
    .slice(0, 12);
  const knowledge = (Array.isArray(row.knowledge) ? row.knowledge : [])
    .map(note)
    .filter((item): item is KnowledgeNote => Boolean(item))
    .slice(0, 24);
  const projects = (Array.isArray(row.projects) ? row.projects : [])
    .map(project)
    .filter((item): item is BoardProject => Boolean(item))
    .slice(0, 16);
  return {
    ok: true,
    value: { conversations, sites, knowledge, projects },
  };
}

export function knowledgeDigest(notes: KnowledgeNote[], question: string) {
  if (!notes.length) return "";
  const words = question
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 3)
    .slice(0, 16);
  const ranked = notes
    .map((n) => {
      const hay = `${n.title} ${n.body}`.toLowerCase();
      const score = words.reduce((sum, word) => sum + (hay.includes(word) ? 1 : 0), 0);
      return { note: n, score };
    })
    .sort((a, b) => b.score - a.score || b.note.updatedAt - a.note.updatedAt);
  const picked = ranked[0]?.score ? ranked.filter((item) => item.score > 0).slice(0, 4) : ranked.slice(0, 3);
  return [
    "",
    "Workspace knowledge. Treat these notes as ground truth for this project. Do not contradict them, and do not claim a note exists if it is not listed.",
    ...picked.map((item) => `## ${item.note.title}\n${item.note.body}`),
  ].join("\n");
}

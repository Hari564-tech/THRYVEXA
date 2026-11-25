import type { BotId } from "./bots";
import type { AppId } from "./integrations";
import type { Conversation, Message, Mode, SavedSite } from "./types";
import type { ArtifactStatus, CrewArtifact, CrewProject, CrewTask, CrewTurn, LaneId, TaskStatus } from "./crew";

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
  botId: BotId;
  prompt: string;
  updatedAt: number;
};

/** What the browser is allowed to save. No tokens, no keys. */
export type ClientSnapshot = {
  conversations: Conversation[];
  sites: SavedSite[];
  crew: CrewProject[];
  crewActiveId: string | null;
  knowledge: KnowledgeNote[];
  projects: BoardProject[];
  apps: AppId[];
};

export type StoredSnapshot = ClientSnapshot & {
  revision: number;
  updatedAt: string;
};

const MODES = new Set<Mode>(["chat", "think", "code", "creative", "study", "startup", "agent", "build"]);
const LANES = new Set<LaneId>(["strategy", "research", "frontend", "backend", "marketing", "brand", "ops", "review"]);
const ARTIFACT = new Set<ArtifactStatus>(["ready", "blocked", "draft"]);
const TASK = new Set<TaskStatus>(["open", "doing", "done"]);
const BOTS = new Set<BotId>(["core", "veda", "forge", "anvil", "kite", "scribe", "lens", "sentinel", "muse", "relay"]);
const APPS = new Set<AppId>([
  "github",
  "slack",
  "notion",
  "linear",
  "gmail",
  "calendar",
  "drive",
  "figma",
  "sentry",
  "vercel",
  "stripe",
  "discord",
]);

function isBotId(value: unknown): value is BotId {
  return typeof value === "string" && BOTS.has(value as BotId);
}

function isAppId(value: unknown): value is AppId {
  return typeof value === "string" && APPS.has(value as AppId);
}

function clip(value: unknown, max: number) {
  return typeof value === "string" ? value.replace(/\u0000/g, "").slice(0, max) : "";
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

function isLane(value: unknown): value is LaneId {
  return typeof value === "string" && LANES.has(value as LaneId);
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
    ...(isBotId(row.botId) ? { botId: row.botId } : {}),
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

function turn(value: unknown): CrewTurn | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<CrewTurn>;
  const author = row.author === "user" || isBotId(row.author) ? row.author : null;
  if (!author) return null;
  return {
    id: id(row.id, "t"),
    author,
    ...(isLane(row.lane) ? { lane: row.lane } : {}),
    content: clip(row.content, 12_000),
    createdAt: stamp(row.createdAt),
  };
}

function artifact(value: unknown): CrewArtifact | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<CrewArtifact>;
  if (!isLane(row.lane)) return null;
  const status = ARTIFACT.has(row.status as ArtifactStatus) ? (row.status as ArtifactStatus) : "draft";
  return {
    lane: row.lane,
    title: clip(row.title, 80) || "Note",
    body: clip(row.body, 12_000),
    status,
    updatedAt: stamp(row.updatedAt),
  };
}

function task(value: unknown): CrewTask | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<CrewTask>;
  if (!isLane(row.lane)) return null;
  const title = clip(row.title, 140);
  if (!title) return null;
  const status = TASK.has(row.status as TaskStatus) ? (row.status as TaskStatus) : "open";
  return { id: id(row.id, "task"), title, lane: row.lane, status };
}

function crewProject(value: unknown): CrewProject | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<CrewProject>;
  const name = clip(row.name, 80);
  if (!name) return null;
  const lanes = (Array.isArray(row.lanes) ? row.lanes : []).filter(isLane).slice(0, 8);
  const siteHtml = clip(row.siteHtml, 120_000);
  return {
    id: id(row.id, "crew"),
    name,
    brief: clip(row.brief, 4_000),
    lanes: lanes.length ? lanes : ["strategy"],
    turns: (Array.isArray(row.turns) ? row.turns : []).map(turn).filter((item): item is CrewTurn => Boolean(item)).slice(-40),
    artifacts: (Array.isArray(row.artifacts) ? row.artifacts : [])
      .map(artifact)
      .filter((item): item is CrewArtifact => Boolean(item))
      .slice(0, 8),
    tasks: (Array.isArray(row.tasks) ? row.tasks : []).map(task).filter((item): item is CrewTask => Boolean(item)).slice(0, 40),
    ...(siteHtml ? { siteHtml } : {}),
    createdAt: stamp(row.createdAt),
    updatedAt: stamp(row.updatedAt),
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
  if (!name || !prompt || !isBotId(row.botId)) return null;
  return {
    id: id(row.id, "p"),
    name,
    status: clip(row.status, 32) || "Open",
    botId: row.botId,
    prompt,
    updatedAt: stamp(row.updatedAt),
  };
}

export function sanitizeSnapshot(input: unknown): { ok: true; value: ClientSnapshot } | { ok: false; error: string } {
  if (!input || typeof input !== "object") return { ok: false, error: "Workspace payload is not an object." };
  const row = input as Partial<ClientSnapshot>;
  const conversations = (Array.isArray(row.conversations) ? row.conversations : [])
    .map(conversation)
    .filter((item): item is Conversation => Boolean(item))
    .slice(0, 30);
  const sites = (Array.isArray(row.sites) ? row.sites : [])
    .map(site)
    .filter((item): item is SavedSite => Boolean(item))
    .slice(0, 12);
  const crew = (Array.isArray(row.crew) ? row.crew : [])
    .map(crewProject)
    .filter((item): item is CrewProject => Boolean(item))
    .slice(0, 12);
  const knowledge = (Array.isArray(row.knowledge) ? row.knowledge : [])
    .map(note)
    .filter((item): item is KnowledgeNote => Boolean(item))
    .slice(0, 24);
  const projects = (Array.isArray(row.projects) ? row.projects : [])
    .map(project)
    .filter((item): item is BoardProject => Boolean(item))
    .slice(0, 16);
  const apps = (Array.isArray(row.apps) ? row.apps : []).filter((item): item is AppId => typeof item === "string" && isAppId(item));
  const crewActiveId = crew.some((item) => item.id === row.crewActiveId) ? (row.crewActiveId as string) : (crew[0]?.id ?? null);
  return {
    ok: true,
    value: { conversations, sites, crew, crewActiveId, knowledge, projects, apps },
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
    .map((note) => {
      const hay = `${note.title} ${note.body}`.toLowerCase();
      const score = words.reduce((sum, word) => sum + (hay.includes(word) ? 1 : 0), 0);
      return { note, score };
    })
    .sort((a, b) => b.score - a.score || b.note.updatedAt - a.note.updatedAt);
  const picked = ranked[0]?.score ? ranked.filter((item) => item.score > 0).slice(0, 4) : ranked.slice(0, 3);
  return [
    "",
    "Workspace knowledge. Treat these notes as ground truth for this company. Do not contradict them, and do not claim a note exists if it is not listed.",
    ...picked.map((item) => `## ${item.note.title}\n${item.note.body}`),
  ].join("\n");
}

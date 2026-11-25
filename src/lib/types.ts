export type Mode = "chat" | "think" | "code" | "creative" | "study" | "startup" | "agent" | "build";

export const APP_VIEWS = [
  "ide",
  "home",
  "sites",
  "bots",
  "crew",
  "group",
  "knowledge",
  "projects",
  "agents",
  "marketplace",
  "models",
  "skills",
  "memory",
  "github",
  "testing",
  "deployment",
  "analytics",
] as const;

export type AppView = (typeof APP_VIEWS)[number];

export type ToolFlags = {
  web: boolean;
  think: boolean;
  build: boolean;
};

export type ChatRole = "user" | "assistant";

export type Message = {
  id: string;
  role: ChatRole;
  content: string;
  createdAt: number;
  liked?: boolean;
  disliked?: boolean;
  streaming?: boolean;
  reasoning?: string;
  reasoningMs?: number;
  siteHtml?: string;
};

export type Conversation = {
  id: string;
  title: string;
  preview: string;
  messages: Message[];
  mode: Mode;
  botId?: string;
  updatedAt: number;
};

export type SavedSite = {
  id: string;
  title: string;
  html: string;
  prompt: string;
  createdAt: number;
  conversationId?: string;
};

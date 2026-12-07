import { getOpenRouterByokKey, useIdeStore } from "./ide-store";
import type { AgentStepRecord, ChangedFileRecord, Mode, ToolFlags } from "./types";

export type ChatTurn = { role: "user" | "assistant"; content: string };

export type ChatAttachmentPayload = {
  kind: "file" | "code" | "image";
  name: string;
  content?: string;
};

export class ChatRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status = 500, code?: string) {
    super(message);
    this.name = "ChatRequestError";
    this.status = status;
    this.code = code;
  }
}

export interface ChatStreamResult {
  text: string;
  tokens: number;
  promptTokens: number;
  completionTokens: number;
  usageSource: "provider" | "estimated";
  provider?: string;
  model?: string;
  changedFiles?: ChangedFileRecord[];
  aborted: boolean;
}

export async function streamChat(opts: {
  messages: ChatTurn[];
  mode: Mode;
  chatMode?: "ask" | "plan" | "build" | "debug" | "review" | "agent";
  workspaceAgent?: boolean;
  projectId?: string;
  agentId?: string;
  attachments?: ChatAttachmentPayload[];
  tools: ToolFlags;
  model: string;
  botId?: string;
  workspace?: string;
  crew?: {
    project: string;
    brief: string;
    lane: string;
    owner: string;
    shared: string;
    intent: "pass" | "ask" | "ship";
  };
  onDelta: (chunk: string) => void;
  onReasoning?: (chunk: string) => void;
  onStatus?: (phase: string) => void;
  onAgentStep?: (step: AgentStepRecord) => void;
  onWorkspaceChanged?: (files: ChangedFileRecord[]) => void;
  signal?: AbortSignal;
}): Promise<ChatStreamResult> {
  const byok = getOpenRouterByokKey();
  const routingMode = useIdeStore.getState().routingMode;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (byok) headers["x-openrouter-key"] = byok;

  const res = await fetch("/api/chat", {
    method: "POST",
    headers,
    body: JSON.stringify({
      messages: opts.messages.slice(-12),
      mode: opts.mode,
      chatMode: opts.chatMode,
      workspaceAgent: opts.workspaceAgent,
      projectId: opts.projectId,
      agentId: opts.agentId,
      attachments: opts.attachments,
      routingMode,
      tools: opts.tools,
      model: opts.model,
      botId: opts.botId,
      workspace: opts.workspace,
      crew: opts.crew,
    }),
    signal: opts.signal,
  });

  if (!res.ok) {
    let detail = `THRYVEXA AI is unavailable (${res.status}).`;
    let code: string | undefined;
    try {
      const body = (await res.json()) as { error?: string; code?: string };
      if (body.error) detail = body.error;
      if (body.code) code = body.code;
    } catch {
      /* ignore */
    }
    throw new ChatRequestError(detail, res.status, code);
  }

  const ctype = res.headers.get("content-type") ?? "";
  if (ctype.includes("application/json")) {
    const body = (await res.json()) as {
      text?: string;
      reasoning?: string;
      tokens?: number;
      promptTokens?: number;
      completionTokens?: number;
      usageSource?: "provider" | "estimated";
      provider?: string;
      model?: string;
    };
    if (body.reasoning) opts.onReasoning?.(body.reasoning);
    const text = body.text ?? "";
    if (text) opts.onDelta(text);
    const est = Math.ceil(text.length / 4);
    const total = body.tokens ?? est;
    return {
      text,
      tokens: total,
      promptTokens: body.promptTokens ?? 0,
      completionTokens: body.completionTokens ?? total,
      usageSource: body.usageSource ?? "estimated",
      provider: body.provider,
      model: body.model,
      aborted: false,
    };
  }

  if (!res.body) throw new ChatRequestError("Empty response stream from THRYVEXA AI.", 502);

  opts.onStatus?.("Connecting");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let thinkBuf = "";
  let inThink = false;
  let aborted = false;
  let changedFiles: ChangedFileRecord[] = [];
  let usageMeta: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    source: "provider" | "estimated";
    provider?: string;
    model?: string;
  } | null = null;

  const pushContent = (chunk: string) => {
    if (!chunk) return;
    let rest = chunk;
    if (!inThink && rest.includes("<think>")) {
      const i = rest.indexOf("<think>");
      const before = rest.slice(0, i);
      if (before) {
        text += before;
        opts.onDelta(before);
      }
      inThink = true;
      rest = rest.slice(i + 7);
    }
    if (inThink) {
      const end = rest.indexOf("</think>");
      if (end === -1) {
        thinkBuf += rest;
        opts.onReasoning?.(rest);
        return;
      }
      const reason = rest.slice(0, end);
      thinkBuf += reason;
      if (reason) opts.onReasoning?.(reason);
      inThink = false;
      rest = rest.slice(end + 8).replace(/^\n+/, "");
    }
    if (rest) {
      text += rest;
      opts.onDelta(rest);
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      for (const line of parts) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(":")) continue;
        if (!trimmed.startsWith("data:")) continue;
        const data = trimmed.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        try {
          const json = JSON.parse(data) as {
            type?: string;
            text?: string;
            code?: string;
            step?: AgentStepRecord;
            changedFiles?: ChangedFileRecord[];
            promptTokens?: number;
            completionTokens?: number;
            totalTokens?: number;
            source?: "provider" | "estimated";
            provider?: string;
            model?: string;
            choices?: {
              delta?: {
                content?: string;
                reasoning?: string;
                reasoning_content?: string;
              };
            }[];
          };
          if (json.type === "status" && json.text) {
            opts.onStatus?.(json.text);
            continue;
          }
          if (json.type === "agent_step" && json.step) {
            opts.onAgentStep?.(json.step);
            continue;
          }
          if (json.type === "workspace_changed" && Array.isArray(json.changedFiles)) {
            changedFiles = json.changedFiles;
            opts.onWorkspaceChanged?.(json.changedFiles);
            continue;
          }
          if (json.type === "reasoning" && json.text) {
            opts.onReasoning?.(json.text);
            continue;
          }
          if (json.type === "content" && json.text) {
            pushContent(json.text);
            continue;
          }
          if (json.type === "usage") {
            usageMeta = {
              promptTokens: json.promptTokens ?? 0,
              completionTokens: json.completionTokens ?? 0,
              totalTokens: json.totalTokens ?? (json.promptTokens ?? 0) + (json.completionTokens ?? 0),
              source: json.source ?? "estimated",
              provider: json.provider,
              model: json.model,
            };
            continue;
          }
          if (json.type === "error" && json.text) {
            throw new ChatRequestError(json.text, 502, json.code);
          }
          const delta = json.choices?.[0]?.delta;
          const reason = delta?.reasoning ?? delta?.reasoning_content;
          if (reason) opts.onReasoning?.(reason);
          if (delta?.content) pushContent(delta.content);
        } catch (err) {
          if (err instanceof Error && err.message && !err.message.includes("JSON")) throw err;
        }
      }
    }
  } catch (err) {
    if (opts.signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      aborted = true;
    } else {
      throw err;
    }
  }

  const estimatedOut = Math.ceil((text.length + thinkBuf.length) / 4);
  return {
    text,
    tokens: usageMeta?.totalTokens ?? estimatedOut,
    promptTokens: usageMeta?.promptTokens ?? 0,
    completionTokens: usageMeta?.completionTokens ?? estimatedOut,
    usageSource: usageMeta?.source ?? "estimated",
    provider: usageMeta?.provider,
    model: usageMeta?.model,
    changedFiles,
    aborted,
  };
}

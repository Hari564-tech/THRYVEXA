import { getOpenRouterByokKey, useIdeStore } from "./ide-store";
import type { Mode, ToolFlags } from "./types";

export type ChatTurn = { role: "user" | "assistant"; content: string };

export type ChatAttachmentPayload = {
  kind: "file" | "code" | "image";
  name: string;
  content?: string;
};

export async function streamChat(opts: {
  messages: ChatTurn[];
  mode: Mode;
  chatMode?: "ask" | "plan" | "build" | "debug" | "review" | "agent";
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
  signal?: AbortSignal;
}): Promise<{ text: string; tokens: number; aborted: boolean }> {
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
    let detail = `TYC AI is unavailable (${res.status}).`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) detail = body.error;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }

  const ctype = res.headers.get("content-type") ?? "";
  if (ctype.includes("application/json")) {
    const body = (await res.json()) as { text?: string; reasoning?: string; tokens?: number };
    if (body.reasoning) opts.onReasoning?.(body.reasoning);
    const text = body.text ?? "";
    if (text) opts.onDelta(text);
    return { text, tokens: body.tokens ?? Math.ceil(text.length / 4), aborted: false };
  }

  if (!res.body) throw new Error("Empty response from TYC AI.");

  opts.onStatus?.("Thinking");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let thinkBuf = "";
  let inThink = false;
  let aborted = false;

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
          if (json.type === "reasoning" && json.text) {
            opts.onReasoning?.(json.text);
            continue;
          }
          if (json.type === "content" && json.text) {
            pushContent(json.text);
            continue;
          }
          if (json.type === "error" && json.text) {
            throw new Error(json.text);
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

  return { text, tokens: Math.ceil((text.length + thinkBuf.length) / 4), aborted };
}

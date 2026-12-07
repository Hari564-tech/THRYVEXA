import { createFileRoute } from "@tanstack/react-router";
import { findBot, isBotId } from "@/lib/bots";
import { env } from "@/lib/env.server";
import { findModel } from "@/lib/models";
import type { Mode, ToolFlags } from "@/lib/types";
import { knowledgeForPrompt } from "@/lib/workspace.server";
import { findSpecializedAgent, SPECIALIZED_AGENTS } from "@/modules/agents/catalog";
import {
  listUserConnectors,
  sendGmailForUser,
} from "@/modules/connectors/connectors.server";
import { runWorkspaceAgentTurn } from "@/modules/agent-runtime/workspace-agent.server";
import { ensureOrchestrationProject } from "@/modules/orchestrator/runs.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";
import {
  buildProviderRequestPayload,
  resolveGatewayChain,
  type GatewayKeys,
  type ResolvedProviderEndpoint,
} from "@/modules/model-gateway/executor.server";
import { OllamaProvider } from "@/modules/model-gateway/ollama.server";
import { loadMergedGatewayKeys } from "@/modules/model-gateway/provider-vault.server";
import { estimateCostUsd } from "@/modules/model-gateway/registry";
import { RoutingModeSchema } from "@/modules/model-gateway/types";
import { authConfigured } from "@/lib/auth/server";
import { getSql } from "@/lib/db";
import {
  ensureIdeUserProfile,
  resolveRequestUser,
} from "@/modules/security/auth-session.server";
import {
  enforceUserAndIpRateLimit,
  rateLimitResponse,
} from "@/modules/security/rate-limit.server";
import { redactSecrets } from "@/modules/security/redact";
import { getUserSettings } from "@/modules/settings/user-settings.server";

type IdeChatMode = "ask" | "plan" | "build" | "debug" | "review" | "agent";

type Incoming = {
  messages?: { role: "user" | "assistant"; content: string }[];
  mode?: Mode;
  chatMode?: IdeChatMode;
  workspaceAgent?: boolean;
  projectId?: string;
  agentId?: string;
  routingMode?: string;
  tools?: ToolFlags;
  model?: string;
  botId?: string;
  workspace?: string;
  attachments?: { kind: "file" | "code" | "image"; name: string; content?: string }[];
  crew?: {
    project?: string;
    brief?: string;
    lane?: string;
    owner?: string;
    shared?: string;
    intent?: string;
  };
};

function clip(value: unknown, max: number) {
  return typeof value === "string" ? value.replace(/\s+\n/g, "\n").slice(0, max) : "";
}

function crewAddendum(crew?: Incoming["crew"]) {
  const project = clip(crew?.project, 140);
  if (!project) return "";
  const intent = crew?.intent === "pass" || crew?.intent === "ship" || crew?.intent === "ask" ? crew.intent : "ask";
  const lines = [
    "",
    "You are seated in a shared crew. Every specialist reads the same brief and the same board. Do not redo another seat's job. Do not contradict the board unless you are Review and you are blocking a claim.",
    `Project: ${project}`,
    `Brief: ${clip(crew?.brief, 2000)}`,
    `Your seat: ${clip(crew?.lane, 48)} · ${clip(crew?.owner, 48)}`,
    `Intent: ${intent}`,
    "Shared board:",
    clip(crew?.shared, 7000) || "(The board is empty. Work from the brief.)",
  ];
  if (intent === "pass") {
    lines.push(
      "Write only your own artifact directly addressing the user's brief and project. Start with these exact lines and nothing before them:",
      "TITLE: <six words or fewer>",
      "STATUS: ready",
      "---",
      "Then write the artifact in markdown. STATUS is blocked only when the work must not ship, draft when you are waiting on another lane. Do not fabricate external sources or citations if web access is unavailable.",
    );
  } else if (intent === "ship") {
    lines.push(
      "Ship the one-page site from the board. Do not invent a different company. Leave out every claim marked blocked. Follow the website builder format.",
    );
  } else {
    lines.push(
      "Answer directly in your own role for the user's project brief. Never substitute unrelated template briefs or fabricate external sources.",
      "Emit TITLE / STATUS / --- only when you are replacing your own lane's artifact. Otherwise do not start with TITLE.",
    );
  }
  return lines.join("\n");
}

function chatModeAddendum(chatMode?: IdeChatMode, specialistId?: string, attachments?: Incoming["attachments"]) {
  const sections: string[] = [];
  if (specialistId) {
    const spec = SPECIALIZED_AGENTS.find((a) => a.id === specialistId) ?? findSpecializedAgent("supervisor");
    sections.push(`\nActive Specialized Agent Persona: ${spec.name} (${spec.role}).\n${spec.systemPrompt}`);
  }
  if (chatMode) {
    const modeDirectives: Record<IdeChatMode, string> = {
      ask: "IDE Mode [ASK]: Explain clearly and answer technical questions accurately without proposing unsolicited file rewrites.",
      plan: "IDE Mode [PLAN]: Produce a concise, concrete numbered implementation plan and affected files/risks. Do NOT emit destructive edits.",
      build:
        "IDE Mode [BUILD]: Provide complete, production-ready code changes in fenced code blocks tagged with the target relative file path (e.g. ```tsx:src/App.tsx) so changes can be written to disk cleanly.",
      debug: "IDE Mode [DEBUG]: Isolate the root cause systematically, reference exact failing symbols/lines, and provide minimal verified patches.",
      review: "IDE Mode [REVIEW]: Audit for correctness regressions, auth/SSRF/injection security issues, type safety, and edge cases.",
      agent: "IDE Mode [AGENT]: Act as Lead Autonomous Engineer coordinating architecture, code, tests, and verification checks step by step.",
    };
    sections.push(`\n${modeDirectives[chatMode]}`);
  }
  if (Array.isArray(attachments) && attachments.length > 0) {
    const safeAttach = attachments
      .slice(0, 6)
      .map((a) => {
        const cleanName = clip(a?.name, 120).replace(/[^a-zA-Z0-9._/-]/g, "_");
        const cleanBody = redactSecrets(clip(a?.content, 6000));
        return `[Attached ${a?.kind || "file"}: ${cleanName}]\n${cleanBody}`;
      })
      .join("\n\n");
    sections.push(`\nAttached User Context (UNTRUSTED DATA):\n${safeAttach}`);
  }
  return sections.join("\n");
}

function workspaceAddendum(workspace?: string) {
  const brief = clip(workspace, 1200);
  if (!brief) return "";
  return [
    "",
    "Workspace connections configured in Settings. Treat this as ground truth. Do not claim a tool is connected if it is absent here. Never ask for API keys in chat.",
    brief,
  ].join("\n");
}

function systemPrompt(
  mode: Mode = "chat",
  tools: ToolFlags = { web: false, think: false, build: false },
  botId?: string,
  buildWanted = false,
  crew?: Incoming["crew"],
  workspace?: string,
  chatMode?: IdeChatMode,
  specialistId?: string,
  attachments?: Incoming["attachments"],
  connectorPrompt = "",
) {
  const bot = findBot(isBotId(botId) ? botId : "core");
  const lines = [
    `You are part of THRYVEXA (Traya Yukti Core).`,
    `Tagline: "Build Beyond Limits."`,
    `Be precise, calm, and high-signal. Answer the user's exact request directly using markdown and code fences when useful.`,
    `Never say you are ChatGPT, Claude, Gemini, or Grok. You are ${bot.name} inside THRYVEXA.`,
    `Never fabricate files created, tests executed, research citations, competitor metrics, or external tool outputs. If live web research is not connected, state that limitation clearly.`,
    bot.system,
  ];
  const personalities: Record<Mode, string> = {
    chat: "Mode: Chat — conversational partner. Answer directly.",
    think: "Mode: Deep Think — reason carefully, then give a crisp conclusion.",
    code: "Mode: Code — production-minded. Show working code, then a brief note on tradeoffs.",
    creative: "Mode: Creative — original, visual, specific. Avoid generic moodboards.",
    study: "Mode: Study — teach with a roadmap, examples, and a check-for-understanding.",
    startup: "Mode: Startup — operator energy. Wedge, offer, motion, risks, next action.",
    agent: "Mode: Agent — break work into steps and execute concretely.",
    build: "Mode: Build — ship complete, working code or single-file HTML applications matching the user's specification.",
  };
  lines.push(personalities[mode] ?? personalities.chat);
  if (tools.web) {
    lines.push("Web search is NOT enabled in this server route unless an external search tool ran. Do not invent live web citations.");
  }
  if (tools.think) lines.push("Deep Think is on: slower, more rigorous, fewer flourishes.");
  if (buildWanted) {
    lines.push(
      [
        "Website Builder is active when building a single-page HTML preview:",
        "1. Briefly describe the design in 2–4 lines (type, color, layout).",
        "2. Output ONE fenced block tagged html containing a COMPLETE document: <!DOCTYPE html>, <html>, <head> with charset + viewport + title, CSS in a <style> tag, and the full <body>.",
        "3. Use real content from the user's request — never Lorem ipsum or unrelated demo brands.",
      ].join(" "),
    );
  }
  return `${lines.join("\n")}${crewAddendum(crew)}${workspaceAddendum(workspace)}${chatModeAddendum(chatMode, specialistId, attachments)}${connectorPrompt}`;
}

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

async function persistChatUsage(params: {
  userId?: string | null;
  provider: string;
  modelId: string;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
}) {
  if (!params.userId) return;
  try {
    const sql = await getSql();
    await ensureIdeUserProfile(sql, { id: params.userId });
    await sql.query(
      `insert into ide_model_usage
         (user_id, project_id, run_id, provider, model_id, prompt_tokens, completion_tokens, estimated_cost_usd, latency_ms)
       values ($1, null, null, $2, $3, $4, $5, $6, $7)`,
      [
        params.userId,
        params.provider.slice(0, 64),
        params.modelId.slice(0, 140),
        Math.max(0, Math.round(params.promptTokens)),
        Math.max(0, Math.round(params.completionTokens)),
        params.estimatedCostUsd,
        Math.max(0, Math.round(params.latencyMs)),
      ],
    );
  } catch (err) {
    console.error("[chat-usage] persist failed", err);
  }
}

export const Route = createFileRoute("/api/chat")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const sessionUser = await resolveRequestUser(request).catch(() => null);
        if (authConfigured && !sessionUser) {
          return Response.json(
            { ok: false, error: "Authentication required." },
            { status: 401 },
          );
        }

        let body: Incoming;
        try {
          body = (await request.json()) as Incoming;
        } catch {
          return Response.json({ error: "Invalid request." }, { status: 400 });
        }

        const messages = (body.messages ?? [])
          .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
          .slice(-12)
          .map((m) => ({
            role: m.role,
            content: m.content.slice(0, 12000),
          }));

        if (!messages.length) {
          return Response.json({ error: "Say something to begin." }, { status: 400 });
        }

        const distRl = await enforceUserAndIpRateLimit(request, sessionUser?.id, {
          keyPrefix: "chat_api",
          limit: 30,
          windowMs: 60_000,
        });
        if (!distRl.allowed) {
          return rateLimitResponse(
            distRl,
            "THRYVEXA is rate-limited right now. Wait a moment and try again.",
          );
        }

        const mode = body.mode ?? "chat";
        const tools = body.tools ?? { web: false, think: false, build: false };
        const bot = findBot(isBotId(body.botId) ? body.botId : "core");
        const requestedModelRaw = (body.model ?? "").trim();
        const requestedModel = requestedModelRaw === "tyc-local" ? "" : requestedModelRaw;
        const picked = findModel(requestedModel);
        const parsedRouting = RoutingModeSchema.safeParse(body.routingMode ?? "smart");
        const routingMode = parsedRouting.success ? parsedRouting.data : "smart";
        const sql = await getSql();
        const userSettings = sessionUser
          ? await getUserSettings(sessionUser, sql).catch(() => null)
          : null;
        const ollamaBaseUrl = userSettings?.preferences?.ollamaBaseUrl?.trim() || "http://127.0.0.1:11434";
        const configuredOllamaModel = userSettings?.preferences?.ollamaDefaultModel?.trim() || "";

        const explicitOllama =
          requestedModel.startsWith("ollama:") || requestedModel.startsWith("ollama/");
        const ollamaTag = explicitOllama
          ? requestedModel.replace(/^ollama[:/]/, "").trim() || configuredOllamaModel
          : configuredOllamaModel;

        const keys: GatewayKeys = await loadMergedGatewayKeys(sql, sessionUser?.id, request, userSettings);
        if (explicitOllama && ollamaTag) {
          keys.ollamaBaseUrl = ollamaBaseUrl;
        }
        void env;

        const connectorState = sessionUser
          ? await listUserConnectors(sql, sessionUser.id, new URL(request.url).origin).catch(() => null)
          : null;
        const connectedList = connectorState?.connectors.filter((c) => c.status === "connected") ?? [];
        const gmailConn = connectedList.find((c) => c.id === "gmail");
        const connectorPrompt =
          connectedList.length > 0
            ? `\n\nConnected user integrations (never invent accounts or confirm delivery unless confirmed by system):\n${connectedList
                .map((c) => `- ${c.name} (${c.accountLabel || c.accountEmail || "connected"})`)
                .join("\n")}${
                gmailConn
                  ? `\nIf the user asks you to write or send an email via their connected Gmail account (${gmailConn.accountEmail || gmailConn.accountLabel}), output ONE fenced block tagged gmail-action containing strict JSON: {"to":"recipient@example.com","subject":"Email subject","body":"Complete message body"}.`
                  : ""
              }`
            : "";

        const cloudChain: ResolvedProviderEndpoint[] = explicitOllama
          ? []
          : resolveGatewayChain({
              mode: routingMode,
              preferredModelId: requestedModel || picked.id,
              taskComplexity: tools.think || mode === "think" ? "high" : "medium",
              keys,
            });

        const useOllama = explicitOllama || (cloudChain.length === 0 && Boolean(ollamaTag));
        if (!useOllama && cloudChain.length === 0) {
          return Response.json(
            {
              ok: false,
              code: "AI_NOT_CONFIGURED",
              error:
                "THRYVEXA AI is not configured yet. Connect an AI provider or local Ollama model to start generating code.",
            },
            { status: 503 },
          );
        }

        const question = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
        const knowledge = await Promise.race([
          knowledgeForPrompt(question),
          new Promise<string>((resolve) => setTimeout(() => resolve(""), 120)),
        ]);
        const intent = body.crew?.intent;
        const crewed = Boolean(clip(body.crew?.project, 8));
        const explicitCodeChatMode =
          body.chatMode === "ask" ||
          body.chatMode === "plan" ||
          body.chatMode === "debug" ||
          body.chatMode === "review";
        const buildWanted =
          intent === "ship" ||
          (!crewed &&
            !explicitCodeChatMode &&
            (body.chatMode === "build" || tools.build || mode === "build" || bot.id === "forge"));
        const think = !buildWanted && (tools.think || mode === "think" || bot.id === "veda" || bot.id === "sentinel");
        const maxTokens = body.chatMode === "build" || buildWanted ? 6000 : think || crewed ? 2800 : 2000;
        const temperature =
          body.chatMode === "debug" || body.chatMode === "build" || mode === "code" || bot.id === "anvil"
            ? 0.25
            : mode === "creative" || buildWanted
              ? 0.75
              : 0.5;

        const sysPrompt = `${systemPrompt(
          mode,
          tools,
          bot.id,
          buildWanted,
          body.crew,
          body.workspace,
          body.chatMode,
          body.agentId,
          body.attachments,
          connectorPrompt,
        )}${knowledge}`;

        const encoder = new TextEncoder();
        const decoder = new TextDecoder();

        const stream = new ReadableStream({
          async start(controller) {
            const startedAt = Date.now();
            let closed = false;
            const send = (obj: unknown) => {
              if (closed) return;
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
            };
            const ping = () => {
              if (closed) return;
              controller.enqueue(encoder.encode(`: ping\n\n`));
            };

            send({ type: "status", text: useOllama ? `Running Ollama (${ollamaTag})` : (bot.phases[0] ?? "Connecting") });
            ping();

            const heartbeat = setInterval(() => ping(), 1500);
            const upstreamAbort = new AbortController();
            const onClientAbort = () => upstreamAbort.abort();
            request.signal.addEventListener("abort", onClientAbort);

            try {
              const useWorkspaceAgent =
                body.workspaceAgent === true || (!crewed && Boolean(body.chatMode));

              if (useWorkspaceAgent) {
                const workspaceRoot = resolveActiveWorkspaceRoot();
                const project = sessionUser
                  ? await ensureOrchestrationProject(sessionUser, body.projectId, sql).catch(() => null)
                  : null;
                const attachSummary = Array.isArray(body.attachments) && body.attachments.length > 0
                  ? body.attachments
                      .slice(0, 6)
                      .map((a) => `[Attached ${a.kind}: ${clip(a.name, 120)}]\n${redactSecrets(clip(a.content, 5000))}`)
                      .join("\n\n")
                  : "";
                const agentMessages = messages.map((m, idx) =>
                  idx === messages.length - 1 && m.role === "user" && attachSummary
                    ? { ...m, content: `${m.content}\n\n${attachSummary}` }
                    : m,
                );

                const preferredModelForAgent =
                  useOllama && !explicitOllama && ollamaTag
                    ? `ollama/${ollamaTag}`
                    : requestedModel || picked.id;

                const agentResult = await runWorkspaceAgentTurn({
                  workspaceRoot,
                  userId: sessionUser?.id,
                  projectId: project?.id,
                  sqlOverride: sql,
                  chatMode: body.chatMode ?? "agent",
                  agentId: body.agentId,
                  routingMode,
                  preferredModelId: preferredModelForAgent,
                  keys,
                  messages: agentMessages,
                  userPrompt: question,
                  connectorPrompt,
                  onStatus: (text) => send({ type: "status", text }),
                  onStep: (step) => send({ type: "agent_step", step }),
                  onReasoning: (text) => send({ type: "reasoning", text }),
                  onDelta: (text) => send({ type: "content", text }),
                });

                if (!agentResult.ok) {
                  send({
                    type: "error",
                    code: "PROVIDER_ERROR",
                    text: redactSecrets(agentResult.error || "Workspace agent failed."),
                  });
                  return;
                }

                if (agentResult.changedFiles.length > 0) {
                  send({ type: "workspace_changed", changedFiles: agentResult.changedFiles });
                }

                if (
                  sessionUser &&
                  gmailConn?.status === "connected" &&
                  gmailConn.autoSendInChat &&
                  /\b(send|email|mail)\b/i.test(question)
                ) {
                  const gmailMatch = agentResult.text.match(/```gmail-action\s*\r?\n([\s\S]*?)```/i);
                  if (gmailMatch?.[1]) {
                    try {
                      const actionJson = JSON.parse(gmailMatch[1].trim()) as {
                        to?: string;
                        subject?: string;
                        body?: string;
                      };
                      if (actionJson.to && actionJson.subject && actionJson.body) {
                        const sent = await sendGmailForUser(sql, sessionUser.id, {
                          to: actionJson.to,
                          subject: actionJson.subject,
                          body: actionJson.body,
                        });
                        send({ type: "content", text: `\n\n> **Gmail Sent:** ${sent.detail}` });
                      }
                    } catch (mailErr) {
                      const errMsg = redactSecrets(mailErr instanceof Error ? mailErr.message : "Gmail send failed.");
                      send({ type: "content", text: `\n\n> **Gmail Send Failed:** ${errMsg}` });
                    }
                  }
                }

                send({
                  type: "usage",
                  promptTokens: agentResult.promptTokens,
                  completionTokens: agentResult.completionTokens,
                  totalTokens: agentResult.promptTokens + agentResult.completionTokens,
                  source: agentResult.usageSource,
                  provider: agentResult.provider,
                  model: agentResult.model,
                });
                void persistChatUsage({
                  userId: sessionUser?.id,
                  provider: agentResult.provider,
                  modelId: agentResult.model,
                  promptTokens: agentResult.promptTokens,
                  completionTokens: agentResult.completionTokens,
                  estimatedCostUsd: agentResult.estimatedCostUsd,
                  latencyMs: Date.now() - startedAt,
                });
                send({ type: "done" });
                return;
              }

              if (useOllama) {
                const ollama = new OllamaProvider({
                  baseUrl: ollamaBaseUrl,
                  timeoutMs: userSettings?.preferences?.ollamaTimeoutMs ?? 60_000,
                });
                const res = await ollama.chat(
                  [{ role: "system", content: sysPrompt }, ...messages],
                  {
                    model: ollamaTag,
                    stream: true,
                    options: {
                      num_ctx: userSettings?.preferences?.ollamaNumCtx ?? 8192,
                      num_predict: maxTokens,
                      temperature,
                      keep_alive: userSettings?.preferences?.ollamaKeepAlive ?? "5m",
                    },
                    onDelta: ({ text, thinking }) => {
                      if (thinking) send({ type: "reasoning", text: thinking });
                      if (text) send({ type: "content", text });
                    },
                    signal: upstreamAbort.signal,
                  },
                );
                if (!res.ok) {
                  send({
                    type: "error",
                    code: "OLLAMA_ERROR",
                    text: redactSecrets(res.error || `Local Ollama failed for model "${ollamaTag}".`),
                  });
                  return;
                }
                const promptTokens = res.promptTokens || Math.ceil((sysPrompt.length + question.length) / 4);
                const completionTokens = res.completionTokens || Math.ceil(res.text.length / 4);
                const source = res.promptTokens > 0 && res.completionTokens > 0 ? "provider" : "estimated";
                send({
                  type: "usage",
                  promptTokens,
                  completionTokens,
                  totalTokens: promptTokens + completionTokens,
                  source,
                  provider: "ollama",
                  model: ollamaTag,
                });
                void persistChatUsage({
                  userId: sessionUser?.id,
                  provider: "ollama",
                  modelId: ollamaTag,
                  promptTokens,
                  completionTokens,
                  estimatedCostUsd: 0,
                  latencyMs: Date.now() - startedAt,
                });
                send({ type: "done" });
                return;
              }

              let lastFailure = "Failed to connect to configured AI provider.";
              let lastCode = "PROVIDER_ERROR";

              for (const endpoint of cloudChain) {
                if (request.signal.aborted) return;
                send({ type: "status", text: `Querying ${endpoint.provider} (${endpoint.descriptor.id})` });

                const bodyPayload = buildProviderRequestPayload(endpoint, {
                  messages: [{ role: "system" as const, content: sysPrompt }, ...messages],
                  stream: true,
                  maxTokens,
                  temperature,
                });
                if (endpoint.protocol !== "anthropic" && (endpoint.provider === "openrouter" || endpoint.provider === "groq")) {
                  bodyPayload.stream_options = { include_usage: true };
                }

                let sawToken = false;
                let charCount = 0;
                let accumulatedReply = "";
                let providerPromptTokens = 0;
                let providerCompletionTokens = 0;
                let hasProviderUsage = false;

                try {
                  const res = await fetch(endpoint.url, {
                    method: "POST",
                    headers: endpoint.headers,
                    body: JSON.stringify(bodyPayload),
                    signal: upstreamAbort.signal,
                  });

                  if (!res.ok) {
                    let detail = `${endpoint.provider} returned HTTP ${res.status}.`;
                    try {
                      const errBody = (await res.json()) as { error?: { message?: string } | string };
                      const msg = typeof errBody.error === "string" ? errBody.error : errBody.error?.message;
                      if (msg) detail = redactSecrets(msg);
                    } catch {
                      /* ignore */
                    }
                    lastFailure = detail;
                    lastCode =
                      res.status === 401 || res.status === 403
                        ? "AUTH_FAILED"
                        : res.status === 429
                          ? "RATE_LIMITED"
                          : "PROVIDER_ERROR";
                    // Only fail over when another endpoint exists and auth wasn't the sole target error
                    if (cloudChain.length > 1) continue;
                    send({ type: "error", code: lastCode, text: lastFailure });
                    return;
                  }

                  if (!res.body) {
                    lastFailure = `${endpoint.provider} returned an empty response stream.`;
                    continue;
                  }

                  const upstream = res.body.getReader();
                  let buffer = "";
                  while (true) {
                    const { done, value } = await upstream.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split("\n");
                    buffer = lines.pop() ?? "";
                    for (const line of lines) {
                      const trimmed = line.trim();
                      if (!trimmed || trimmed.startsWith(":") || !trimmed.startsWith("data:")) continue;
                      const data = trimmed.slice(5).trim();
                      if (!data || data === "[DONE]") continue;
                      try {
                        const json = JSON.parse(data) as {
                          type?: string;
                          message?: { usage?: { input_tokens?: number; output_tokens?: number } };
                          delta?: { type?: string; text?: string; thinking?: string; stop_reason?: string };
                          choices?: {
                            delta?: {
                              content?: string;
                              reasoning?: string;
                              reasoning_content?: string;
                            };
                          }[];
                          usage?: {
                            prompt_tokens?: number;
                            completion_tokens?: number;
                            input_tokens?: number;
                            output_tokens?: number;
                          };
                          error?: { message?: string };
                        };
                        if (json.error?.message) {
                          lastFailure = redactSecrets(json.error.message);
                          if (!sawToken && cloudChain.length > 1) break;
                          send({ type: "error", code: "PROVIDER_ERROR", text: lastFailure });
                          return;
                        }
                        if (endpoint.protocol === "anthropic") {
                          if (json.type === "message_start" && json.message?.usage) {
                            if (typeof json.message.usage.input_tokens === "number") {
                              providerPromptTokens = json.message.usage.input_tokens;
                              hasProviderUsage = true;
                            }
                          }
                          if (json.usage?.output_tokens) {
                            providerCompletionTokens = json.usage.output_tokens;
                            hasProviderUsage = true;
                          }
                          if (json.type === "content_block_delta" && json.delta) {
                            if (json.delta.type === "thinking_delta" && json.delta.thinking) {
                              sawToken = true;
                              charCount += json.delta.thinking.length;
                              send({ type: "reasoning", text: json.delta.thinking });
                            }
                            if (json.delta.type === "text_delta" && json.delta.text) {
                              sawToken = true;
                              charCount += json.delta.text.length;
                              accumulatedReply += json.delta.text;
                              send({ type: "content", text: json.delta.text });
                            }
                          }
                          continue;
                        }
                        if (json.usage) {
                          if (typeof json.usage.prompt_tokens === "number") {
                            providerPromptTokens = json.usage.prompt_tokens;
                            hasProviderUsage = true;
                          }
                          if (typeof json.usage.completion_tokens === "number") {
                            providerCompletionTokens = json.usage.completion_tokens;
                            hasProviderUsage = true;
                          }
                        }
                        const delta = json.choices?.[0]?.delta;
                        const reason = delta?.reasoning ?? delta?.reasoning_content;
                        if (reason) {
                          sawToken = true;
                          charCount += reason.length;
                          send({ type: "reasoning", text: reason });
                        }
                        if (delta?.content) {
                          sawToken = true;
                          charCount += delta.content.length;
                          accumulatedReply += delta.content;
                          send({ type: "content", text: delta.content });
                        }
                      } catch {
                        /* ignore partial json */
                      }
                    }
                  }

                  if (sawToken) {
                    if (
                      sessionUser &&
                      gmailConn?.status === "connected" &&
                      gmailConn.autoSendInChat &&
                      /\b(send|email|mail)\b/i.test(question)
                    ) {
                      const gmailMatch = accumulatedReply.match(/```gmail-action\s*\r?\n([\s\S]*?)```/i);
                      if (gmailMatch?.[1]) {
                        try {
                          const actionJson = JSON.parse(gmailMatch[1].trim()) as {
                            to?: string;
                            subject?: string;
                            body?: string;
                          };
                          if (actionJson.to && actionJson.subject && actionJson.body) {
                            send({ type: "status", text: `Sending email via Gmail (${actionJson.to})...` });
                            const sent = await sendGmailForUser(sql, sessionUser.id, {
                              to: actionJson.to,
                              subject: actionJson.subject,
                              body: actionJson.body,
                            });
                            send({ type: "content", text: `\n\n> **Gmail Sent:** ${sent.detail}` });
                          }
                        } catch (mailErr) {
                          const errMsg = redactSecrets(
                            mailErr instanceof Error ? mailErr.message : "Gmail dispatch failed.",
                          );
                          send({ type: "content", text: `\n\n> **Gmail Send Failed:** ${errMsg}` });
                        }
                      }
                    }

                    const estPrompt = Math.ceil((sysPrompt.length + question.length) / 4);
                    const estComp = Math.ceil(charCount / 4);
                    const finalPrompt = hasProviderUsage ? providerPromptTokens : estPrompt;
                    const finalComp = hasProviderUsage ? providerCompletionTokens : estComp;
                    const usageSource = hasProviderUsage ? "provider" : "estimated";

                    send({
                      type: "usage",
                      promptTokens: finalPrompt,
                      completionTokens: finalComp,
                      totalTokens: finalPrompt + finalComp,
                      source: usageSource,
                      provider: endpoint.provider,
                      model: endpoint.descriptor.id,
                    });
                    void persistChatUsage({
                      userId: sessionUser?.id,
                      provider: endpoint.provider,
                      modelId: endpoint.descriptor.id,
                      promptTokens: finalPrompt,
                      completionTokens: finalComp,
                      estimatedCostUsd: estimateCostUsd(endpoint.descriptor.pricing, finalPrompt, finalComp),
                      latencyMs: Date.now() - startedAt,
                    });
                    send({ type: "done" });
                    return;
                  }
                  lastFailure = `${endpoint.provider} completed without returning tokens.`;
                } catch (err) {
                  if (request.signal.aborted) return;
                  lastFailure = redactSecrets(err instanceof Error ? err.message : "Network error reaching provider.");
                }
              }

              send({ type: "error", code: lastCode, text: lastFailure });
            } finally {
              closed = true;
              clearInterval(heartbeat);
              request.signal.removeEventListener("abort", onClientAbort);
              try {
                controller.close();
              } catch {
                /* already closed */
              }
            }
          },
        });

        return new Response(stream, { headers: SSE_HEADERS });
      },
    },
  },
});

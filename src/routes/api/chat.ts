import { createFileRoute } from "@tanstack/react-router";
import { authConfigured } from "@/lib/auth/server";
import { getSql } from "@/lib/db";
import { env } from "@/lib/env.server";
import { findModel } from "@/lib/models";
import type { Mode, ToolFlags } from "@/lib/types";
import { runWorkspaceAgentTurn } from "@/modules/agent-runtime/workspace-agent.server";
import {
  findSpecializedAgent,
  legacyBotToAgent,
  SPECIALIZED_AGENTS,
} from "@/modules/agents/catalog";
import {
  getCustomAgentForUser,
  type CustomAgentRecord,
} from "@/modules/agents/custom-agents.server";
import {
  listUserConnectors,
  sendGmailForUser,
} from "@/modules/connectors/connectors.server";
import { loadMergedGatewayKeys } from "@/modules/model-gateway/provider-vault.server";
import { DEFAULT_MODEL_CATALOG, estimateCostUsd } from "@/modules/model-gateway/registry";
import {
  resolveExecutionModel,
  resolveGatewayChain,
  streamGatewayCompletion,
  type GatewayKeys,
} from "@/modules/model-gateway/stream.server";
import {
  FallbackPolicySchema,
  RoutingModeSchema,
} from "@/modules/model-gateway/types";
import { ensureOrchestrationProject } from "@/modules/orchestrator/runs.server";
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
import { loadWorkspaceAgentsInstructions } from "@/modules/skills/agents-md.server";
import { getSkillRegistry } from "@/modules/skills/registry.server";
import { resolveActiveWorkspaceRoot } from "@/modules/workspace/workspace-root.server";

type IdeChatMode = "ask" | "plan" | "build" | "debug" | "review" | "agent";

type Incoming = {
  messages?: { role: "user" | "assistant"; content: string }[];
  mode?: Mode;
  chatMode?: IdeChatMode;
  workspaceAgent?: boolean;
  projectId?: string;
  agentId?: string;
  customAgentId?: string;
  approvalId?: string;
  routingMode?: string;
  fallbackPolicy?: string;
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

function resolvePersonaAgent(agentId?: string, botId?: string) {
  if (agentId?.trim()) {
    const exact = SPECIALIZED_AGENTS.find((a) => a.id === agentId.trim());
    if (exact) return exact;
  }
  if (botId?.trim()) {
    return legacyBotToAgent(botId.trim());
  }
  return findSpecializedAgent("supervisor");
}

function crewAddendum(crew?: Incoming["crew"]) {
  const project = clip(crew?.project, 140);
  if (!project) return "";
  const intent = crew?.intent === "pass" || crew?.intent === "ship" || crew?.intent === "ask" ? crew.intent : "ask";
  const lines = [
    "",
    "You are seated in a shared team session. Do not redo another seat's job or contradict verified workspace state.",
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
      "Then write the artifact in markdown. Do not fabricate external sources or citations if web access is unavailable.",
    );
  } else if (intent === "ship") {
    lines.push(
      "Ship the one-page site from the board. Do not invent a different company. Leave out every claim marked blocked. Follow the website builder format.",
    );
  } else {
    lines.push(
      "Answer directly in your own role for the user's project brief. Never substitute unrelated template briefs or fabricate external sources.",
    );
  }
  return lines.join("\n");
}

function chatModeAddendum(
  chatMode?: IdeChatMode,
  agentPersona?: { name: string; role: string; systemPrompt: string },
  attachments?: Incoming["attachments"],
) {
  const sections: string[] = [];
  if (agentPersona) {
    sections.push(`\nActive Agent Persona: ${agentPersona.name} (${agentPersona.role}).\n${agentPersona.systemPrompt}`);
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

function buildChatSystemPrompt(options: {
  mode: Mode;
  tools: ToolFlags;
  persona: { name: string; role: string; systemPrompt: string };
  buildWanted: boolean;
  crew?: Incoming["crew"];
  workspace?: string;
  chatMode?: IdeChatMode;
  attachments?: Incoming["attachments"];
  connectorPrompt: string;
  agentsMdBlock: string;
  skillsBlock: string;
}) {
  const lines = [
    `You are part of THRYVEXA (Traya Yukti Core · "Build Beyond Limits").`,
    `Be precise, calm, and high-signal. Answer the user's exact request directly using markdown and code fences when useful.`,
    `Never say you are ChatGPT, Claude, Gemini, or Grok. You are ${options.persona.name} inside THRYVEXA.`,
    `Never fabricate files created, tests executed, research citations, competitor metrics, or external tool outputs. If live web research is not connected, state that limitation clearly.`,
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
  lines.push(personalities[options.mode] ?? personalities.chat);
  if (options.tools.web) {
    lines.push("Web search is NOT enabled in this server route unless an external search tool ran. Do not invent live web citations.");
  }
  if (options.tools.think) lines.push("Deep Think is on: slower, more rigorous, fewer flourishes.");
  if (options.buildWanted) {
    lines.push(
      [
        "Website Builder is active when building a single-page HTML preview:",
        "1. Briefly describe the design in 2–4 lines (type, color, layout).",
        "2. Output ONE fenced block tagged html containing a COMPLETE document: <!DOCTYPE html>, <html>, <head> with charset + viewport + title, CSS in a <style> tag, and the full <body>.",
        "3. Use real content from the user's request — never Lorem ipsum or unrelated demo brands.",
      ].join(" "),
    );
  }
  return [
    lines.join("\n"),
    options.agentsMdBlock,
    options.skillsBlock,
    crewAddendum(options.crew),
    workspaceAddendum(options.workspace),
    chatModeAddendum(options.chatMode, options.persona, options.attachments),
    options.connectorPrompt,
  ]
    .filter(Boolean)
    .join("\n");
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
        const sql = await getSql();

        let customAgent: CustomAgentRecord | null = null;
        if (sessionUser && body.customAgentId?.trim()) {
          customAgent = await getCustomAgentForUser(sessionUser.id, body.customAgentId.trim(), sql).catch(
            () => null,
          );
        }

        const specialist = resolvePersonaAgent(body.agentId, body.botId);
        const persona = customAgent
          ? { name: customAgent.name, role: customAgent.role, systemPrompt: customAgent.systemPrompt }
          : { name: specialist.name, role: specialist.role, systemPrompt: specialist.systemPrompt };

        const requestedModelRaw = (body.model ?? "").trim();
        const requestedModel = requestedModelRaw === "tyc-local" ? "" : requestedModelRaw;
        const picked = findModel(requestedModel);
        const parsedRouting = RoutingModeSchema.safeParse(
          body.routingMode ?? customAgent?.routingMode ?? "smart",
        );
        const routingMode = parsedRouting.success ? parsedRouting.data : "smart";
        const parsedFallback = body.fallbackPolicy
          ? FallbackPolicySchema.safeParse(body.fallbackPolicy)
          : null;
        const fallbackPolicy = parsedFallback?.success ? parsedFallback.data : undefined;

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
        if ((explicitOllama || ollamaTag) && !keys.ollamaBaseUrl) {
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

        const resolvedExec = resolveExecutionModel({
          customAgentModelId: customAgent?.modelId,
          preferredModelId: requestedModel || picked.id,
          roleId: customAgent ? undefined : specialist.id,
          mode: routingMode,
          fallbackPolicy,
          userSettings,
        });

        const cloudChain = explicitOllama
          ? []
          : resolveGatewayChain({
              mode: resolvedExec.routingMode,
              preferredModelId: resolvedExec.modelId,
              taskComplexity: tools.think || mode === "think" ? "high" : "medium",
              keys,
            });

        const useOllama =
          resolvedExec.allowOllama &&
          (explicitOllama || Boolean(ollamaTag) || (cloudChain.length === 0 && Boolean(keys.ollamaDefaultModel)));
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

        const workspaceRoot = resolveActiveWorkspaceRoot();
        const question = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
        const agentsInstructions = loadWorkspaceAgentsInstructions(workspaceRoot);
        const skillRegistry = getSkillRegistry({ workspaceRoot });
        const skillsBlock = customAgent?.skillSlugs?.length
          ? await skillRegistry
              .resolveSkillsPromptBlock(customAgent.skillSlugs, {
                userId: sessionUser?.id ?? null,
                sqlOverride: sql,
              })
              .catch(() => "")
          : "";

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
            (body.chatMode === "build" || tools.build || mode === "build" || specialist.id === "frontend"));
        const think =
          !buildWanted &&
          (tools.think || mode === "think" || specialist.id === "researcher" || specialist.id === "security");
        const maxTokens =
          customAgent?.maxTokens ??
          (body.chatMode === "build" || buildWanted ? 6000 : think || crewed ? 2800 : 2000);
        const temperature =
          customAgent?.temperature ??
          (body.chatMode === "debug" || body.chatMode === "build" || mode === "code" || specialist.id === "backend"
            ? 0.25
            : mode === "creative" || buildWanted
              ? 0.75
              : 0.5);

        const sysPrompt = buildChatSystemPrompt({
          mode,
          tools,
          persona,
          buildWanted,
          crew: body.crew,
          workspace: body.workspace,
          chatMode: body.chatMode,
          attachments: body.attachments,
          connectorPrompt,
          agentsMdBlock: agentsInstructions.wrappedPromptBlock,
          skillsBlock,
        });

        const encoder = new TextEncoder();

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

            send({
              type: "status",
              text: useOllama && !cloudChain.length
                ? `Running Ollama (${ollamaTag || "local"})`
                : `Connecting ${persona.name}`,
            });
            ping();

            const heartbeat = setInterval(() => ping(), 1500);
            const upstreamAbort = new AbortController();
            const onClientAbort = () => upstreamAbort.abort();
            request.signal.addEventListener("abort", onClientAbort);

            try {
              const useWorkspaceAgent =
                body.workspaceAgent === true ||
                Boolean(customAgent) ||
                (!crewed && Boolean(body.chatMode));

              if (useWorkspaceAgent) {
                const project = sessionUser
                  ? await ensureOrchestrationProject(sessionUser, body.projectId, sql).catch(() => null)
                  : null;
                const attachSummary =
                  Array.isArray(body.attachments) && body.attachments.length > 0
                    ? body.attachments
                        .slice(0, 6)
                        .map(
                          (a) =>
                            `[Attached ${a.kind}: ${clip(a.name, 120)}]\n${redactSecrets(clip(a.content, 5000))}`,
                        )
                        .join("\n\n")
                    : "";
                const agentMessages = messages.map((m, idx) =>
                  idx === messages.length - 1 && m.role === "user" && attachSummary
                    ? { ...m, content: `${m.content}\n\n${attachSummary}` }
                    : m,
                );

                const preferredModelForAgent =
                  useOllama && !explicitOllama && cloudChain.length === 0 && ollamaTag
                    ? `ollama/${ollamaTag}`
                    : requestedModel || picked.id;

                const agentResult = await runWorkspaceAgentTurn({
                  workspaceRoot,
                  userId: sessionUser?.id,
                  projectId: project?.id,
                  sqlOverride: sql,
                  chatMode: body.chatMode ?? "agent",
                  agentId: specialist.id,
                  customAgent,
                  routingMode,
                  preferredModelId: preferredModelForAgent,
                  fallbackPolicy,
                  userSettings,
                  temperature,
                  maxTokens,
                  approvalId: body.approvalId ?? null,
                  keys,
                  messages: agentMessages,
                  userPrompt: question,
                  connectorPrompt,
                  signal: upstreamAbort.signal,
                  onStatus: (text) => send({ type: "status", text }),
                  onStep: (step) => send({ type: "agent_step", step }),
                  onReasoning: (text) => send({ type: "reasoning", text }),
                  onDelta: (text) => send({ type: "content", text }),
                  onApprovalRequired: (approval) => send({ type: "approval_required", approval }),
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
                  ...(agentResult.fallbackFrom ? { fallbackFrom: agentResult.fallbackFrom } : {}),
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

              // Unified streaming gateway path (OpenAI-compat, Anthropic, Gemini, Ollama + hybrid fallback)
              let activeProvider = "none";
              let activeModel = resolvedExec.modelId || picked.id;
              let fallbackFrom: string | undefined;
              let promptTokens = 0;
              let completionTokens = 0;
              let usageSource: "provider" | "estimated" = "estimated";
              let accumulatedReply = "";

              for await (const chunk of streamGatewayCompletion(
                {
                  messages: [{ role: "system" as const, content: sysPrompt }, ...messages],
                  mode: routingMode,
                  preferredModelId: requestedModel || picked.id,
                  customAgentModelId: customAgent?.modelId,
                  roleId: customAgent ? undefined : specialist.id,
                  fallbackPolicy,
                  userSettings,
                  userId: sessionUser?.id,
                  taskComplexity: tools.think || mode === "think" ? "high" : "medium",
                  keys,
                  maxTokens,
                  temperature,
                  signal: upstreamAbort.signal,
                },
                { signal: upstreamAbort.signal, sql },
              )) {
                if (chunk.type === "meta") {
                  activeProvider = chunk.provider;
                  activeModel = chunk.model;
                  fallbackFrom = chunk.fallbackFrom;
                  send({
                    type: "status",
                    text: chunk.fallbackFrom
                      ? `Fallback from ${chunk.fallbackFrom} -> ${chunk.provider} (${chunk.model})`
                      : `Streaming via ${chunk.provider} (${chunk.model})`,
                  });
                } else if (chunk.type === "reasoning") {
                  send({ type: "reasoning", text: chunk.text });
                } else if (chunk.type === "delta") {
                  accumulatedReply += chunk.text;
                  send({ type: "content", text: chunk.text });
                } else if (chunk.type === "usage") {
                  promptTokens = chunk.promptTokens;
                  completionTokens = chunk.completionTokens;
                  usageSource = chunk.source;
                }
              }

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

              const desc = DEFAULT_MODEL_CATALOG.find((d) => d.id === activeModel);
              const costUsd =
                activeProvider === "ollama" || !desc
                  ? 0
                  : estimateCostUsd(desc.pricing, promptTokens, completionTokens);

              send({
                type: "usage",
                promptTokens,
                completionTokens,
                totalTokens: promptTokens + completionTokens,
                source: usageSource,
                provider: activeProvider,
                model: activeModel,
                ...(fallbackFrom ? { fallbackFrom } : {}),
              });
              void persistChatUsage({
                userId: sessionUser?.id,
                provider: activeProvider,
                modelId: activeModel,
                promptTokens,
                completionTokens,
                estimatedCostUsd: costUsd,
                latencyMs: Date.now() - startedAt,
              });
              send({ type: "done" });
            } catch (err) {
              if (request.signal.aborted) return;
              const msg = redactSecrets(err instanceof Error ? err.message : "Chat stream failed.");
              send({ type: "error", code: "PROVIDER_ERROR", text: msg });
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

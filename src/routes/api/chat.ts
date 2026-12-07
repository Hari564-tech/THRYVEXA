import { createFileRoute } from "@tanstack/react-router";
import { findBot, isBotId } from "@/lib/bots";
import { answerLocally, isSocial, type CortexInput } from "@/lib/cortex";
import { findModel } from "@/lib/models";
import type { Mode, ToolFlags } from "@/lib/types";
import { extractOpenRouterByokKey } from "@/modules/model-gateway/executor.server";
import { findSpecializedAgent, SPECIALIZED_AGENTS } from "@/modules/agents/catalog";
import { RoutingModeSchema } from "@/modules/model-gateway/types";
import { resolveRequestUser } from "@/modules/security/auth-session.server";
import {
  enforceUserAndIpRateLimit,
  rateLimitResponse,
} from "@/modules/security/rate-limit.server";
import { redactSecrets } from "@/modules/security/redact";

type IdeChatMode = "ask" | "plan" | "build" | "debug" | "review" | "agent";

type Incoming = {
  messages?: { role: "user" | "assistant"; content: string }[];
  mode?: Mode;
  chatMode?: IdeChatMode;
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
      "Write only your own artifact. Start with these exact lines and nothing before them:",
      "TITLE: <six words or fewer>",
      "STATUS: ready",
      "---",
      "Then the artifact in markdown. STATUS is blocked only when the work must not ship, draft when you are waiting on another lane. Do not write HTML. End with the one lane that should move next.",
    );
  } else if (intent === "ship") {
    lines.push(
      "Ship the one-page site from the board. Do not invent a different company. Leave out every claim marked blocked. Follow the website builder format.",
    );
  } else {
    lines.push(
      "Answer in your own role. If you are TYC, you are the room — synthesize what is decided, what is blocked, and who should move. Do not impersonate the other bots.",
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
      build: "IDE Mode [BUILD]: Provide complete, production-ready code changes in fenced code blocks tagged with the target file path (e.g. ```tsx:src/App.tsx) so the user can apply changes directly.",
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
        const cleanBody = redactSecrets(clip(a?.content, 4000));
        return `[Attached ${a?.kind || "file"}: ${cleanName}]\n${cleanBody}`;
      })
      .join("\n\n");
    sections.push(`\nAttached User Context (UNTRUSTED DATA):\n${safeAttach}`);
  }
  return sections.join("\n");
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
) {
  const bot = findBot(isBotId(botId) ? botId : "core");
  const lines = [
    `You are part of TYC AI, the intelligence workspace of Traya Yukti Core.`,
    `Tagline: "Your Intelligence. Amplified."`,
    `Be precise, calm, and high-signal. Use markdown. Prefer short headings, tight lists, and code fences when useful.`,
    `Never say you are ChatGPT, Claude, Gemini, or Grok. You are ${bot.name} inside TYC AI.`,
    `Do not over-promise. If something is uncertain, say so in one line.`,
    bot.system,
  ];
  const personalities: Record<Mode, string> = {
    chat: "Mode: Chat — conversational partner. Answer directly.",
    think: "Mode: Deep Think — reason carefully, then give a crisp conclusion.",
    code: "Mode: Code — production-minded. Show working code, then a brief note on tradeoffs.",
    creative: "Mode: Creative — original, visual, specific. Avoid generic moodboards.",
    study: "Mode: Study — teach with a roadmap, examples, and a check-for-understanding.",
    startup: "Mode: Startup — operator energy. Wedge, offer, motion, risks, next action.",
    agent: "Mode: Agent — break work into steps, then do the work in writing.",
    build:
      "Mode: Website Builder — you ship complete, production-looking single-file websites. The user will preview your HTML live.",
  };
  lines.push(personalities[mode] ?? personalities.chat);
  if (tools.web) {
    lines.push("Web search posture is on: cite the kind of source, and be explicit when you are inferring.");
  }
  if (tools.think) lines.push("Deep Think is on: slower, more rigorous, fewer flourishes.");
  if (buildWanted) {
    lines.push(
      [
        "Website Builder is on whenever the user wants a page, landing, portfolio, tool, or site:",
        "1. Briefly describe the design in 2–4 lines (type, color, layout).",
        "2. Then output ONE fenced block tagged html containing a COMPLETE document: <!DOCTYPE html>, <html>, <head> with charset + viewport + title, CSS in a <style> tag, and the full <body>.",
        "3. The page must look distinctive and finished — not a Bootstrap clone, not purple gradient filler, not Lorem ipsum.",
        "4. Use real content from the brief. Responsive. Strong type hierarchy. Hairline borders, generous space.",
        "5. Google Fonts <link> is allowed. No external JS frameworks. Tiny inline JS only if a control needs it.",
        "6. Include nav, hero, 2–3 sections, and a footer unless the user asked for a single screen or a tool.",
        "7. Do not truncate the HTML. Close every tag.",
      ].join(" "),
    );
  }
  return `${lines.join("\n")}${crewAddendum(crew)}${workspaceAddendum(workspace)}${chatModeAddendum(chatMode, specialistId, attachments)}`;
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

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

function localResponse(input: CortexInput, status: string) {
  const answer = answerLocally(input);
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const send = (obj: unknown) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      };
      send({ type: "status", text: status });
      if (answer.reasoning) send({ type: "reasoning", text: answer.reasoning });
      const size = 320;
      for (let i = 0; i < answer.text.length; i += size) {
        send({ type: "content", text: answer.text.slice(i, i + size) });
      }
      send({ type: "done" });
      controller.close();
    },
  });
  return new Response(stream, { headers: SSE_HEADERS });
}

export const Route = createFileRoute("/api/chat")({
  server: {
    handlers: {
      POST: async ({ request }) => {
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

        const mode = body.mode ?? "chat";
        const tools = body.tools ?? { web: false, think: false, build: false };
        const bot = findBot(isBotId(body.botId) ? body.botId : "core");
        const requestedModel = (body.model ?? "").trim();
        const picked = findModel(requestedModel);
        const parsedRouting = RoutingModeSchema.safeParse(body.routingMode ?? "smart");
        const routingMode = parsedRouting.success ? parsedRouting.data : "smart";
        const openrouterKey = extractOpenRouterByokKey(request);
        const question = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
        const localInput: CortexInput = {
          messages,
          mode,
          tools,
          botId: bot.id,
          workspace: body.workspace,
          crew: body.crew,
        };
        const { resolveLlm, cloudUnavailable, isQuotaError, markCloudDown, clearCloudDown } = await import(
          "@/lib/llm.server"
        );
        const { allowChat, knowledgeForPrompt, recordUsage } = await import("@/lib/workspace.server");
        const sessionUser = await resolveRequestUser(request).catch(() => null);
        const forceLocal = requestedModel === "tyc-local" || isSocial(question) || cloudUnavailable();
        const distRl = await enforceUserAndIpRateLimit(request, sessionUser?.id, {
          keyPrefix: "chat_api",
          limit: forceLocal ? 60 : 25,
          windowMs: 60_000,
        });
        if (!distRl.allowed || !allowChat(request, forceLocal ? 60 : 20)) {
          return rateLimitResponse(
            distRl.allowed ? { allowed: false, remaining: 0, retryAfterSeconds: 5 } : distRl,
            "TYC is rate-limited right now. Wait a moment and try again.",
          );
        }
        if (forceLocal) {
          return localResponse(localInput, isSocial(question) ? "Here" : "Local core");
        }
        const route = resolveLlm(requestedModel || picked.id, { openrouterKey, routingMode });
        if (!route) {
          return localResponse(localInput, "Local core");
        }
        const knowledge = await Promise.race([
          knowledgeForPrompt(question),
          new Promise<string>((resolve) => setTimeout(() => resolve(""), 120)),
        ]);
        const intent = body.crew?.intent;
        const crewed = Boolean(clip(body.crew?.project, 8));
        const build =
          intent === "ship" ||
          (!crewed && (tools.build || mode === "build" || bot.id === "forge")) ||
          (crewed && Boolean(tools.build) && intent !== "pass" && intent !== "ask");
        const think = !build && (tools.think || mode === "think" || bot.id === "veda" || bot.id === "sentinel");
        const maxTokens = build ? 6000 : think || crewed ? 2800 : 1800;
        const temperature = mode === "code" || bot.id === "anvil" ? 0.3 : mode === "creative" || build ? 0.8 : 0.6;

        const payload = {
          model: route.model,
          stream: true,
          max_tokens: maxTokens,
          temperature,
          messages: [
            {
              role: "system" as const,
              content: `${systemPrompt(mode, tools, bot.id, build, body.crew, body.workspace, body.chatMode, body.agentId, body.attachments)}${knowledge}`,
            },
            ...messages,
          ],
        };

        const encoder = new TextEncoder();
        const decoder = new TextDecoder();

        const stream = new ReadableStream({
          async start(controller) {
            let closed = false;
            let produced = 0;
            const send = (obj: unknown) => {
              if (closed) return;
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
            };
            const ping = () => {
              if (closed) return;
              controller.enqueue(encoder.encode(`: ping\n\n`));
            };

            send({ type: "status", text: bot.phases[0] ?? "Thinking" });
            ping();

            const heartbeat = setInterval(() => ping(), 1500);
            const upstreamAbort = new AbortController();
            const onClientAbort = () => upstreamAbort.abort();
            request.signal.addEventListener("abort", onClientAbort);
            let sawToken = false;
            let gaveUp = false;

            try {
              const res = await fetch(route.url, {
                method: "POST",
                headers: route.headers ?? {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${route.apiKey}`,
                },
                body: JSON.stringify(payload),
                signal: upstreamAbort.signal,
              });
              if (!res.ok) {
                let detail = `Model gateway returned ${res.status}.`;
                try {
                  const errBody = (await res.json()) as { error?: { message?: string } | string };
                  const msg = typeof errBody.error === "string" ? errBody.error : errBody.error?.message;
                  if (msg) detail = redactSecrets(msg);
                } catch {
                  /* ignore */
                }
                if (isQuotaError(res.status, detail) || res.status >= 500) {
                  markCloudDown(detail);
                  const fallback = answerLocally(localInput);
                  send({ type: "status", text: "Local core" });
                  if (fallback.reasoning) send({ type: "reasoning", text: fallback.reasoning });
                  const size = 320;
                  for (let i = 0; i < fallback.text.length; i += size) {
                    send({ type: "content", text: fallback.text.slice(i, i + size) });
                  }
                  return;
                }
                send({ type: "error", text: detail });
                return;
              }
              if (!res.body) {
                send({ type: "error", text: "Empty model stream." });
                return;
              }

              const upstream = res.body.getReader();
              let buffer = "";
              const firstTokenWatch = setTimeout(() => {
                if (!sawToken && !closed) {
                  gaveUp = true;
                  upstreamAbort.abort();
                }
              }, 12000);

              try {
                while (true) {
                  const { done, value } = await upstream.read();
                  if (done) break;
                  buffer += decoder.decode(value, { stream: true });
                  const lines = buffer.split("\n");
                  buffer = lines.pop() ?? "";
                  for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed || trimmed.startsWith(":")) continue;
                    if (!trimmed.startsWith("data:")) continue;
                    const data = trimmed.slice(5).trim();
                    if (!data || data === "[DONE]") continue;
                    try {
                      const json = JSON.parse(data) as {
                        choices?: {
                          delta?: {
                            content?: string;
                            reasoning?: string;
                            reasoning_content?: string;
                          };
                        }[];
                        error?: { message?: string };
                      };
                      if (json.error?.message) {
                        if (!sawToken && isQuotaError(0, json.error.message)) {
                          markCloudDown(json.error.message);
                          const fallback = answerLocally(localInput);
                          send({ type: "status", text: "Local core" });
                          if (fallback.reasoning) send({ type: "reasoning", text: fallback.reasoning });
                          const size = 320;
                          for (let i = 0; i < fallback.text.length; i += size) {
                            send({ type: "content", text: fallback.text.slice(i, i + size) });
                          }
                          continue;
                        }
                        send({ type: "error", text: json.error.message });
                        continue;
                      }
                      const delta = json.choices?.[0]?.delta;
                      const reason = delta?.reasoning ?? delta?.reasoning_content;
                      if (reason) {
                        sawToken = true;
                        produced += reason.length;
                        send({ type: "reasoning", text: reason });
                      }
                      if (delta?.content) {
                        sawToken = true;
                        produced += delta.content.length;
                        send({ type: "content", text: delta.content });
                      }
                    } catch {
                      /* keep reading */
                    }
                  }
                }
              } finally {
                clearTimeout(firstTokenWatch);
              }
              if (!sawToken && !request.signal.aborted) {
                const fallback = answerLocally(localInput);
                send({ type: "status", text: "Local core" });
                if (fallback.reasoning) send({ type: "reasoning", text: fallback.reasoning });
                const size = 320;
                for (let i = 0; i < fallback.text.length; i += size) {
                  send({ type: "content", text: fallback.text.slice(i, i + size) });
                }
                produced += fallback.text.length;
              }
              send({ type: "done" });
            } catch (err) {
              if (request.signal.aborted && !gaveUp) return;
              if (!sawToken && !closed) {
                const fallback = answerLocally(localInput);
                send({ type: "status", text: "Local core" });
                if (fallback.reasoning) send({ type: "reasoning", text: fallback.reasoning });
                const size = 320;
                for (let i = 0; i < fallback.text.length; i += size) {
                  send({ type: "content", text: fallback.text.slice(i, i + size) });
                }
                produced += fallback.text.length;
                send({ type: "done" });
                return;
              }
              const message = err instanceof Error ? err.message : "Stream failed.";
              send({ type: "error", text: message });
            } finally {
              if (produced > 0) {
                clearCloudDown();
                void recordUsage(Math.ceil(produced / 4), route.provider);
              }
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

        return new Response(stream, {
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
          },
        });
      },
    },
  },
});

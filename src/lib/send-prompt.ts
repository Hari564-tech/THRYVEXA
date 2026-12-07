import { ChatRequestError, streamChat, type ChatAttachmentPayload } from "./ai-client";
import { findBot } from "./bots";
import { useCrew } from "./crew-store";
import { useIdeStore } from "./ide-store";
import { currentWorkspaceBrief } from "./integrations-store";
import { extractHtml, siteTitleFrom } from "./parse-site";
import { useTYC } from "./store";
import { toast } from "sonner";

let activeAbort: AbortController | null = null;
const lastPromptByConversation = new Map<string, SendPromptOptions>();

function startPhases() {
  const bot = findBot(useTYC.getState().activeBot);
  const steps = bot.phases;
  let i = 0;
  useTYC.getState().setThinkingPhase(steps[0]);
  return setInterval(() => {
    i = Math.min(i + 1, steps.length - 1);
    const store = useTYC.getState();
    if (store.thinkingPhase === "Writing") return;
    store.setThinkingPhase(steps[i]);
  }, 1400);
}

function maybeLivePreview(conversationId: string, assistantId: string, prompt: string) {
  const store = useTYC.getState();
  const convo = store.conversations.find((c) => c.id === conversationId);
  const msg = convo?.messages.find((m) => m.id === assistantId);
  const content = msg?.content ?? "";
  const html = extractHtml(content);
  if (!html) return;
  store.setPreview(html, siteTitleFrom(html, prompt));
}

export function stopGeneration() {
  const abort = activeAbort;
  activeAbort = null;
  if (abort) {
    abort.abort();
    return;
  }
  const store = useTYC.getState();
  if (!store.isThinking) return;
  const convo = store.conversations.find((c) => c.id === store.activeId);
  const streaming = [...(convo?.messages ?? [])].reverse().find((m) => m.streaming);
  if (convo && streaming) store.finishAssistant(convo.id, streaming.id);
  else store.setThinking(false);
}

export interface SendPromptOptions {
  chatMode?: "ask" | "plan" | "build" | "debug" | "review" | "agent";
  workspaceAgent?: boolean;
  projectId?: string;
  agentId?: string;
  attachments?: ChatAttachmentPayload[];
}

async function runTurn(opts: {
  conversationId: string;
  assistantId: string;
  history: { role: "user" | "assistant"; content: string }[];
  userContent: string;
  started: number;
  promptOpts?: SendPromptOptions;
}) {
  const abort = new AbortController();
  activeAbort = abort;
  let timedOut = false;
  let idle = 0;
  const idleLimit = opts.promptOpts?.workspaceAgent ? 90_000 : 30_000;
  const arm = (ms: number) => {
    window.clearTimeout(idle);
    idle = window.setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, ms);
  };
  arm(idleLimit);

  try {
    const res = await streamChat({
      messages: opts.history,
      mode: useTYC.getState().mode,
      chatMode: opts.promptOpts?.chatMode,
      workspaceAgent: opts.promptOpts?.workspaceAgent,
      projectId: opts.promptOpts?.projectId,
      agentId: opts.promptOpts?.agentId,
      attachments: opts.promptOpts?.attachments,
      tools: useTYC.getState().tools,
      model: useTYC.getState().model,
      botId: useTYC.getState().activeBot,
      workspace: currentWorkspaceBrief(),
      signal: abort.signal,
      onDelta: (chunk) => {
        arm(idleLimit);
        useTYC.getState().setThinkingPhase("Writing");
        useTYC.getState().appendAssistant(opts.conversationId, opts.assistantId, chunk);
        maybeLivePreview(opts.conversationId, opts.assistantId, opts.userContent);
      },
      onReasoning: (chunk) => {
        arm(idleLimit);
        useTYC.getState().appendReasoning(opts.conversationId, opts.assistantId, chunk);
      },
      onStatus: (phase) => {
        arm(idleLimit);
        if (useTYC.getState().thinkingPhase !== "Writing") {
          useTYC.getState().setThinkingPhase(phase);
        }
      },
      onAgentStep: (step) => {
        arm(idleLimit);
        useTYC.getState().upsertAgentStep(opts.conversationId, opts.assistantId, step);
        useTYC.getState().setThinkingPhase(step.summary);
      },
      onWorkspaceChanged: (files) => {
        useTYC.getState().setChangedFiles(opts.conversationId, opts.assistantId, files);
        void useIdeStore.getState().syncWorkspaceAfterAgent(files);
      },
    });
    window.clearTimeout(idle);
    if (abort.signal.aborted && !timedOut) {
      useTYC.getState().finishAssistant(opts.conversationId, opts.assistantId);
      return;
    }
    if (!res.text) {
      useTYC.getState().finishAssistant(opts.conversationId, opts.assistantId, "", {
        error: timedOut
          ? "AI provider timed out before returning a response."
          : "The connected model returned an empty response.",
        errorCode: timedOut ? "TIMEOUT" : "EMPTY_RESPONSE",
      });
      return;
    }
    useTYC.getState().finishAssistant(opts.conversationId, opts.assistantId, res.text, {
      provider: res.provider,
      model: res.model,
      usage: {
        promptTokens: res.promptTokens,
        completionTokens: res.completionTokens,
        totalTokens: res.tokens,
        source: res.usageSource,
      },
    });
    if (res.tokens > 0) {
      useTYC.getState().recordUsage(res.tokens, (performance.now() - opts.started) / 1000, res.usageSource);
    }
  } catch (err) {
    window.clearTimeout(idle);
    if (abort.signal.aborted && !timedOut) {
      useTYC.getState().finishAssistant(opts.conversationId, opts.assistantId);
      return;
    }
    const message =
      err instanceof Error && err.message
        ? err.message
        : "THRYVEXA AI failed to reach a configured provider.";
    const code = err instanceof ChatRequestError ? err.code : timedOut ? "TIMEOUT" : "PROVIDER_ERROR";
    useTYC.getState().finishAssistant(opts.conversationId, opts.assistantId, "", {
      error: message,
      errorCode: code,
    });
  } finally {
    window.clearTimeout(idle);
    if (activeAbort === abort) activeAbort = null;
  }
}

export async function sendPrompt(content: string, promptOpts?: SendPromptOptions) {
  const text = content.trim();
  if (!text) return false;
  let store = useTYC.getState();
  if (store.isThinking) {
    const convo = store.conversations.find((c) => c.id === store.activeId);
    const live = convo?.messages.some((m) => m.streaming);
    if (!live) {
      store.setThinking(false);
      store = useTYC.getState();
    } else {
      toast.message("Still answering. Press stop, or wait a moment.");
      return false;
    }
  }
  if (useCrew.getState().running) {
    const crew = useCrew.getState();
    const liveTurn = crew.projects.some((p) => p.turns?.some((t) => t.streaming));
    if (!liveTurn) {
      crew.setRun(false);
    } else {
      toast.message("The crew is still writing. Stop it, or wait.");
      return false;
    }
  }

  store = useTYC.getState();
  const { conversationId, assistantId } = store.addUserMessage(text);
  if (promptOpts) {
    lastPromptByConversation.set(conversationId, promptOpts);
  }
  const started = performance.now();
  const timer = startPhases();
  try {
    const convo = useTYC.getState().conversations.find((c) => c.id === conversationId);
    const history = (convo?.messages ?? [])
      .filter((m) => m.id !== assistantId && m.content)
      .map((m) => ({ role: m.role, content: m.content }));
    await runTurn({ conversationId, assistantId, history, userContent: text, started, promptOpts });
  } finally {
    clearInterval(timer);
    const after = useTYC.getState();
    if (after.isThinking) {
      const convo = after.conversations.find((c) => c.id === conversationId);
      const pending = convo?.messages.find((m) => m.id === assistantId && m.streaming);
      if (pending) after.finishAssistant(conversationId, assistantId);
      else after.setThinking(false);
    }
  }
  return true;
}

export async function regenerateLast() {
  const result = useTYC.getState().regenerate();
  if (!result) return;
  const started = performance.now();
  const timer = startPhases();
  try {
    const convo = useTYC.getState().conversations.find((c) => c.id === result.conversationId);
    const history = (convo?.messages ?? [])
      .filter((m) => m.id !== result.assistantId && m.content)
      .map((m) => ({ role: m.role, content: m.content }));
    await runTurn({
      conversationId: result.conversationId,
      assistantId: result.assistantId,
      history,
      userContent: result.userContent,
      started,
      promptOpts: lastPromptByConversation.get(result.conversationId),
    });
  } finally {
    clearInterval(timer);
  }
}
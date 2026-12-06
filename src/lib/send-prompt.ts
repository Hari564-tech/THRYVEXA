import { streamChat, type ChatAttachmentPayload } from "./ai-client";
import { findBot } from "./bots";
import { answerLocally, isSocial, type CortexInput } from "./cortex";
import { useCrew } from "./crew-store";
import { currentWorkspaceBrief } from "./integrations-store";
import { extractHtml, siteTitleFrom, wantsWebsite } from "./parse-site";
import { useTYC } from "./store";
import { toast } from "sonner";

let activeAbort: AbortController | null = null;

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

function localInputFrom(history: CortexInput["messages"]): CortexInput {
  const store = useTYC.getState();
  return {
    messages: history,
    mode: store.mode,
    tools: store.tools,
    botId: store.activeBot,
    workspace: currentWorkspaceBrief(),
  };
}

function deliverLocal(
  conversationId: string,
  assistantId: string,
  input: CortexInput,
  started: number,
) {
  const answer = answerLocally(input);
  if (answer.reasoning) {
    useTYC.getState().appendReasoning(conversationId, assistantId, answer.reasoning);
  }
  useTYC.getState().finishAssistant(conversationId, assistantId, answer.text);
  useTYC.getState().recordUsage(Math.ceil(answer.text.length / 4), (performance.now() - started) / 1000);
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
  agentId?: string;
  attachments?: ChatAttachmentPayload[];
}

async function runTurn(opts: {
  conversationId: string;
  assistantId: string;
  history: CortexInput["messages"];
  userContent: string;
  started: number;
  promptOpts?: SendPromptOptions;
}) {
  const input = localInputFrom(opts.history);
  if (isSocial(opts.userContent)) {
    deliverLocal(opts.conversationId, opts.assistantId, input, opts.started);
    return;
  }

  const abort = new AbortController();
  activeAbort = abort;
  let timedOut = false;
  let saw = false;
  let idle = 0;
  const arm = (ms: number) => {
    window.clearTimeout(idle);
    idle = window.setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, ms);
  };
  arm(16000);

  try {
    const { text, tokens } = await streamChat({
      messages: opts.history,
      mode: useTYC.getState().mode,
      chatMode: opts.promptOpts?.chatMode,
      agentId: opts.promptOpts?.agentId,
      attachments: opts.promptOpts?.attachments,
      tools: useTYC.getState().tools,
      model: useTYC.getState().model,
      botId: useTYC.getState().activeBot,
      workspace: currentWorkspaceBrief(),
      signal: abort.signal,
      onDelta: (chunk) => {
        saw = true;
        arm(20000);
        useTYC.getState().setThinkingPhase("Writing");
        useTYC.getState().appendAssistant(opts.conversationId, opts.assistantId, chunk);
        maybeLivePreview(opts.conversationId, opts.assistantId, opts.userContent);
      },
      onReasoning: (chunk) => {
        saw = true;
        arm(20000);
        useTYC.getState().appendReasoning(opts.conversationId, opts.assistantId, chunk);
      },
      onStatus: (phase) => {
        if (useTYC.getState().thinkingPhase !== "Writing") {
          useTYC.getState().setThinkingPhase(phase);
        }
      },
    });
    window.clearTimeout(idle);
    if (abort.signal.aborted && !timedOut) {
      useTYC.getState().finishAssistant(opts.conversationId, opts.assistantId);
      return;
    }
    if (!text || (timedOut && !saw)) {
      deliverLocal(opts.conversationId, opts.assistantId, input, opts.started);
      return;
    }
    useTYC.getState().finishAssistant(opts.conversationId, opts.assistantId, text);
    useTYC.getState().recordUsage(tokens, (performance.now() - opts.started) / 1000);
  } catch {
    window.clearTimeout(idle);
    if (abort.signal.aborted && !timedOut) {
      useTYC.getState().finishAssistant(opts.conversationId, opts.assistantId);
      return;
    }
    deliverLocal(opts.conversationId, opts.assistantId, input, opts.started);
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
  if (wantsWebsite(text) && !store.tools.build) {
    store.setTool("build", true);
  }

  const { conversationId, assistantId } = store.addUserMessage(text);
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
    });
  } finally {
    clearInterval(timer);
  }
}
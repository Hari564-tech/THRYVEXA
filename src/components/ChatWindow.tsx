import { Bot, ChevronDown } from "lucide-react";
import { useEffect } from "react";
import { useStickToBottom } from "@/hooks/use-stick-to-bottom";
import { useTYC } from "@/lib/store";
import { findSpecializedAgent, SPECIALIZED_AGENTS } from "@/modules/agents/catalog";
import { ChatMessage } from "./ChatMessage";
import { ChatInput } from "./ChatInput";
import { ModeSelector } from "./ModeSelector";
import { ModelPicker } from "./ModelPicker";
import { SuggestionCards } from "./SuggestionCards";

export function ChatWindow() {
  const convo = useTYC((s) => s.conversations.find((c) => c.id === s.activeId));
  const thinking = useTYC((s) => s.isThinking);
  const activeAgentId = useTYC((s) => s.activeAgentId);
  const setActiveAgent = useTYC((s) => s.setActiveAgent);
  const setView = useTYC((s) => s.setView);
  const currentAgentId =
    SPECIALIZED_AGENTS.find((a) => a.id === convo?.agentId)?.id ?? activeAgentId;
  const agent = findSpecializedAgent(currentAgentId);
  const last = convo?.messages.at(-1);
  const streaming = Boolean(thinking || last?.streaming);
  const hasMessages = Boolean(convo?.messages.length);
  const { scrollerRef, contentRef, showJump, jump, arm } = useStickToBottom(hasMessages && streaming);

  useEffect(() => {
    if (!hasMessages) return;
    arm();
  }, [convo?.id, arm, hasMessages]);

  return (
    <section className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <ModelPicker />
          <button
            type="button"
            onClick={() => setView("agents")}
            className="inline-flex h-9 items-center gap-2 rounded-full border border-line px-3 text-xs font-medium hover:bg-raised"
          >
            <Bot className="size-3.5 text-accent" />
            <span className="max-w-32 truncate">{agent.name}</span>
          </button>
        </div>
        <ModeSelector />
      </header>

      {hasMessages && convo ? (
        <div ref={scrollerRef} className="chat-scroller custom-scroll min-h-0 flex-1 overflow-y-auto px-4">
          <div ref={contentRef} className="mx-auto flex w-full max-w-2xl flex-col gap-6 py-6">
            {convo.messages.map((m) => (
              <ChatMessage key={m.id} message={m} conversationId={convo.id} agentId={convo.agentId} />
            ))}
            <div aria-hidden className="h-2 w-full shrink-0" />
          </div>
        </div>
      ) : (
        <div className="custom-scroll min-h-0 flex-1 overflow-y-auto px-4">
          <div className="mx-auto flex w-full max-w-2xl flex-col items-center gap-6 px-1 py-10 text-center">
            <div className="space-y-2">
              <div className="mx-auto grid size-12 place-items-center rounded-2xl border border-line bg-panel text-accent">
                <Bot className="size-6" />
              </div>
              <h1 className="text-xl font-semibold tracking-tight text-ink">
                {agent.name}
              </h1>
              <p className="mx-auto max-w-md text-sm text-mist">
                {agent.description}
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-1.5">
              {SPECIALIZED_AGENTS.slice(0, 6).map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setActiveAgent(a.id)}
                  className={`h-8 rounded-full border px-3 text-xs transition-colors ${
                    a.id === agent.id
                      ? "border-accent/50 bg-accent/15 font-medium text-ink"
                      : "border-line bg-panel text-mist hover:text-ink"
                  }`}
                >
                  {a.name}
                </button>
              ))}
            </div>
            <SuggestionCards />
          </div>
        </div>
      )}

      {showJump && hasMessages ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-28 flex justify-center">
          <button
            type="button"
            className="pointer-events-auto inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-panel px-3 text-xs text-mist shadow-lg hover:text-ink"
            onClick={jump}
          >
            <ChevronDown className="size-3.5" />
            Jump to latest
          </button>
        </div>
      ) : null}

      <div className="shrink-0">
        <ChatInput />
      </div>
    </section>
  );
}

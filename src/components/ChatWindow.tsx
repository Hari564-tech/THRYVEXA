import { ChevronDown } from "lucide-react";
import { useEffect } from "react";
import { useStickToBottom } from "@/hooks/use-stick-to-bottom";
import { findBot } from "@/lib/bots";
import { useTYC } from "@/lib/store";
import { ChatMessage } from "./ChatMessage";
import { ChatInput } from "./ChatInput";
import { ModeSelector } from "./ModeSelector";
import { ModelPicker } from "./ModelPicker";
import { BotStage } from "./BotStage";
import { HomeDeck } from "./HomeDeck";

export function ChatWindow() {
  const convo = useTYC((s) => s.conversations.find((c) => c.id === s.activeId));
  const thinking = useTYC((s) => s.isThinking);
  const activeBot = useTYC((s) => s.activeBot);
  const setView = useTYC((s) => s.setView);
  const bot = findBot(convo?.botId ?? activeBot);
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
            onClick={() => setView("bots")}
            className="inline-flex h-9 items-center gap-2 rounded-full border border-line px-2 pr-3 text-sm hover:bg-raised"
          >
            <BotStage motion={bot.motion} working={thinking} className="size-6" />
            <span className="max-w-28 truncate">{bot.name}</span>
          </button>
        </div>
        <ModeSelector />
      </header>

      {hasMessages && convo ? (
        <div ref={scrollerRef} className="chat-scroller custom-scroll min-h-0 flex-1 overflow-y-auto px-4">
          <div ref={contentRef} className="mx-auto flex w-full max-w-2xl flex-col gap-6 py-6">
            {convo.messages.map((m) => (
              <ChatMessage key={m.id} message={m} conversationId={convo.id} botId={convo.botId} />
            ))}
            <div aria-hidden className="h-2 w-full shrink-0" />
          </div>
        </div>
      ) : (
        <div className="custom-scroll min-h-0 flex-1 overflow-y-auto px-4">
          <div className="mx-auto w-full max-w-2xl px-1 py-4 sm:py-8">
            <HomeDeck />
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

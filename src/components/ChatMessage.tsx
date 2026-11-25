import { Copy, ExternalLink, RefreshCw, Share2, ThumbsDown, ThumbsUp, Volume2 } from "lucide-react";
import { toast } from "sonner";
import type { Message } from "@/lib/types";
import { findBot } from "@/lib/bots";
import { useTYC } from "@/lib/store";
import { regenerateLast } from "@/lib/send-prompt";
import { extractHtml, siteTitleFrom, stripSiteFence } from "@/lib/parse-site";
import { Markdown } from "./markdown";
import { ThinkingTrace } from "./ThinkingTrace";
import { BotStage } from "./BotStage";
import { cn } from "@/lib/utils";

export function ChatMessage({
  message,
  conversationId,
  botId,
}: {
  message: Message;
  conversationId: string;
  botId?: string;
}) {
  const react = useTYC((s) => s.reactToMessage);
  const setPreview = useTYC((s) => s.setPreview);
  const phase = useTYC((s) => s.thinkingPhase);
  const isUser = message.role === "user";
  const bot = findBot(botId);

  const speak = () => {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(message.content.replace(/[#*`]/g, ""));
    u.rate = 1.02;
    window.speechSynthesis.speak(u);
  };

  const share = async () => {
    try {
      if (navigator.share) {
        await navigator.share({ title: "TYC AI", text: message.content });
      } else {
        await navigator.clipboard.writeText(message.content);
        toast.success("Copied");
      }
    } catch {
      /* cancelled */
    }
  };

  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap">
          {message.content}
        </div>
      </div>
    );
  }

  const empty = !message.content && message.streaming;
  const site = stripSiteFence(message.content);
  const htmlToPreview = message.siteHtml || extractHtml(message.content);
  const title = htmlToPreview ? siteTitleFrom(htmlToPreview, "Website") : "";
  const showSiteCard = site.building || site.complete || Boolean(htmlToPreview);

  return (
    <div className="w-full">
      <div className="mb-2 flex items-center gap-2">
        <BotStage motion={bot.motion} working={Boolean(message.streaming)} className="size-7" />
        <span className="text-xs text-mist">{bot.name}</span>
      </div>
      {message.streaming && empty ? (
        <div className="py-1" aria-live="polite">
          <span className="shimmer-text text-sm font-medium">{phase}</span>
        </div>
      ) : (
        <ThinkingTrace
          reasoning={message.reasoning}
          streaming={Boolean(message.streaming)}
          durationMs={message.reasoningMs}
          phase={phase}
        />
      )}
      {site.text ? <Markdown content={site.text} caret={Boolean(message.streaming) && !site.building} /> : null}
      {showSiteCard && (
        <button
          type="button"
          onClick={() => {
            if (htmlToPreview) {
              setPreview(htmlToPreview, title || "Live website preview");
            }
          }}
          className="mt-3 w-full rounded-xl border border-line bg-panel px-3 py-3 text-left hover:bg-raised"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="block text-sm font-medium">
                {site.building && message.streaming ? "Building website" : title || "Live website preview"}
              </span>
              <span className="block text-xs text-mist">
                {site.building && message.streaming
                  ? "Layout, type, and markup are streaming in."
                  : "Open the live preview"}
              </span>
            </span>
            <ExternalLink className="size-4 shrink-0 text-mist" />
          </div>
          {site.building && message.streaming ? (
            <div className="build-bar mt-3">
              <span />
            </div>
          ) : null}
        </button>
      )}
      {!message.streaming && message.content && (
        <div className="mt-2 flex items-center gap-0.5 text-mist">
          <IconBtn
            label="Copy"
            onClick={async () => {
              await navigator.clipboard.writeText(message.content);
              toast.success("Copied");
            }}
          >
            <Copy className="size-3.5" />
          </IconBtn>
          <IconBtn label="Regenerate" onClick={() => void regenerateLast()}>
            <RefreshCw className="size-3.5" />
          </IconBtn>
          <IconBtn label="Like" active={message.liked} onClick={() => react(conversationId, message.id, "liked")}>
            <ThumbsUp className="size-3.5" />
          </IconBtn>
          <IconBtn
            label="Dislike"
            active={message.disliked}
            onClick={() => react(conversationId, message.id, "disliked")}
          >
            <ThumbsDown className="size-3.5" />
          </IconBtn>
          <IconBtn label="Share" onClick={() => void share()}>
            <Share2 className="size-3.5" />
          </IconBtn>
          <IconBtn label="Read aloud" onClick={speak}>
            <Volume2 className="size-3.5" />
          </IconBtn>
        </div>
      )}
    </div>
  );
}

function IconBtn({
  children,
  onClick,
  label,
  active,
}: {
  children: React.ReactNode;
  onClick: () => void;
  label: string;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-md hover:bg-raised hover:text-ink",
        active && "text-ink",
      )}
    >
      {children}
    </button>
  );
}

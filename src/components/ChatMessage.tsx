import { useState } from "react";
import { AlertCircle, Bot, CheckCircle2, Copy, ExternalLink, KeyRound, Mail, RefreshCw, Send, Server, Settings, Share2, ThumbsDown, ThumbsUp, Volume2 } from "lucide-react";
import { toast } from "sonner";
import type { Message } from "@/lib/types";
import { findSpecializedAgent, SPECIALIZED_AGENTS } from "@/modules/agents/catalog";
import { useIdeStore } from "@/lib/ide-store";
import { useTYC } from "@/lib/store";
import { regenerateLast } from "@/lib/send-prompt";
import { extractHtml, siteTitleFrom, stripSiteFence } from "@/lib/parse-site";
import { Markdown } from "./markdown";
import { ThinkingTrace } from "./ThinkingTrace";
import { cn } from "@/lib/utils";

export function ChatMessage({
  message,
  conversationId,
  agentId,
}: {
  message: Message;
  conversationId: string;
  agentId?: string;
}) {
  const react = useTYC((s) => s.reactToMessage);
  const setPreview = useTYC((s) => s.setPreview);
  const openSettingsSection = useTYC((s) => s.openSettingsSection);
  const phase = useTYC((s) => s.thinkingPhase);
  const [gmailSending, setGmailSending] = useState(false);
  const [gmailSentDetail, setGmailSentDetail] = useState<string | null>(null);
  const isUser = message.role === "user";
  const matched = SPECIALIZED_AGENTS.find((a) => a.id === agentId);
  const agent = findSpecializedAgent(matched?.id ?? "supervisor");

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

  const gmailMatch = !message.streaming ? message.content.match(/```gmail-action\s*\r?\n([\s\S]*?)```/i) : null;
  let parsedGmail: { to?: string; subject?: string; body?: string } | null = null;
  if (gmailMatch?.[1]) {
    try {
      const candidate = JSON.parse(gmailMatch[1].trim()) as { to?: string; subject?: string; body?: string };
      if (candidate?.to && candidate?.subject && candidate?.body) parsedGmail = candidate;
    } catch {
      parsedGmail = null;
    }
  }

  const handleSendGmailAction = async () => {
    if (!parsedGmail) return;
    setGmailSending(true);
    try {
      const res = await fetch("/api/connectors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_gmail",
          to: parsedGmail.to,
          subject: parsedGmail.subject,
          body: parsedGmail.body,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; detail?: string; error?: string };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Failed to send email via Gmail.");
        return;
      }
      setGmailSentDetail(data.detail || "Sent directly via Gmail");
      toast.success(data.detail || "Email sent directly via Gmail!");
    } finally {
      setGmailSending(false);
    }
  };

  return (
    <div className="w-full">
      <div className="mb-2 flex items-center gap-2">
        <span className={cn("grid size-6 place-items-center rounded-full border border-line bg-panel text-accent", message.streaming && "animate-pulse")}>
          <Bot className="size-3.5" />
        </span>
        <span className="text-xs text-mist">{agent.name}</span>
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
      {message.error ? (
        <div className="my-2 rounded-xl border border-danger/35 bg-danger/10 p-3.5 text-xs text-ink">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" />
            <div className="min-w-0 flex-1 space-y-2">
              <p className="font-medium text-ink">{message.error}</p>
              <div className="flex flex-wrap gap-1.5">
                {message.errorCode === "AI_NOT_CONFIGURED" ? (
                  <>
                    <button
                      type="button"
                      onClick={() => openSettingsSection("api-keys")}
                      className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[11px] font-medium text-accent-fg hover:opacity-90"
                    >
                      <KeyRound className="size-3" />
                      Connect OpenRouter
                    </button>
                    <button
                      type="button"
                      onClick={() => openSettingsSection("ollama")}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-panel px-2.5 text-[11px] font-medium text-ink hover:bg-raised"
                    >
                      <Server className="size-3 text-accent" />
                      Connect Local Ollama
                    </button>
                    <button
                      type="button"
                      onClick={() => openSettingsSection("providers")}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-panel px-2.5 text-[11px] font-medium text-mist hover:text-ink"
                    >
                      <Settings className="size-3" />
                      Open Model Settings
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => openSettingsSection("providers")}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-panel px-2.5 text-[11px] font-medium text-mist hover:text-ink"
                  >
                    <Settings className="size-3" />
                    Check Provider Settings
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void regenerateLast()}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-panel px-2.5 text-[11px] font-medium text-ink hover:bg-raised"
                >
                  <RefreshCw className="size-3" />
                  Retry
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
      {message.agentSteps && message.agentSteps.length > 0 ? (
        <div className="my-2 space-y-1 rounded-xl border border-line bg-panel p-2.5 text-xs">
          <div className="flex items-center justify-between text-[10px] font-mono text-dim uppercase">
            <span>Workspace Agent Activity ({message.agentSteps.length})</span>
            {message.changedFiles && message.changedFiles.length > 0 ? (
              <span className="text-ok">
                {message.changedFiles.length} file{message.changedFiles.length === 1 ? "" : "s"} modified on disk
              </span>
            ) : null}
          </div>
          {message.agentSteps.map((step) => (
            <div key={step.id} className="flex items-center justify-between gap-2 text-[11px]">
              <span className={cn("truncate", step.status === "error" ? "text-danger" : "text-mist")}>
                <span className="mr-1.5 font-mono text-[10px] text-accent">[{step.tool}]</span>
                {step.summary}
              </span>
              {step.path && step.path !== "." ? (
                <button
                  type="button"
                  onClick={() => void useIdeStore.getState().openFile(step.path!)}
                  className="shrink-0 rounded border border-line px-1.5 py-0.5 font-mono text-[10px] text-mist hover:text-ink"
                >
                  Open
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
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
      {parsedGmail ? (
        <div className="mt-3 space-y-2 rounded-xl border border-line bg-panel p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-semibold text-ink">
              <Mail className="size-3.5 text-accent" />
              Gmail Action Draft
            </span>
            <span className="font-mono text-[11px] text-mist">To: {parsedGmail.to}</span>
          </div>
          <div className="text-[11px] text-mist">
            <strong className="text-ink">Subject:</strong> {parsedGmail.subject}
          </div>
          <pre className="max-h-32 overflow-y-auto rounded-lg border border-line bg-void p-2.5 font-sans text-[11px] whitespace-pre-wrap text-mist">
            {parsedGmail.body}
          </pre>
          {gmailSentDetail ? (
            <div className="flex items-center gap-1.5 text-[11px] text-ok">
              <CheckCircle2 className="size-3.5" />
              {gmailSentDetail}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={gmailSending}
                onClick={() => void handleSendGmailAction()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-fg disabled:opacity-40"
              >
                <Send className="size-3.5" />
                {gmailSending ? "Sending via Gmail..." : "Send Directly via Gmail"}
              </button>
              <button
                type="button"
                onClick={() => openSettingsSection("integrations")}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-[11px] text-mist hover:text-ink"
              >
                Configure Gmail Account
              </button>
            </div>
          )}
        </div>
      ) : null}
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
          {message.usage ? (
            <span className="ml-auto font-mono text-[10px] text-dim">
              {message.provider ? `${message.provider} · ` : ""}
              {message.usage.totalTokens} tok ({message.usage.source})
            </span>
          ) : null}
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

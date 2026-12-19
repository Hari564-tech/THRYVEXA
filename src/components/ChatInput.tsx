import { ArrowUp, Globe, Mic, Plus, Sparkles, AppWindow, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTYC } from "@/lib/store";
import { findSpecializedAgent } from "@/modules/agents/catalog";
import { sendPrompt, stopGeneration } from "@/lib/send-prompt";
import { cn } from "@/lib/utils";

export function ChatInput() {
  const [value, setValue] = useState("");
  const tools = useTYC((s) => s.tools);
  const toggleTool = useTYC((s) => s.toggleTool);
  const setMode = useTYC((s) => s.setMode);
  const thinking = useTYC((s) => s.isThinking);
  const agent = findSpecializedAgent(useTYC((s) => s.activeAgentId));
  const fileRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [value]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && useTYC.getState().isThinking) {
        e.preventDefault();
        stopGeneration();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const submit = () => {
    const next = value.trim();
    if (!next) return;
    setValue("");
    void sendPrompt(next).then((accepted) => {
      if (!accepted) setValue(next);
    });
  };

  const voice = () => {
    const w = window as Window & {
      webkitSpeechRecognition?: new () => {
        lang: string;
        start: () => void;
        onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      };
      SpeechRecognition?: new () => {
        lang: string;
        start: () => void;
        onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      };
    };
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SR) return;
    const rec = new SR();
    rec.lang = "en-US";
    rec.onresult = (e) => {
      const t = e.results[0]?.[0]?.transcript;
      if (t) setValue((v) => (v ? `${v} ${t}` : t));
    };
    rec.start();
  };

  return (
    <div className="composer-pad mx-auto w-full max-w-2xl px-4">
      <div className="rounded-3xl border border-line bg-raised px-2 pt-2 pb-2">
        <div className="flex items-end gap-1">
          <button
            type="button"
            className="mb-0.5 inline-flex size-10 shrink-0 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
            aria-label="Attach file"
            onClick={() => fileRef.current?.click()}
          >
            <Plus className="size-5" />
          </button>
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            suppressHydrationWarning
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) setValue((v) => (v ? `${v} ` : "") + `[Attached: ${f.name}] `);
            }}
          />
          <textarea
            ref={areaRef}
            rows={1}
            value={value}
            placeholder={`Ask ${agent.name} to plan, build, verify, or debug...`}
            suppressHydrationWarning
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            className="max-h-40 min-h-10 flex-1 resize-none bg-transparent py-2.5 text-[15px] text-ink outline-none placeholder:text-dim"
          />
          {thinking ? (
            <button
              type="button"
              onClick={() => stopGeneration()}
              aria-label="Stop generating"
              className="mb-0.5 inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg"
            >
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              disabled={!value.trim()}
              onClick={submit}
              aria-label="Send"
              className="mb-0.5 inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg disabled:bg-hover disabled:text-dim"
            >
              <ArrowUp className="size-5" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1 px-2 pt-1 pb-1">
          <ToolChip icon={Mic} label="Voice" onClick={voice} />
          <ToolChip icon={Globe} label="Search" active={tools.web} onClick={() => toggleTool("web")} />
          <ToolChip icon={Sparkles} label="Think" active={tools.think} onClick={() => toggleTool("think")} />
          <ToolChip
            icon={AppWindow}
            label="Build"
            active={tools.build}
            onClick={() => {
              toggleTool("build");
              if (!useTYC.getState().tools.build) return;
              setMode("build");
            }}
          />
        </div>
      </div>
    </div>
  );
}

function ToolChip({
  icon: Icon,
  label,
  active,
  onClick,
}: {
  icon: typeof Globe;
  label: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs",
        active ? "bg-void text-ink" : "text-mist hover:bg-hover hover:text-ink",
      )}
    >
      <Icon className="size-3.5" />
      {label}
    </button>
  );
}

import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { BOTS, findBot } from "@/lib/bots";
import { sendPrompt } from "@/lib/send-prompt";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";
import { BotStage } from "./BotStage";
import { LogoGlyph } from "./Logo";

type Health = { cloud?: string };

export function HomeDeck() {
  const activeBot = useTYC((s) => s.activeBot);
  const setBot = useTYC((s) => s.setBot);
  const bot = findBot(activeBot);
  const [health, setHealth] = useState<Health | null>(null);

  useEffect(() => {
    let cancel = false;
    void fetch("/api/health")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Health | null) => {
        if (!cancel && data) setHealth(data);
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, []);

  const cloud = health?.cloud === "ready";

  return (
    <div className="flex w-full flex-col pb-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <LogoGlyph className="size-9 shrink-0" />
          <div className="min-w-0">
            <p
              className="truncate text-sm font-bold tracking-[0.12em] text-ink uppercase"
              style={{ fontFamily: "var(--font-display)" }}
            >
              THRYVEXA
            </p>
            <p className="truncate text-xs text-dim">Powered by Traya Yukti Core</p>
          </div>
        </div>
        <p className="shrink-0 rounded-full border border-line bg-panel px-2.5 py-1 text-xs text-mist">
          {cloud ? "Cloud model" : "On this device"}
        </p>
      </div>

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <div>
          <h1 className="max-w-xl text-3xl font-semibold tracking-tight text-ink sm:text-4xl">
            {bot.id === "core" ? "What should we take on?" : `${bot.name} is on this thread.`}
          </h1>
          <p className="mt-3 max-w-lg text-sm leading-relaxed text-mist">{bot.purpose}</p>
          <p className="mt-2 text-sm text-dim">Say hi below, or start from one of these.</p>
          <div className="mt-4 flex flex-col gap-2">
            {bot.jobs.map((job) => (
              <button
                key={job.id}
                type="button"
                onClick={() => void sendPrompt(job.prompt)}
                className="flex min-h-14 items-center justify-between gap-3 rounded-2xl border border-line bg-panel px-4 py-3 text-left transition-colors duration-150 hover:border-ink/30 hover:bg-raised"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-ink">{job.title}</span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-mist">{job.detail}</span>
                </span>
                <ArrowUpRight className="size-4 shrink-0 text-dim" />
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-xs font-medium tracking-widest text-dim uppercase">Specialists</p>
            <p className="text-xs text-dim">{bot.name}</p>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {BOTS.map((item) => {
              const selected = item.id === bot.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setBot(item.id)}
                  className={cn(
                    "flex min-h-14 items-center gap-2 rounded-2xl border px-2.5 py-2 text-left transition-colors duration-150",
                    selected
                      ? "border-ink/40 bg-raised text-ink"
                      : "border-line bg-panel text-mist hover:border-ink/20 hover:bg-raised hover:text-ink",
                  )}
                >
                  <BotStage motion={item.motion} active={selected} className="size-8 shrink-0" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-ink">{item.name}</span>
                    <span className="block truncate text-xs text-mist">{item.role}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

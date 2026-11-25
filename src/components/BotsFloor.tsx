import { ArrowUp } from "lucide-react";
import { useState } from "react";
import { findBot, SPECIALISTS, type BotId } from "@/lib/bots";
import { sendPrompt } from "@/lib/send-prompt";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";
import { BotStage } from "./BotStage";

export function BotsFloor() {
  const activeBot = useTYC((s) => s.activeBot);
  const setBot = useTYC((s) => s.setBot);
  const thinking = useTYC((s) => s.isThinking);
  const [focus, setFocus] = useState<BotId>(activeBot === "core" ? "veda" : activeBot);
  const [brief, setBrief] = useState("");
  const bot = findBot(focus);
  const armed = activeBot === bot.id;

  const focusBot = (id: BotId) => {
    setFocus(id);
    setBrief("");
    setBot(id);
  };

  const run = (prompt: string) => {
    if (thinking || !prompt.trim()) return;
    setBot(bot.id);
    useTYC.getState().setView("home");
    void sendPrompt(prompt);
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div className="custom-scroll flex min-h-0 shrink-0 gap-2 overflow-x-auto border-b border-line px-3 py-3 lg:w-72 lg:flex-col lg:overflow-y-auto lg:border-r lg:border-b-0 lg:px-2 lg:py-3">
        {SPECIALISTS.map((item) => {
          const selected = item.id === focus;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => focusBot(item.id)}
              className={cn(
                "flex h-16 w-44 shrink-0 items-center gap-3 rounded-xl border px-2.5 text-left lg:h-auto lg:w-full lg:py-2.5",
                selected ? "border-ink/30 bg-raised" : "border-transparent hover:bg-raised",
              )}
            >
              <BotStage
                motion={item.motion}
                active={selected}
                working={thinking && activeBot === item.id}
                className="size-11 shrink-0"
              />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{item.name}</span>
                <span className="block truncate text-xs text-mist">{item.role}</span>
              </span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => focusBot("core")}
          className={cn(
            "flex h-16 w-44 shrink-0 items-center gap-3 rounded-xl border px-2.5 text-left lg:w-full lg:py-2.5",
            focus === "core" ? "border-ink/30 bg-raised" : "border-transparent hover:bg-raised",
          )}
        >
          <BotStage motion="core" active={focus === "core"} className="size-11 shrink-0" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">TYC</span>
            <span className="block truncate text-xs text-mist">General</span>
          </span>
        </button>
      </div>

      <div className="custom-scroll min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-8">
        <div className="mx-auto flex w-full max-w-xl flex-col">
          <BotStage
            motion={bot.motion}
            active
            working={thinking && armed}
            className="size-36"
          />
          <div className="mt-5 flex items-end justify-between gap-3">
            <div>
              <p className="text-xs tracking-wide text-mist uppercase">{bot.role}</p>
              <h1 className="mt-1 text-3xl font-semibold tracking-tight">{bot.name}</h1>
            </div>
            <span className="mb-1 rounded-full border border-line px-2.5 py-1 text-xs text-mist">
              {thinking && armed ? "Working" : armed ? "Armed" : "Standby"}
            </span>
          </div>
          <p className="mt-3 max-w-lg text-sm leading-relaxed text-mist">{bot.purpose}</p>

          <h2 className="mt-8 text-xs tracking-wide text-dim uppercase">Work it can do</h2>
          <div className="mt-3 grid gap-2">
            {bot.jobs.map((job) => (
              <button
                key={job.id}
                type="button"
                disabled={thinking}
                onClick={() => run(job.prompt)}
                className="flex items-center justify-between gap-3 rounded-xl border border-line bg-panel px-4 py-3 text-left hover:bg-raised disabled:opacity-50"
              >
                <span>
                  <span className="block text-sm font-medium">{job.title}</span>
                  <span className="mt-0.5 block text-xs text-mist">{job.detail}</span>
                </span>
                <span className="shrink-0 text-xs text-mist">Run</span>
              </button>
            ))}
          </div>

          <form
            className="mt-4 flex items-center gap-2 rounded-2xl border border-line bg-raised p-2"
            onSubmit={(e) => {
              e.preventDefault();
              run(brief);
              setBrief("");
            }}
          >
            <input
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              placeholder={bot.placeholder}
              className="h-11 min-w-0 flex-1 bg-transparent px-2 text-sm outline-none placeholder:text-dim"
            />
            <button
              type="submit"
              disabled={thinking || !brief.trim()}
              aria-label={`Assign work to ${bot.name}`}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg disabled:bg-hover disabled:text-dim"
            >
              <ArrowUp className="size-5" />
            </button>
          </form>
          <p className="mt-3 text-xs text-dim">
            {bot.name} keeps this thread. Switch bots and TYC starts a fresh one.
          </p>
        </div>
      </div>
    </section>
  );
}

export function BotRoster() {
  const active = useTYC((s) => s.activeBot);
  const setBot = useTYC((s) => s.setBot);
  const setView = useTYC((s) => s.setView);
  return (
    <div className="grid w-full grid-cols-2 gap-2 sm:grid-cols-4">
      {SPECIALISTS.map((bot) => (
        <button
          key={bot.id}
          type="button"
          onClick={() => {
            setBot(bot.id);
            setView("bots");
          }}
          className={cn(
            "flex flex-col items-center gap-2 rounded-2xl border border-line bg-panel px-2 py-3 hover:bg-raised",
            active === bot.id && "border-ink/30",
          )}
        >
          <BotStage motion={bot.motion} active={active === bot.id} className="size-16 sm:size-20" />
          <span className="text-sm font-medium">{bot.name}</span>
          <span className="-mt-1 text-xs text-mist">{bot.role}</span>
        </button>
      ))}
    </div>
  );
}

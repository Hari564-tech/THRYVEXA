import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MODELS, findModel } from "@/lib/models";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";

export function ModelPicker() {
  const model = useTYC((s) => s.model);
  const setModel = useTYC((s) => s.setModel);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = findModel(model);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-9 max-w-28 items-center gap-1.5 rounded-lg px-2 text-sm font-medium hover:bg-raised sm:max-w-56 sm:px-2.5"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="truncate">{current.name}</span>
        <ChevronDown className="size-4 shrink-0 text-mist" />
      </button>
      {open && (
        <div
          role="listbox"
          className="absolute top-full left-0 z-30 mt-1 w-[min(calc(100vw-2rem),320px)] rounded-xl border border-line bg-panel py-1 shadow-lg"
        >
          {MODELS.map((m) => (
            <button
              key={m.id}
              type="button"
              role="option"
              aria-selected={model === m.id}
              onClick={() => {
                setModel(m.id);
                setOpen(false);
              }}
              className={cn(
                "flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-raised",
                model === m.id && "bg-raised",
              )}
            >
              <Check className={cn("mt-0.5 size-3.5 shrink-0", model === m.id ? "text-ink" : "text-transparent")} />
              <span className="min-w-0">
                <span className="flex items-center gap-2">
                  <span className="text-sm font-medium">{m.name}</span>
                  {m.thinking ? <span className="text-[10px] tracking-wide text-mist uppercase">Think</span> : null}
                  {m.requiresByok ? (
                    <span className="rounded bg-void px-1 py-0.5 font-mono text-[9px] text-accent uppercase">BYOK</span>
                  ) : null}
                </span>
                <span className="block text-xs text-mist">
                  {m.vendor} · {m.blurb}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

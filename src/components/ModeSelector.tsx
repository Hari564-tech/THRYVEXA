import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Mode } from "@/lib/types";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";

export const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: "chat", label: "Chat", hint: "Direct answers" },
  { id: "think", label: "Deep Think", hint: "Slower, more rigorous" },
  { id: "build", label: "Build site", hint: "Live website preview" },
  { id: "code", label: "Code", hint: "Production-minded" },
  { id: "creative", label: "Creative", hint: "Visual and original" },
  { id: "study", label: "Study", hint: "Teach and check" },
  { id: "startup", label: "Startup", hint: "Operator energy" },
  { id: "agent", label: "Agent", hint: "Plan then execute" },
];

export function ModeSelector() {
  const mode = useTYC((s) => s.mode);
  const setMode = useTYC((s) => s.setMode);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = MODES.find((m) => m.id === mode)?.label ?? "Chat";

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
        className="inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-sm text-mist hover:bg-raised hover:text-ink"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {current}
        <ChevronDown className="size-4" />
      </button>
      {open && (
        <div className="absolute top-full right-0 z-30 mt-1 w-56 rounded-xl border border-line bg-panel py-1 shadow-lg">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="option"
              aria-selected={mode === m.id}
              onClick={() => {
                setMode(m.id);
                setOpen(false);
              }}
              className={cn(
                "flex w-full flex-col items-start px-3 py-2 text-left",
                mode === m.id ? "bg-raised" : "hover:bg-raised",
              )}
            >
              <span className="text-sm">{m.label}</span>
              <span className="text-xs text-mist">{m.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

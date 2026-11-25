import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/utils";

export function ThinkingTrace({
  reasoning,
  streaming,
  durationMs,
  phase,
}: {
  reasoning?: string;
  streaming: boolean;
  durationMs?: number;
  phase?: string;
}) {
  const [open, setOpen] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const reasonRef = useRef<HTMLDivElement>(null);
  const started = useRef(Date.now());

  useEffect(() => {
    if (streaming) started.current = Date.now();
  }, [streaming]);

  useEffect(() => {
    if (!streaming) return;
    const id = window.setInterval(() => setElapsed(Date.now() - started.current), 250);
    return () => window.clearInterval(id);
  }, [streaming]);

  useEffect(() => {
    if (streaming && reasoning) setOpen(true);
    if (!streaming) setOpen(false);
  }, [streaming, reasoning]);

  useEffect(() => {
    const el = reasonRef.current;
    if (!el || !open) return;
    el.scrollTop = el.scrollHeight;
  }, [reasoning, open]);

  const hasReasoning = Boolean(reasoning && reasoning.trim());
  if (!streaming && !hasReasoning) return null;

  const livePhase = phase || "Thinking";
  const label = streaming
    ? hasReasoning
      ? `${livePhase} · ${formatDuration(elapsed || 400)}`
      : livePhase
    : `Thought for ${formatDuration(durationMs ?? (elapsed || 1200))}`;

  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={() => hasReasoning && setOpen((v) => !v)}
        className="group flex items-center gap-2 py-1 text-left"
        aria-expanded={open}
        aria-live="polite"
      >
        {streaming ? (
          <span className="think-orb-ring relative grid size-4 place-items-center">
            <span className="think-orb" />
          </span>
        ) : (
          <ChevronRight
            className={cn("size-3.5 text-mist transition-transform duration-150", open && "rotate-90")}
          />
        )}
        <span className={cn("text-sm", streaming ? "shimmer-text font-medium" : "text-mist")}>{label}</span>
      </button>
      {open && hasReasoning && (
        <div ref={reasonRef} className="reason-rail custom-scroll mt-2 ml-2 max-h-48 overflow-y-auto py-1 pl-4">
          <p className="whitespace-pre-wrap text-xs leading-relaxed text-mist">{reasoning}</p>
        </div>
      )}
    </div>
  );
}

export function ThinkingPlaceholder({ phase }: { phase: string }) {
  return (
    <div className="flex items-center gap-2 py-1" aria-live="polite">
      <span className="think-orb-ring relative grid size-4 place-items-center">
        <span className="think-orb" />
      </span>
      <span className="shimmer-text text-sm font-medium">{phase}</span>
    </div>
  );
}

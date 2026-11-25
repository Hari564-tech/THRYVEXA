import { cn } from "@/lib/utils";
import type { BotMotion } from "@/lib/bots";

export function BotStage({
  motion,
  working = false,
  active = false,
  className,
}: {
  motion: BotMotion;
  working?: boolean;
  active?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn("bot-bezel", working && "is-working", active && "is-active", className)}
      data-motion={motion}
      aria-hidden
    >
      <div className="bot-stage">
        {motion === "core" && <CoreMark />}
        {motion === "veda" && <VedaMark />}
        {motion === "forge" && <ForgeMark />}
        {motion === "anvil" && <AnvilMark />}
        {motion === "kite" && <KiteMark />}
        {motion === "scribe" && <ScribeMark />}
        {motion === "lens" && <LensMark />}
        {motion === "sentinel" && <SentinelMark />}
        {motion === "muse" && <MuseMark />}
        {motion === "relay" && <RelayMark />}
      </div>
    </div>
  );
}

function CoreMark() {
  return (
    <>
      <span className="core-ring" />
      <span className="core-ring core-ring-inner" />
      <span className="core-diamond" />
    </>
  );
}

function VedaMark() {
  return (
    <>
      <span className="veda-ring" />
      <span className="veda-ring veda-ring-mid" />
      <span className="veda-sweep" />
      <span className="veda-blip" />
    </>
  );
}

function ForgeMark() {
  return (
    <span className="forge-stack">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

function AnvilMark() {
  return (
    <span className="anvil-grid">
      <i />
      <i />
      <i />
    </span>
  );
}

function KiteMark() {
  return (
    <svg viewBox="0 0 80 80" className="bot-svg">
      <path className="kite-track" d="M14 58 C 28 58, 34 24, 66 16" />
      <path className="kite-dash" d="M14 58 C 28 58, 34 24, 66 16" />
      <circle className="kite-dot" r="3.2" cx="0" cy="0" />
    </svg>
  );
}

function ScribeMark() {
  return (
    <svg viewBox="0 0 80 80" className="bot-svg">
      <path
        className="scribe-line"
        d="M16 50 C 22 28, 30 26, 34 40 C 38 56, 28 62, 36 46 C 44 28, 58 22, 64 36"
      />
    </svg>
  );
}

function LensMark() {
  return (
    <svg viewBox="0 0 80 80" className="bot-svg">
      <g className="lens-blades">
        {Array.from({ length: 6 }).map((_, i) => (
          <line
            key={i}
            x1="40"
            y1="40"
            x2="40"
            y2="14"
            transform={`rotate(${i * 60} 40 40)`}
          />
        ))}
      </g>
      <circle className="lens-iris" cx="40" cy="40" r="10" />
      <circle className="lens-pupil" cx="40" cy="40" r="3" />
    </svg>
  );
}

function SentinelMark() {
  return (
    <svg viewBox="0 0 80 80" className="bot-svg">
      <polygon className="sentinel-hex" points="40,12 64,26 64,54 40,68 16,54 16,26" />
      <polyline className="sentinel-check" points="32,42 38,50 50,34" />
    </svg>
  );
}

function MuseMark() {
  return (
    <>
      <span className="muse-petal muse-a" />
      <span className="muse-petal muse-b" />
      <span className="muse-petal muse-c" />
    </>
  );
}

function RelayMark() {
  return (
    <span className="relay-row">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

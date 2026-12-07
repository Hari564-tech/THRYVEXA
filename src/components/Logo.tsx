import { cn } from "@/lib/utils";

type LogoTheme = "dark" | "light" | "auto";

/**
 * Vector geometric symbol for THRYVEXA: metallic white faceted monogram
 * paired with the signature electric-lime (#B7FF00) forward chevron arrow.
 */
export function ThryvexaMark({
  className,
  theme = "auto",
  size,
}: {
  className?: string;
  theme?: LogoTheme;
  size?: number;
}) {
  const lightClass =
    theme === "light"
      ? "text-[#0D100D]"
      : theme === "dark"
        ? "text-[#F4F6F2]"
        : "text-[#0D100D] dark:text-[#F4F6F2]";

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      role="img"
      aria-label="THRYVEXA"
      className={cn(
        "shrink-0 select-none",
        theme === "auto" ? "text-[var(--tvx-text-primary,#F4F6F2)]" : lightClass,
        className,
      )}
    >
      <polygon points="7,16 37,16 43,23 13,23" fill="currentColor" />
      <polygon points="21,31 28.5,24.5 28.5,39.5 21,46" fill="currentColor" fillOpacity="0.82" />
      <polygon points="25.5,39 40,26 40,40.5 25.5,54" fill="currentColor" />
      <polygon points="36,10 45.5,10 56,24.5 41.5,41 41.5,29.5 47.5,24" fill="var(--tvx-lime, #B7FF00)" />
    </svg>
  );
}

/**
 * Full THRYVEXA lockup: geometric symbol + Space Grotesk wordmark +
 * "POWERED BY TRAYA YUKTI CORE" attribution.
 */
export function ThryvexaLogo({
  variant = "compact",
  theme = "auto",
  collapsed = false,
  className,
}: {
  variant?: "full" | "compact" | "symbol";
  theme?: LogoTheme;
  collapsed?: boolean;
  className?: string;
}) {
  if (variant === "symbol" || collapsed) {
    return <ThryvexaMark theme={theme} className={cn("size-7", className)} />;
  }

  const inkColor =
    theme === "light"
      ? "text-[#0D100D]"
      : theme === "dark"
        ? "text-[#F4F6F2]"
        : "text-[var(--tvx-text-primary)]";
  const subColor =
    theme === "light"
      ? "text-[#434B42]"
      : theme === "dark"
        ? "text-[#A1AAA0]"
        : "text-[var(--tvx-text-secondary)]";
  const brandHighlight =
    theme === "light" ? "text-[#547A00]" : "text-[var(--tvx-lime)]";

  if (variant === "full") {
    return (
      <div className={cn("inline-flex flex-col items-center gap-2 select-none", className)}>
        <ThryvexaMark theme={theme} className="size-14" />
        <div className="flex flex-col items-center">
          <div
            className={cn("text-xl font-bold tracking-[0.22em] uppercase", inkColor)}
            style={{ fontFamily: "var(--font-display)" }}
          >
            THRYVEX<span className="relative inline-block">A</span>
          </div>
          <div className={cn("mt-1 flex items-center gap-2 text-[9px] font-semibold tracking-[0.2em] uppercase", subColor)}>
            <span className="h-px w-5 bg-current opacity-40" />
            <span>
              Powered by <span className={brandHighlight}>Traya Yukti Core</span>
            </span>
            <span className="h-px w-5 bg-current opacity-40" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={cn("flex min-w-0 items-center gap-2 select-none", className)}>
      <ThryvexaMark theme={theme} className="size-6 shrink-0" />
      <div className="min-w-0 leading-none">
        <div
          className={cn("truncate text-[13px] font-bold tracking-[0.14em] uppercase", inkColor)}
          style={{ fontFamily: "var(--font-display)" }}
        >
          THRYVEXA
        </div>
        <div className={cn("mt-0.5 truncate text-[9px] font-medium tracking-[0.08em] uppercase", subColor)}>
          Traya Yukti Core
        </div>
      </div>
    </div>
  );
}

/** Compatibility aliases preserving existing imports across legacy rooms */
export function LogoMark({ className }: { className?: string }) {
  return <ThryvexaMark className={className} />;
}

export function LogoGlyph({ className }: { className?: string }) {
  return <ThryvexaMark className={className} />;
}

export function LogoLockup({
  collapsed,
  className,
}: {
  collapsed?: boolean;
  className?: string;
}) {
  return <ThryvexaLogo variant="compact" collapsed={collapsed} className={className} />;
}

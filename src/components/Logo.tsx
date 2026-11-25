import { cn } from "@/lib/utils";

export function LogoMark({ className }: { className?: string }) {
  return (
    <img
      src="/tyc-logo.png"
      alt="TYC"
      className={cn("object-contain object-center", className)}
      draggable={false}
    />
  );
}

export function LogoGlyph({ className }: { className?: string }) {
  return (
    <img
      src="/tyc-mark.png"
      alt="TYC"
      className={cn("object-contain object-center", className)}
      draggable={false}
    />
  );
}

export function LogoLockup({
  collapsed,
  className,
}: {
  collapsed?: boolean;
  className?: string;
}) {
  if (collapsed) {
    return <LogoGlyph className={cn("h-8 w-8", className)} />;
  }
  return (
    <div className={cn("flex min-w-0 items-center gap-2", className)}>
      <LogoMark className="h-8 w-[4.5rem]" />
      <div className="min-w-0 leading-tight">
        <div className="text-sm font-semibold tracking-tight">AI</div>
        <div className="text-[10px] tracking-wide text-mist uppercase">Amplified</div>
      </div>
    </div>
  );
}

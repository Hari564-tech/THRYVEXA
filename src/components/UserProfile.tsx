import { Link } from "@tanstack/react-router";
import { LogIn, LogOut } from "lucide-react";
import { authEnabled, signOut } from "@/lib/auth/client";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { findModel } from "@/lib/models";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";

function initialsFor(name?: string | null, email?: string | null) {
  const src = (name || email || "TY").trim();
  const parts = src.split(/\s+/);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

export function UserProfile({ collapsed }: { collapsed?: boolean }) {
  const setSettingsOpen = useTYC((s) => s.setSettingsOpen);
  const model = useTYC((s) => s.model);
  const { user, isPending } = useCurrentUserState();

  if (authEnabled && !isPending && !user) {
    return (
      <Link
        to="/login"
        className={cn(
          "flex h-9 w-full items-center gap-2.5 rounded-lg border border-line bg-void px-2.5 text-xs font-medium text-ink hover:bg-raised",
          collapsed && "justify-center px-0",
        )}
        title="Sign in to NEXUS IDE"
      >
        <LogIn className="size-4 shrink-0 text-accent" />
        {!collapsed && <span>Sign in / Account</span>}
      </Link>
    );
  }

  const label = user?.displayName || user?.primaryEmail || "TYC Member";
  const badge = initialsFor(user?.displayName, user?.primaryEmail);

  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => setSettingsOpen(true)}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-raised",
          collapsed && "justify-center px-0",
        )}
      >
        <div className="grid size-8 shrink-0 place-items-center rounded-full bg-raised text-[11px] font-semibold text-ink">
          {badge}
        </div>
        {!collapsed && (
          <div className="min-w-0 flex-1 text-left">
            <div className="truncate text-sm font-medium">{label}</div>
            <div className="truncate text-xs text-mist">
              {user?.primaryEmail && !user.isDevFallback ? user.primaryEmail : findModel(model).name}
            </div>
          </div>
        )}
      </button>
      {authEnabled && user && !user.isDevFallback && !collapsed ? (
        <button
          type="button"
          onClick={() => void signOut("/").catch(() => {})}
          aria-label="Sign out"
          title="Sign out"
          className="grid size-8 shrink-0 place-items-center rounded-lg text-mist hover:bg-raised hover:text-ink"
        >
          <LogOut className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { FirebaseAuthCard } from "@/components/auth/FirebaseAuthCard";
import { LogoGlyph } from "@/components/Logo";
import { authEnabled } from "@/lib/auth/client";
import { useCurrentUserState } from "@/lib/auth/use-current-user";

export const Route = createFileRoute("/login")({ component: LoginPage });

function LoginPage() {
  const navigate = useNavigate();
  const { user, isPending } = useCurrentUserState();

  return (
    <main className="grid min-h-dvh place-items-center bg-void px-4 py-10 text-ink">
      <div className="w-full max-w-md space-y-5 rounded-xl border border-line bg-panel p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <LogoGlyph className="size-8 shrink-0" />
            <div>
              <h1
                className="text-base font-bold tracking-[0.12em] text-ink uppercase"
                style={{ fontFamily: "var(--font-display)" }}
              >
                THRYVEXA
              </h1>
              <p className="text-xs text-mist">
                Build Beyond Limits. · Powered by Traya Yukti Core
              </p>
            </div>
          </div>
          <Link
            to="/"
            className="inline-flex h-8 items-center gap-1 rounded-md border border-line bg-void px-2.5 text-xs text-mist hover:bg-raised hover:text-ink"
          >
            <ArrowLeft className="size-3.5" />
            IDE
          </Link>
        </div>

        {!authEnabled ? (
          <div className="rounded-lg border border-line bg-void p-4 text-xs text-mist">
            Authentication is disabled in this environment (`VITE_AUTH_ENABLED=false`).
          </div>
        ) : !isPending && user && !user.isDevFallback ? (
          <div className="space-y-3 rounded-lg border border-ok/30 bg-ok/5 p-4 text-xs text-ink">
            <div className="flex items-center gap-2 font-medium text-ok">
              <ShieldCheck className="size-4" />
              Signed in as {user.displayName || user.primaryEmail || user.id}
            </div>
            <p className="text-mist">{user.primaryEmail}</p>
            <Link
              to="/"
              className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-accent px-4 text-xs font-medium text-accent-fg hover:opacity-90"
            >
              Return to THRYVEXA Workspace
            </Link>
          </div>
        ) : (
          <FirebaseAuthCard
            onAuthenticated={() => {
              void navigate({ to: "/" });
            }}
          />
        )}
      </div>
    </main>
  );
}

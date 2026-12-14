import { useEffect, useState } from "react";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, KeyRound, Lock, ShieldCheck, UserPlus } from "lucide-react";
import { GROK_PROVIDERS, authClient, authEnabled, signIn } from "@/lib/auth/client";
import { DIRECT_OAUTH_PROVIDERS, type DirectOAuthProviderId } from "@/lib/auth/providers";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { LogoGlyph } from "@/components/Logo";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/login")({ component: LoginPage });

function LoginPage() {
  const navigate = useNavigate();
  const { user, isPending } = useCurrentUserState();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [directProviders, setDirectProviders] = useState<{ google: boolean; github: boolean }>({
    google: false,
    github: false,
  });

  useEffect(() => {
    let active = true;
    void fetch("/api/health")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { authProviders?: { google?: boolean; github?: boolean } } | null) => {
        if (!active || !data?.authProviders) return;
        setDirectProviders({
          google: Boolean(data.authProviders.google),
          github: Boolean(data.authProviders.github),
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const enabledDirectProviders = DIRECT_OAUTH_PROVIDERS.filter(
    (item) => directProviders[item.provider],
  );

  const handleDirectSocial = async (provider: DirectOAuthProviderId) => {
    setError(null);
    try {
      const res = await authClient.signIn.social({
        provider,
        callbackURL: "/",
      });
      if (res?.error) {
        setError(res.error.message ?? `Failed to sign in with ${provider}.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to sign in with ${provider}.`);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      setError("Enter a valid email address.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }

    setSubmitting(true);
    try {
      if (mode === "signup") {
        const cleanName = name.trim() || cleanEmail.split("@")[0] || "Developer";
        const res = await authClient.signUp.email({
          email: cleanEmail,
          password,
          name: cleanName,
          callbackURL: "/",
        });
        if (res.error) {
          setError(res.error.message ?? "Registration failed.");
          return;
        }
      } else {
        const res = await authClient.signIn.email({
          email: cleanEmail,
          password,
          callbackURL: "/",
        });
        if (res.error) {
          setError(res.error.message ?? "Invalid email or password.");
          return;
        }
      }
      await navigate({ to: "/" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setSubmitting(false);
    }
  };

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
          <>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-void p-1">
              <button
                type="button"
                onClick={() => {
                  setMode("signin");
                  setError(null);
                }}
                className={cn(
                  "flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium",
                  mode === "signin" ? "bg-raised text-ink" : "text-mist hover:text-ink",
                )}
              >
                <KeyRound className="size-3.5" />
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("signup");
                  setError(null);
                }}
                className={cn(
                  "flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium",
                  mode === "signup" ? "bg-raised text-ink" : "text-mist hover:text-ink",
                )}
              >
                <UserPlus className="size-3.5" />
                Create Account
              </button>
            </div>

            {error ? (
              <div
                role="alert"
                className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
              >
                {error}
              </div>
            ) : null}

            <form className="space-y-3" onSubmit={(e) => void handleSubmit(e)}>
              {mode === "signup" ? (
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-mist">Display name</span>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ada Lovelace"
                    maxLength={80}
                    autoComplete="name"
                    className="h-10 w-full rounded-lg border border-line bg-void px-3 text-sm text-ink outline-none placeholder:text-dim focus:border-accent"
                  />
                </label>
              ) : null}

              <label className="block space-y-1">
                <span className="text-xs font-medium text-mist">Email</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="developer@example.com"
                  autoComplete="email"
                  className="h-10 w-full rounded-lg border border-line bg-void px-3 text-sm text-ink outline-none placeholder:text-dim focus:border-accent"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-mist">Password</span>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                  className="h-10 w-full rounded-lg border border-line bg-void px-3 text-sm text-ink outline-none placeholder:text-dim focus:border-accent"
                />
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-accent-fg hover:opacity-90 disabled:opacity-50"
              >
                <Lock className="size-4" />
                {submitting
                  ? mode === "signup"
                    ? "Creating account..."
                    : "Signing in..."
                  : mode === "signup"
                    ? "Create THRYVEXA Account"
                    : "Sign In"}
              </button>
            </form>

            {enabledDirectProviders.length > 0 ? (
              <div className="space-y-2 pt-1">
                <div className="relative py-1">
                  <div className="absolute inset-0 flex items-center" aria-hidden>
                    <span className="w-full border-t border-line" />
                  </div>
                  <div className="relative flex justify-center text-[10px] tracking-wider text-dim uppercase">
                    <span className="bg-panel px-2">Direct OAuth Sign-In</span>
                  </div>
                </div>
                <div className={cn("grid gap-2", enabledDirectProviders.length > 1 ? "grid-cols-2" : "grid-cols-1")}>
                  {enabledDirectProviders.map((p) => (
                    <button
                      key={p.provider}
                      type="button"
                      onClick={() => void handleDirectSocial(p.provider)}
                      className="inline-flex h-9 items-center justify-center rounded-lg border border-line bg-void px-3 text-xs font-medium text-ink hover:bg-raised"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="relative py-1">
              <div className="absolute inset-0 flex items-center" aria-hidden>
                <span className="w-full border-t border-line" />
              </div>
              <div className="relative flex justify-center text-[10px] tracking-wider text-dim uppercase">
                <span className="bg-panel px-2">Or federate via provider</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {GROK_PROVIDERS.map((p) => (
                <button
                  key={p.providerId}
                  type="button"
                  onClick={() => void signIn(p.providerId, { callbackURL: "/" })}
                  className="inline-flex h-9 items-center justify-center rounded-lg border border-line bg-void px-3 text-xs font-medium text-ink hover:bg-raised"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </main>
  );
}

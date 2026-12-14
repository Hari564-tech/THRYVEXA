import { useEffect, useState } from "react";
import { KeyRound, Lock, ShieldCheck, UserPlus } from "lucide-react";
import { GROK_PROVIDERS, authClient, signIn } from "@/lib/auth/client";
import { DIRECT_OAUTH_PROVIDERS, type DirectOAuthProviderId } from "@/lib/auth/providers";
import { ThryvexaLogo } from "@/components/Logo";
import { cn } from "@/lib/utils";

export function WorkspaceAuthGate({ onAuthenticated }: { onAuthenticated?: () => void }) {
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
      if (onAuthenticated) {
        onAuthenticated();
      } else {
        window.location.reload();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="grid min-h-dvh place-items-center bg-void px-4 py-10 text-ink">
      <div className="tvx-dialog-enter w-full max-w-md space-y-5 rounded-xl border border-line bg-panel p-6 shadow-2xl">
        <div className="flex flex-col items-center text-center">
          <ThryvexaLogo variant="full" />
          <p className="mt-3 text-xs text-mist">
            Sign in or create a local workstation account to unlock your project files, 15 autonomous agents, and terminal runner.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-line bg-void p-1">
          <button
            type="button"
            onClick={() => {
              setMode("signin");
              setError(null);
            }}
            className={cn(
              "h-8 rounded-md text-xs font-medium",
              mode === "signin" ? "bg-raised text-ink" : "text-mist hover:text-ink",
            )}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("signup");
              setError(null);
            }}
            className={cn(
              "h-8 rounded-md text-xs font-medium",
              mode === "signup" ? "bg-raised text-ink" : "text-mist hover:text-ink",
            )}
          >
            Create Account
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          {mode === "signup" ? (
            <label className="block space-y-1 text-xs text-mist">
              <span>Full Name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Developer Name"
                className="h-9 w-full rounded-md border border-line bg-void px-3 text-xs text-ink outline-none focus:border-accent"
              />
            </label>
          ) : null}

          <label className="block space-y-1 text-xs text-mist">
            <span>Email Address</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="developer@example.com"
              className="h-9 w-full rounded-md border border-line bg-void px-3 text-xs text-ink outline-none focus:border-accent"
            />
          </label>

          <label className="block space-y-1 text-xs text-mist">
            <span>Password (8+ characters)</span>
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="h-9 w-full rounded-md border border-line bg-void px-3 text-xs text-ink outline-none focus:border-accent"
            />
          </label>

          {error ? (
            <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
              {error}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="tvx-interactive inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-accent px-4 text-xs font-semibold text-accent-fg disabled:opacity-50"
          >
            {mode === "signup" ? <UserPlus className="size-3.5" /> : <KeyRound className="size-3.5" />}
            {submitting
              ? "Authenticating..."
              : mode === "signup"
                ? "Create Account & Enter Workspace"
                : "Sign In to THRYVEXA"}
          </button>
        </form>

        <div className="space-y-2 border-t border-line pt-3">
          {enabledDirectProviders.length > 0 ? (
            <div className={cn("grid gap-2", enabledDirectProviders.length > 1 ? "grid-cols-2" : "grid-cols-1")}>
              {enabledDirectProviders.map((p) => (
                <button
                  key={p.provider}
                  type="button"
                  onClick={() => void handleDirectSocial(p.provider)}
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-line bg-void px-3 text-xs font-medium text-ink hover:bg-raised"
                >
                  <Lock className="size-3" />
                  {p.label}
                </button>
              ))}
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2">
            {GROK_PROVIDERS.map((p) => (
              <button
                key={p.providerId}
                type="button"
                onClick={() => void signIn(p.providerId, { callbackURL: "/" })}
                className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-line bg-void px-3 text-xs text-mist hover:bg-raised hover:text-ink"
              >
                <Lock className="size-3" />
                {p.label}
              </button>
            ))}
          </div>
          <p className="flex items-center justify-center gap-1.5 text-[11px] text-dim">
            <ShieldCheck className="size-3.5 text-ok" />
            Protected routes &amp; project isolation enforced on all APIs.
          </p>
        </div>
      </div>
    </main>
  );
}

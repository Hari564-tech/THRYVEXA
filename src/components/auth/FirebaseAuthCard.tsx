import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Flame,
  KeyRound,
  Lock,
  Settings2,
  ShieldCheck,
  UserPlus,
} from "lucide-react";
import { GROK_PROVIDERS, authClient, signIn } from "@/lib/auth/client";
import {
  firebaseSaveRuntimeConfig,
  firebaseSendPasswordReset,
  firebaseSignInWithEmail,
  firebaseSignInWithGitHub,
  firebaseSignInWithGoogle,
  firebaseSignUpWithEmail,
  formatFirebaseAuthError,
  initFirebaseClientSession,
  parseFirebaseConfigSnippet,
  useFirebaseAuthStore,
} from "@/lib/auth/firebase-browser";
import { DIRECT_OAUTH_PROVIDERS, type DirectOAuthProviderId } from "@/lib/auth/providers";
import { cn } from "@/lib/utils";

function isGrokSandboxHost(): boolean {
  return (
    typeof window !== "undefined" && window.location.hostname.endsWith(".grok-sandbox.com")
  );
}

export function FirebaseAuthCard({ onAuthenticated }: { onAuthenticated: () => void }) {
  const fbConfigured = useFirebaseAuthStore((s) => s.configured);
  const fbConfig = useFirebaseAuthStore((s) => s.config);
  const fbInitialized = useFirebaseAuthStore((s) => s.initialized);

  const [authBackend, setAuthBackend] = useState<"firebase" | "local">("firebase");
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Runtime Firebase config editor
  const [showConfigEditor, setShowConfigEditor] = useState(false);
  const [snippet, setSnippet] = useState("");
  const [cfgApiKey, setCfgApiKey] = useState("");
  const [cfgAuthDomain, setCfgAuthDomain] = useState("");
  const [cfgProjectId, setCfgProjectId] = useState("");
  const [cfgAppId, setCfgAppId] = useState("");
  const [cfgEmulatorHost, setCfgEmulatorHost] = useState("");
  const [savingCfg, setSavingCfg] = useState(false);

  const [directProviders, setDirectProviders] = useState<{ google: boolean; github: boolean }>({
    google: false,
    github: false,
  });

  useEffect(() => {
    if (!fbInitialized) {
      void initFirebaseClientSession();
    }
  }, [fbInitialized]);

  useEffect(() => {
    if (fbConfig) {
      setCfgApiKey(fbConfig.apiKey);
      setCfgAuthDomain(fbConfig.authDomain);
      setCfgProjectId(fbConfig.projectId);
      setCfgAppId(fbConfig.appId);
      setCfgEmulatorHost(fbConfig.authEmulatorHost ?? "");
    }
  }, [fbConfig]);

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
  const showGrokButtons = isGrokSandboxHost();
  const usingFirebase = authBackend === "firebase" && fbConfigured;

  const handleDirectSocial = async (provider: DirectOAuthProviderId) => {
    setError(null);
    setNotice(null);
    try {
      const res = await authClient.signIn.social({ provider, callbackURL: "/" });
      if (res?.error) setError(res.error.message ?? `Failed to sign in with ${provider}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to sign in with ${provider}.`);
    }
  };

  const handleFirebaseSocial = async (provider: "google" | "github") => {
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      if (provider === "google") await firebaseSignInWithGoogle();
      else await firebaseSignInWithGitHub();
      onAuthenticated();
    } catch (err) {
      setError(formatFirebaseAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotPassword = async () => {
    setError(null);
    setNotice(null);
    const cleanEmail = email.trim();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      setError("Enter your email address above first, then click Forgot password.");
      return;
    }
    setSubmitting(true);
    try {
      await firebaseSendPasswordReset(cleanEmail);
      setNotice(`Password reset link sent to ${cleanEmail}. Check your inbox.`);
    } catch (err) {
      setError(formatFirebaseAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      setError("Enter a valid email address.");
      return;
    }
    if (password.length < (usingFirebase ? 6 : 8)) {
      setError(
        usingFirebase
          ? "Password must be at least 6 characters."
          : "Password must be at least 8 characters.",
      );
      return;
    }

    setSubmitting(true);
    try {
      if (usingFirebase) {
        if (mode === "signup") {
          const cleanName = name.trim() || cleanEmail.split("@")[0] || "Developer";
          await firebaseSignUpWithEmail(cleanEmail, password, cleanName);
        } else {
          await firebaseSignInWithEmail(cleanEmail, password);
        }
        onAuthenticated();
        return;
      }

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
      onAuthenticated();
    } catch (err) {
      setError(
        usingFirebase
          ? formatFirebaseAuthError(err)
          : err instanceof Error
            ? err.message
            : "Authentication failed.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSnippetChange = (raw: string) => {
    setSnippet(raw);
    const parsed = parseFirebaseConfigSnippet(raw);
    if (parsed) {
      setCfgApiKey(parsed.apiKey);
      setCfgAuthDomain(parsed.authDomain);
      setCfgProjectId(parsed.projectId);
      setCfgAppId(parsed.appId);
      if (parsed.authEmulatorHost) setCfgEmulatorHost(parsed.authEmulatorHost);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const fromSnippet = snippet.trim() ? parseFirebaseConfigSnippet(snippet) : null;
    const payload = {
      apiKey: cfgApiKey.trim() || fromSnippet?.apiKey || "",
      authDomain: cfgAuthDomain.trim() || fromSnippet?.authDomain || "",
      projectId: cfgProjectId.trim() || fromSnippet?.projectId || "",
      appId: cfgAppId.trim() || fromSnippet?.appId || "",
      storageBucket: fromSnippet?.storageBucket,
      messagingSenderId: fromSnippet?.messagingSenderId,
      authEmulatorHost: cfgEmulatorHost.trim() || fromSnippet?.authEmulatorHost || undefined,
    };
    if (!payload.apiKey || !payload.authDomain || !payload.projectId || !payload.appId) {
      setError("Paste a complete firebaseConfig snippet or fill apiKey, authDomain, projectId, and appId.");
      return;
    }
    setSavingCfg(true);
    try {
      const saved = await firebaseSaveRuntimeConfig(payload);
      setShowConfigEditor(false);
      setAuthBackend("firebase");
      setSnippet("");
      setNotice(`Firebase Auth connected to project "${saved.projectId}". You can now sign in with Email, Google, or GitHub.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save Firebase config.");
    } finally {
      setSavingCfg(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Backend switcher & Firebase status bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-void px-2.5 py-2">
        <div className="flex items-center gap-1.5 text-xs">
          <Flame className={cn("size-3.5 shrink-0", fbConfigured ? "text-amber" : "text-dim")} />
          {fbConfigured && fbConfig ? (
            <span className="truncate font-mono text-[11px] text-ink">
              Firebase: <span className="text-ok">{fbConfig.projectId}</span>
            </span>
          ) : (
            <span className="text-[11px] text-mist">Firebase Auth ready to connect</span>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            setShowConfigEditor((prev) => !prev);
            setError(null);
            setNotice(null);
          }}
          className="inline-flex h-6 items-center gap-1 rounded border border-line bg-panel px-2 text-[10px] font-medium text-mist hover:bg-raised hover:text-ink"
        >
          <Settings2 className="size-3" />
          {fbConfigured ? "Edit Config" : "Connect Firebase Auth"}
        </button>
      </div>

      {/* Collapsible runtime Firebase config setup */}
      {showConfigEditor ? (
        <form
          onSubmit={(e) => void handleSaveConfig(e)}
          className="space-y-2.5 rounded-lg border border-accent/35 bg-void p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink">Firebase Web App Config</span>
            <span className="text-[10px] text-dim">Firebase Console → Project Settings → Web App</span>
          </div>
          <textarea
            rows={3}
            value={snippet}
            onChange={(e) => handleSnippetChange(e.target.value)}
            placeholder='Paste const firebaseConfig = { apiKey: "...", authDomain: "...", projectId: "...", appId: "..." };'
            className="w-full resize-y rounded-md border border-line bg-panel p-2 font-mono text-[11px] text-ink outline-none placeholder:text-dim focus:border-accent"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={cfgApiKey}
              onChange={(e) => setCfgApiKey(e.target.value)}
              placeholder="apiKey"
              className="h-8 rounded-md border border-line bg-panel px-2.5 font-mono text-[11px] text-ink outline-none placeholder:text-dim focus:border-accent"
            />
            <input
              type="text"
              value={cfgAuthDomain}
              onChange={(e) => setCfgAuthDomain(e.target.value)}
              placeholder="project.firebaseapp.com"
              className="h-8 rounded-md border border-line bg-panel px-2.5 font-mono text-[11px] text-ink outline-none placeholder:text-dim focus:border-accent"
            />
            <input
              type="text"
              value={cfgProjectId}
              onChange={(e) => setCfgProjectId(e.target.value)}
              placeholder="projectId"
              className="h-8 rounded-md border border-line bg-panel px-2.5 font-mono text-[11px] text-ink outline-none placeholder:text-dim focus:border-accent"
            />
            <input
              type="text"
              value={cfgAppId}
              onChange={(e) => setCfgAppId(e.target.value)}
              placeholder="1:123:web:abc"
              className="h-8 rounded-md border border-line bg-panel px-2.5 font-mono text-[11px] text-ink outline-none placeholder:text-dim focus:border-accent"
            />
          </div>
          <input
            type="text"
            value={cfgEmulatorHost}
            onChange={(e) => setCfgEmulatorHost(e.target.value)}
            placeholder="Optional Auth Emulator host (e.g. 127.0.0.1:9099)"
            className="h-8 w-full rounded-md border border-line bg-panel px-2.5 font-mono text-[11px] text-ink outline-none placeholder:text-dim focus:border-accent"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowConfigEditor(false)}
              className="h-8 rounded-md border border-line px-3 text-xs text-mist hover:bg-raised hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingCfg}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-xs font-semibold text-accent-fg hover:opacity-90 disabled:opacity-50"
            >
              {savingCfg ? "Saving..." : "Save & Enable Firebase Auth"}
            </button>
          </div>
        </form>
      ) : null}

      {/* Auth provider tabs when Firebase is active */}
      {fbConfigured ? (
        <div className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-void p-1">
          <button
            type="button"
            onClick={() => {
              setAuthBackend("firebase");
              setError(null);
            }}
            className={cn(
              "flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium",
              authBackend === "firebase" ? "bg-raised text-ink" : "text-mist hover:text-ink",
            )}
          >
            <Flame className="size-3.5 text-amber" />
            Firebase Auth
          </button>
          <button
            type="button"
            onClick={() => {
              setAuthBackend("local");
              setError(null);
            }}
            className={cn(
              "flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium",
              authBackend === "local" ? "bg-raised text-ink" : "text-mist hover:text-ink",
            )}
          >
            <ShieldCheck className="size-3.5" />
            Local Account
          </button>
        </div>
      ) : null}

      {/* Sign In / Create Account tabs */}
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

      {notice ? (
        <div className="flex items-start gap-2 rounded-lg border border-ok/35 bg-ok/10 px-3 py-2 text-xs text-ok">
          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
          <span>{notice}</span>
        </div>
      ) : null}

      {/* Social sign-in buttons (Firebase Google & GitHub) */}
      {usingFirebase ? (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleFirebaseSocial("google")}
              className="tvx-interactive inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-line bg-void px-3 text-xs font-medium text-ink hover:bg-raised disabled:opacity-50"
            >
              Google
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleFirebaseSocial("github")}
              className="tvx-interactive inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-line bg-void px-3 text-xs font-medium text-ink hover:bg-raised disabled:opacity-50"
            >
              GitHub
            </button>
          </div>
          <div className="relative py-0.5">
            <div className="absolute inset-0 flex items-center" aria-hidden>
              <span className="w-full border-t border-line" />
            </div>
            <div className="relative flex justify-center text-[10px] tracking-wider text-dim uppercase">
              <span className="bg-panel px-2">Or with email</span>
            </div>
          </div>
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
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-mist">Password</span>
            {usingFirebase && mode === "signin" ? (
              <button
                type="button"
                onClick={() => void handleForgotPassword()}
                className="text-[11px] text-accent hover:underline"
              >
                Forgot password?
              </button>
            ) : null}
          </div>
          <input
            type="password"
            required
            minLength={usingFirebase ? 6 : 8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={usingFirebase ? "At least 6 characters" : "At least 8 characters"}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            className="h-10 w-full rounded-lg border border-line bg-void px-3 text-sm text-ink outline-none placeholder:text-dim focus:border-accent"
          />
        </label>

        <button
          type="submit"
          disabled={submitting}
          className="tvx-interactive inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-accent-fg hover:opacity-90 disabled:opacity-50"
        >
          <Lock className="size-4" />
          {submitting
            ? mode === "signup"
              ? "Creating account..."
              : "Signing in..."
            : mode === "signup"
              ? usingFirebase
                ? "Create Firebase Account"
                : "Create Local Account"
              : usingFirebase
                ? "Sign In with Firebase"
                : "Sign In (Local Account)"}
        </button>
      </form>

      {enabledDirectProviders.length > 0 ? (
        <div className="space-y-2 border-t border-line pt-3">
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

      {showGrokButtons ? (
        <div className="grid grid-cols-2 gap-2 border-t border-line pt-3">
          {GROK_PROVIDERS.map((p) => (
            <button
              key={p.providerId}
              type="button"
              onClick={() => void signIn(p.providerId, { callbackURL: "/" })}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-line bg-void px-3 text-xs text-mist hover:bg-raised hover:text-ink"
            >
              <Lock className="size-3" />
              {p.label}
            </button>
          ))}
        </div>
      ) : null}

      <p className="flex items-center justify-center gap-1.5 text-[11px] text-dim">
        <ShieldCheck className="size-3.5 text-ok" />
        Protected routes, HttpOnly sessions &amp; project isolation enforced.
      </p>
    </div>
  );
}

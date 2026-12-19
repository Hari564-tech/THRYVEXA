import { create } from "zustand";
import type { FirebaseWebConfig } from "./firebase.server";

export interface FirebaseClientUser {
  id: string;
  uid: string;
  email: string | null;
  name: string | null;
  picture: string | null;
  provider: "firebase";
}

interface FirebaseAuthState {
  initialized: boolean;
  isPending: boolean;
  configured: boolean;
  source: "env" | "db" | "none";
  config: FirebaseWebConfig | null;
  user: FirebaseClientUser | null;
  error: string | null;
}

export const useFirebaseAuthStore = create<FirebaseAuthState>(() => ({
  initialized: false,
  isPending: true,
  configured: false,
  source: "none",
  config: null,
  user: null,
  error: null,
}));

export function parseFirebaseConfigSnippet(raw: string): FirebaseWebConfig | null {
  const input = raw.trim();
  if (!input) return null;

  const extractStringField = (key: string): string | undefined => {
    const regex = new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']+)["']`);
    const match = regex.exec(input);
    return match?.[1]?.trim() || undefined;
  };

  // Try strict JSON first
  try {
    const parsed = JSON.parse(input) as Record<string, unknown>;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.apiKey === "string" &&
      typeof parsed.authDomain === "string" &&
      typeof parsed.projectId === "string" &&
      typeof parsed.appId === "string"
    ) {
      return {
        apiKey: parsed.apiKey.trim(),
        authDomain: parsed.authDomain.trim(),
        projectId: parsed.projectId.trim(),
        appId: parsed.appId.trim(),
        storageBucket:
          typeof parsed.storageBucket === "string" && parsed.storageBucket.trim()
            ? parsed.storageBucket.trim()
            : undefined,
        messagingSenderId:
          typeof parsed.messagingSenderId === "string" && parsed.messagingSenderId.trim()
            ? parsed.messagingSenderId.trim()
            : undefined,
        authEmulatorHost:
          typeof parsed.authEmulatorHost === "string" && parsed.authEmulatorHost.trim()
            ? parsed.authEmulatorHost.trim()
            : undefined,
      };
    }
  } catch {
    /* fall through to JS object literal extraction */
  }

  const apiKey = extractStringField("apiKey");
  const authDomain = extractStringField("authDomain");
  const projectId = extractStringField("projectId");
  const appId = extractStringField("appId");
  if (!apiKey || !authDomain || !projectId || !appId) return null;

  return {
    apiKey,
    authDomain,
    projectId,
    appId,
    storageBucket: extractStringField("storageBucket"),
    messagingSenderId: extractStringField("messagingSenderId"),
    authEmulatorHost: extractStringField("authEmulatorHost"),
  };
}

export function formatFirebaseAuthError(err: unknown): string {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  switch (code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Invalid email or password.";
    case "auth/email-already-in-use":
      return "An account with this email already exists in Firebase.";
    case "auth/weak-password":
      return "Password is too weak. Use at least 6–8 characters.";
    case "auth/invalid-email":
      return "Enter a valid email address.";
    case "auth/too-many-requests":
      return "Too many attempts. Please wait a moment and try again.";
    case "auth/popup-closed-by-user":
      return "Sign-in popup was closed before completing.";
    case "auth/popup-blocked":
      return "Browser blocked the sign-in popup. Allow popups for localhost and retry.";
    case "auth/unauthorized-domain":
      return "Domain not authorized. Add localhost (without port) to Firebase Console → Authentication → Settings → Authorized domains.";
    case "auth/operation-not-allowed":
      return "This sign-in provider is not enabled yet in Firebase Console → Authentication → Sign-in method.";
    case "auth/account-exists-with-different-credential":
      return "An account already exists with this email under a different sign-in provider.";
    case "auth/configuration-not-found":
      return "Firebase Authentication is not enabled yet for this project. Enable it in the Firebase Console.";
    default:
      if (err instanceof Error && err.message.trim()) return err.message;
      return "Firebase authentication failed.";
  }
}

let activeUnsubscribe: (() => void) | null = null;
let emulatorConnectedForApp: string | null = null;
let initInFlight: Promise<void> | null = null;

async function getFirebaseAuthInstance(config: FirebaseWebConfig) {
  const [appMod, authMod] = await Promise.all([import("firebase/app"), import("firebase/auth")]);
  const appName = `thryvexa-${config.projectId}`;
  const existing = appMod.getApps().find((a) => a.name === appName);
  const app = existing ?? appMod.initializeApp(config, appName);
  const auth = authMod.getAuth(app);
  if (config.authEmulatorHost?.trim() && emulatorConnectedForApp !== appName) {
    const rawHost = config.authEmulatorHost.trim();
    const url = rawHost.startsWith("http") ? rawHost : `http://${rawHost}`;
    try {
      authMod.connectAuthEmulator(auth, url, { disableWarnings: true });
      emulatorConnectedForApp = appName;
    } catch {
      /* already connected */
    }
  }
  return { auth, authMod };
}

async function exchangeIdTokenForSession(idToken: string): Promise<FirebaseClientUser> {
  const res = await fetch("/api/auth/firebase", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "session", idToken }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    user?: FirebaseClientUser;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.user) {
    throw new Error(data.error || "Failed to establish THRYVEXA session from Firebase token.");
  }
  useFirebaseAuthStore.setState({ user: data.user, error: null, isPending: false });
  return data.user;
}

async function attachAuthListener(config: FirebaseWebConfig): Promise<void> {
  if (typeof window === "undefined") return;
  if (activeUnsubscribe) {
    activeUnsubscribe();
    activeUnsubscribe = null;
  }
  const { auth, authMod } = await getFirebaseAuthInstance(config);
  activeUnsubscribe = authMod.onIdTokenChanged(auth, (fbUser) => {
    if (!fbUser) return;
    void fbUser
      .getIdToken()
      .then((idToken) => exchangeIdTokenForSession(idToken))
      .catch(() => {
        /* token refresh will retry on next user interaction */
      });
  });
}

function readBuildTimeFirebaseConfig(): FirebaseWebConfig | null {
  const apiKey = (import.meta.env.VITE_FIREBASE_API_KEY as string | undefined)?.trim();
  const authDomain = (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined)?.trim();
  const projectId = (import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined)?.trim();
  const appId = (import.meta.env.VITE_FIREBASE_APP_ID as string | undefined)?.trim();
  if (!apiKey || !authDomain || !projectId || !appId) return null;
  return {
    apiKey,
    authDomain,
    projectId,
    appId,
    storageBucket: (import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined)?.trim() || undefined,
    messagingSenderId:
      (import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined)?.trim() || undefined,
    authEmulatorHost:
      (import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST as string | undefined)?.trim() || undefined,
  };
}

export async function initFirebaseClientSession(force = false): Promise<void> {
  if (typeof window === "undefined") return;
  if (!force && initInFlight) return initInFlight;

  initInFlight = (async () => {
    try {
      const res = await fetch("/api/auth/firebase");
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        configured?: boolean;
        source?: "env" | "db" | "none";
        config?: FirebaseWebConfig | null;
        user?: FirebaseClientUser | null;
      };
      const fallbackEnv = readBuildTimeFirebaseConfig();
      const effectiveConfig = data.config ?? fallbackEnv;
      const effectiveSource = data.config ? (data.source ?? "db") : fallbackEnv ? "env" : "none";

      useFirebaseAuthStore.setState({
        initialized: true,
        isPending: false,
        configured: Boolean(effectiveConfig),
        source: effectiveSource,
        config: effectiveConfig,
        user: data.user ?? null,
        error: null,
      });

      if (effectiveConfig) {
        await attachAuthListener(effectiveConfig).catch(() => {
          /* SDK init errors surface when user triggers sign-in */
        });
      }
    } catch {
      const fallbackEnv = readBuildTimeFirebaseConfig();
      useFirebaseAuthStore.setState({
        initialized: true,
        isPending: false,
        configured: Boolean(fallbackEnv),
        source: fallbackEnv ? "env" : "none",
        config: fallbackEnv,
        error: null,
      });
    } finally {
      initInFlight = null;
    }
  })();

  return initInFlight;
}

function requireActiveConfig(): FirebaseWebConfig {
  const cfg = useFirebaseAuthStore.getState().config ?? readBuildTimeFirebaseConfig();
  if (!cfg) {
    throw new Error("Firebase Authentication is not configured yet. Paste your firebaseConfig first.");
  }
  return cfg;
}

export async function firebaseSignInWithEmail(
  email: string,
  password: string,
): Promise<FirebaseClientUser> {
  const cfg = requireActiveConfig();
  const { auth, authMod } = await getFirebaseAuthInstance(cfg);
  const cred = await authMod.signInWithEmailAndPassword(auth, email.trim(), password);
  const idToken = await cred.user.getIdToken(true);
  return exchangeIdTokenForSession(idToken);
}

export async function firebaseSignUpWithEmail(
  email: string,
  password: string,
  displayName?: string,
): Promise<FirebaseClientUser> {
  const cfg = requireActiveConfig();
  const { auth, authMod } = await getFirebaseAuthInstance(cfg);
  const cred = await authMod.createUserWithEmailAndPassword(auth, email.trim(), password);
  if (displayName?.trim()) {
    await authMod.updateProfile(cred.user, { displayName: displayName.trim() }).catch(() => {});
  }
  const idToken = await cred.user.getIdToken(true);
  return exchangeIdTokenForSession(idToken);
}

export async function firebaseSignInWithGoogle(): Promise<FirebaseClientUser> {
  const cfg = requireActiveConfig();
  const { auth, authMod } = await getFirebaseAuthInstance(cfg);
  const provider = new authMod.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const cred = await authMod.signInWithPopup(auth, provider);
  const idToken = await cred.user.getIdToken(true);
  return exchangeIdTokenForSession(idToken);
}

export async function firebaseSignInWithGitHub(): Promise<FirebaseClientUser> {
  const cfg = requireActiveConfig();
  const { auth, authMod } = await getFirebaseAuthInstance(cfg);
  const provider = new authMod.GithubAuthProvider();
  const cred = await authMod.signInWithPopup(auth, provider);
  const idToken = await cred.user.getIdToken(true);
  return exchangeIdTokenForSession(idToken);
}

export async function firebaseSendPasswordReset(email: string): Promise<void> {
  const cfg = requireActiveConfig();
  const { auth, authMod } = await getFirebaseAuthInstance(cfg);
  await authMod.sendPasswordResetEmail(auth, email.trim());
}

export async function firebaseSaveRuntimeConfig(
  config: FirebaseWebConfig,
): Promise<FirebaseWebConfig> {
  const res = await fetch("/api/auth/firebase", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "configure", ...config }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    config?: FirebaseWebConfig;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.config) {
    throw new Error(data.error || "Failed to save Firebase configuration.");
  }
  useFirebaseAuthStore.setState({
    configured: true,
    source: "db",
    config: data.config,
    error: null,
  });
  await attachAuthListener(data.config).catch(() => {});
  return data.config;
}

export async function firebaseClearRuntimeConfig(): Promise<void> {
  const res = await fetch("/api/auth/firebase", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "clear_config" }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || "Failed to clear Firebase configuration.");
  }
  if (activeUnsubscribe) {
    activeUnsubscribe();
    activeUnsubscribe = null;
  }
  useFirebaseAuthStore.setState({
    configured: false,
    source: "none",
    config: null,
    error: null,
  });
}

export async function firebaseSignOut(): Promise<void> {
  const cfg = useFirebaseAuthStore.getState().config ?? readBuildTimeFirebaseConfig();
  if (cfg) {
    try {
      const { auth, authMod } = await getFirebaseAuthInstance(cfg);
      await authMod.signOut(auth);
    } catch {
      /* continue clearing server cookie regardless */
    }
  }
  await fetch("/api/auth/firebase", { method: "DELETE" }).catch(() => {});
  useFirebaseAuthStore.setState({ user: null, isPending: false });
}

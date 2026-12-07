let localEnvLoaded = false;

/**
 * In local Node runtimes, hydrate unset process.env keys from a local .env file
 * (never overrides explicit environment variables, never runs in browser/Vercel).
 */
export function ensureLocalEnvLoaded(): void {
  if (localEnvLoaded || typeof window !== "undefined") return;
  localEnvLoaded = true;
  if (typeof process === "undefined") return;
  if (process.env.VERCEL || process.env.GROK_PROJECT_ID) return;
  try {
    const loadEnv = (process as unknown as { loadEnvFile?: (path?: string) => void }).loadEnvFile;
    if (typeof loadEnv === "function") {
      const desktopUserData = process.env.NEXUS_USER_DATA_DIR?.trim();
      if (desktopUserData) {
        try {
          loadEnv(`${desktopUserData}/.env`);
        } catch {
          /* desktop .env is optional */
        }
      }
      loadEnv(".env");
    }
  } catch {
    /* .env is optional */
  }
}

export function env(key: string): string | undefined {
  ensureLocalEnvLoaded();
  const v = typeof process !== "undefined" ? process.env[key]?.trim() : undefined;
  return v || undefined;
}

/**
 * Workspace preview vs deployed app. The deployer writes GROK_PROJECT_ID on
 * every publish; the sandbox preview never has it. Single source of truth for
 * the split — gate audience, gate endpoints and connector-token semantics all
 * key off this predicate.
 */
export function isWorkspacePreview(): boolean {
  return !env("GROK_PROJECT_ID");
}

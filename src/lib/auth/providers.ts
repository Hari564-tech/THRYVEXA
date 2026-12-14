/**
 * The upstream identity providers this app offers for sign-in (via the broker
 * or direct Better Auth social OAuth).
 *
 * Source of truth for BOTH the server (`server.ts`) and the client (`client.ts` /
 * sign-in buttons). Kept in its own dependency-free module so the client can
 * import it without pulling the server-only Better Auth instance (and `pg`) into
 * the browser bundle.
 */
export type GrokProvider = {
  /** This app's local provider id; also the callback path segment. */
  providerId: string;
  /** Upstream hint the broker forwards to (Better Auth social id). */
  idp: string;
  /** Human label for the sign-in button. */
  label: string;
};

export const GROK_PROVIDERS: readonly GrokProvider[] = [
  { providerId: "grok-google", idp: "google", label: "Google" },
  { providerId: "grok-x", idp: "twitter", label: "X" },
];

export type DirectOAuthProviderId = "google" | "github";

export type DirectOAuthProvider = {
  /** Better Auth built-in social provider key. */
  provider: DirectOAuthProviderId;
  /** Human label for direct OAuth sign-in button. */
  label: string;
};

export const DIRECT_OAUTH_PROVIDERS: readonly DirectOAuthProvider[] = [
  { provider: "google", label: "Continue with Google" },
  { provider: "github", label: "Continue with GitHub" },
];

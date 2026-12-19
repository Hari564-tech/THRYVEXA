import { resolveFirebaseSessionFromRequest } from "@/lib/auth/firebase.server";
import { auth, authConfigured } from "@/lib/auth/server";
import { DEV_USER_ID, UnauthorizedError, type VerifiedUser } from "@/lib/auth/verify.server";
import { shouldAllowDevFallbackUser } from "./auth-fallback-policy.ts";

export type SessionIdentity = VerifiedUser & {
  name?: string | null;
};

export interface ProfileSql {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

const databaseConfigured = Boolean(process.env.DATABASE_URL?.trim());

/**
 * Resolve the authenticated user from a REST API `Request` via Better Auth cookies
 * or bearer token. Never trusts client-supplied user headers or IDs.
 */
export async function resolveRequestUser(request: Request): Promise<SessionIdentity | null> {
  const firebaseUser = await resolveFirebaseSessionFromRequest(request).catch(() => null);
  if (firebaseUser) {
    return {
      id: firebaseUser.id,
      email: firebaseUser.email,
      name: firebaseUser.name,
    };
  }

  if (!authConfigured) {
    if (
      !shouldAllowDevFallbackUser({
        authConfigured,
        databaseConfigured,
        nodeEnv: process.env.NODE_ENV,
        nexusDesktop: process.env.NEXUS_DESKTOP,
      })
    ) {
      return null;
    }
    return {
      id: DEV_USER_ID,
      email: "dev@example.com",
      name: "Dev User",
    };
  }

  const session = await auth.api.getSession({
    headers: request.headers,
    query: { disableCookieCache: true },
  });
  if (!session?.user) return null;
  return {
    id: session.user.id,
    email: session.user.email ?? null,
    name: session.user.name ?? null,
  };
}

/**
 * Require a verified authenticated session on REST API routes. Throws `UnauthorizedError` (401)
 * when unauthenticated or when `DATABASE_URL` is configured without auth.
 */
export async function requireApiUser(request: Request): Promise<SessionIdentity> {
  const user = await resolveRequestUser(request);
  if (!user) throw new UnauthorizedError();
  return user;
}

/**
 * Ensure the verified user exists in `ide_user_profiles` and `ide_user_settings`
 * so downstream foreign keys (`ide_projects`, `ide_agent_runs`, etc.) always succeed.
 */
export async function ensureIdeUserProfile(
  sql: ProfileSql,
  user: { id: string; email?: string | null; name?: string | null },
): Promise<void> {
  const displayName = (user.name ?? "").trim() || user.email?.split("@")[0] || "Developer";
  await sql.query(
    `insert into ide_user_profiles (id, email, display_name)
     values ($1, $2, $3)
     on conflict (id) do update set
       email = coalesce(excluded.email, ide_user_profiles.email),
       display_name = coalesce(nullif(excluded.display_name, ''), ide_user_profiles.display_name),
       updated_at = now()`,
    [user.id, user.email ?? null, displayName],
  );
  await sql.query(
    `insert into ide_user_settings (user_id)
     values ($1)
     on conflict (user_id) do nothing`,
    [user.id],
  );
}

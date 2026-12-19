import { createRemoteJWKSet, jwtVerify, SignJWT } from "jose";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export const FIREBASE_SESSION_COOKIE = "thryvexa_fb_session";
const FIREBASE_SESSION_ISSUER = "thryvexa-firebase-session";
const FIREBASE_SESSION_AUDIENCE = "thryvexa";
const DEFAULT_FIREBASE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days

export const FirebaseWebConfigSchema = z.object({
  apiKey: z.string().trim().min(10).max(200),
  authDomain: z.string().trim().min(3).max(255),
  projectId: z
    .string()
    .trim()
    .min(2)
    .max(120)
    .regex(/^[a-z0-9][a-z0-9-]*$/i, "Project ID must contain only letters, digits, and hyphens."),
  storageBucket: z.string().trim().max(255).optional(),
  messagingSenderId: z.string().trim().max(80).optional(),
  appId: z.string().trim().min(6).max(200),
  authEmulatorHost: z.string().trim().max(255).optional(),
});

export type FirebaseWebConfig = z.infer<typeof FirebaseWebConfigSchema>;

export interface FirebaseConfigResolution {
  configured: boolean;
  source: "env" | "db" | "none";
  config: FirebaseWebConfig | null;
}

export interface VerifiedFirebaseIdToken {
  uid: string;
  email: string | null;
  name: string | null;
  picture: string | null;
  emailVerified: boolean;
  signInProvider: string | null;
}

export interface FirebaseSessionUser {
  id: string;
  uid: string;
  email: string | null;
  name: string | null;
  picture: string | null;
  provider: "firebase";
}

export interface AppConfigSql {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getRemoteJwks(jwksUrl: string): ReturnType<typeof createRemoteJWKSet> {
  let cached = jwksCache.get(jwksUrl);
  if (!cached) {
    cached = createRemoteJWKSet(new URL(jwksUrl));
    jwksCache.set(jwksUrl, cached);
  }
  return cached;
}

const globalFbRef = globalThis as typeof globalThis & {
  __thryvexaFirebaseSessionSecret__?: string;
};

function resolveSessionSigningSecret(overrideSecret?: string): Uint8Array {
  const explicit =
    overrideSecret?.trim() ||
    process.env.BETTER_AUTH_SECRET?.trim() ||
    process.env.THRYVEXA_VAULT_SECRET?.trim();
  if (explicit) {
    return new TextEncoder().encode(explicit);
  }
  if (globalFbRef.__thryvexaFirebaseSessionSecret__) {
    return new TextEncoder().encode(globalFbRef.__thryvexaFirebaseSessionSecret__);
  }

  const canPersistLocal =
    !process.env.DATABASE_URL?.trim() &&
    !process.env.NODE_TEST_CONTEXT &&
    process.env.PGLITE_MEMORY !== "1";
  if (canPersistLocal) {
    try {
      const dir =
        process.env.PGLITE_DATA_DIR?.trim() ||
        process.env.NEXUS_AUTH_DATA_DIR?.trim() ||
        join(process.cwd(), ".nexus-data");
      const file = join(dir, ".thryvexa-fb-secret");
      if (existsSync(file)) {
        const stored = readFileSync(file, "utf8").trim();
        if (stored.length >= 32) {
          globalFbRef.__thryvexaFirebaseSessionSecret__ = stored;
          return new TextEncoder().encode(stored);
        }
      }
      mkdirSync(dir, { recursive: true });
      const fresh = randomBytes(32).toString("hex");
      writeFileSync(file, fresh, { encoding: "utf8", mode: 0o600 });
      try {
        chmodSync(file, 0o600);
      } catch {
        /* ignore chmod failures on Windows */
      }
      globalFbRef.__thryvexaFirebaseSessionSecret__ = fresh;
      return new TextEncoder().encode(fresh);
    } catch {
      /* fallback cleanly to memory-stable secret */
    }
  }

  globalFbRef.__thryvexaFirebaseSessionSecret__ = randomBytes(32).toString("hex");
  return new TextEncoder().encode(globalFbRef.__thryvexaFirebaseSessionSecret__);
}

function readEnvFirebaseConfig(): FirebaseWebConfig | null {
  const apiKey = process.env.VITE_FIREBASE_API_KEY?.trim();
  const authDomain = process.env.VITE_FIREBASE_AUTH_DOMAIN?.trim();
  const projectId =
    process.env.VITE_FIREBASE_PROJECT_ID?.trim() || process.env.FIREBASE_PROJECT_ID?.trim();
  const appId = process.env.VITE_FIREBASE_APP_ID?.trim();
  if (!apiKey || !authDomain || !projectId || !appId) {
    return null;
  }
  const parsed = FirebaseWebConfigSchema.safeParse({
    apiKey,
    authDomain,
    projectId,
    appId,
    storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || undefined,
    messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || undefined,
    authEmulatorHost: process.env.VITE_FIREBASE_AUTH_EMULATOR_HOST?.trim() || undefined,
  });
  return parsed.success ? parsed.data : null;
}

async function resolveSql(sqlOverride?: AppConfigSql): Promise<AppConfigSql | null> {
  if (sqlOverride) return sqlOverride;
  try {
    const { getSql } = await import("../db");
    return await getSql();
  } catch {
    return null;
  }
}

async function ensureAppConfigTable(sql: AppConfigSql): Promise<void> {
  await sql.query(
    `create table if not exists ide_app_config (
       key text primary key,
       value_json text not null,
       updated_at timestamptz not null default now()
     )`,
  );
}

export async function getFirebaseWebConfig(
  sqlOverride?: AppConfigSql,
): Promise<FirebaseConfigResolution> {
  const envCfg = readEnvFirebaseConfig();
  if (envCfg) {
    return { configured: true, source: "env", config: envCfg };
  }
  const sql = await resolveSql(sqlOverride);
  if (!sql) {
    return { configured: false, source: "none", config: null };
  }
  try {
    await ensureAppConfigTable(sql);
    const rows = await sql.query<{ value_json: string }>(
      `select value_json from ide_app_config where key = 'firebase_web_config' limit 1`,
    );
    if (!rows[0]?.value_json) {
      return { configured: false, source: "none", config: null };
    }
    const parsed = FirebaseWebConfigSchema.safeParse(JSON.parse(rows[0].value_json));
    if (!parsed.success) {
      return { configured: false, source: "none", config: null };
    }
    return { configured: true, source: "db", config: parsed.data };
  } catch {
    return { configured: false, source: "none", config: null };
  }
}

export async function saveFirebaseWebConfig(
  input: FirebaseWebConfig,
  sqlOverride?: AppConfigSql,
): Promise<FirebaseWebConfig> {
  const validated = FirebaseWebConfigSchema.parse(input);
  const sql = await resolveSql(sqlOverride);
  if (!sql) {
    throw new Error("Database unavailable to persist Firebase configuration.");
  }
  await ensureAppConfigTable(sql);
  await sql.query(
    `insert into ide_app_config (key, value_json, updated_at)
     values ('firebase_web_config', $1, now())
     on conflict (key) do update set
       value_json = excluded.value_json,
       updated_at = now()`,
    [JSON.stringify(validated)],
  );
  return validated;
}

export async function clearFirebaseWebConfig(sqlOverride?: AppConfigSql): Promise<void> {
  const sql = await resolveSql(sqlOverride);
  if (!sql) return;
  await ensureAppConfigTable(sql);
  await sql.query(`delete from ide_app_config where key = 'firebase_web_config'`);
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  const padded = segment.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const normalized = mod ? padded + "=".repeat(4 - mod) : padded;
  return JSON.parse(Buffer.from(normalized, "base64").toString("utf8")) as Record<string, unknown>;
}

/**
 * Cryptographically verifies a Firebase Auth ID token (RS256 against Google's JWKS),
 * or validates an unsigned emulator token strictly when `emulatorHost` is configured
 * outside production.
 */
export async function verifyFirebaseIdToken(
  idToken: string,
  options: { projectId: string; jwksUrl?: string; emulatorHost?: string },
): Promise<VerifiedFirebaseIdToken> {
  const token = idToken.trim();
  const projectId = options.projectId.trim();
  if (!token || token.split(".").length !== 3) {
    throw new Error("Malformed Firebase ID token.");
  }
  if (!projectId) {
    throw new Error("Firebase projectId is required to verify ID tokens.");
  }

  let payload: Record<string, unknown>;
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;

  if (options.emulatorHost?.trim() && process.env.NODE_ENV !== "production") {
    const [headerB64, payloadB64] = token.split(".");
    const header = decodeBase64UrlJson(headerB64);
    payload = decodeBase64UrlJson(payloadB64);
    if (header.alg !== "none") {
      const jwks = getRemoteJwks(options.jwksUrl ?? DEFAULT_FIREBASE_JWKS_URL);
      const verified = await jwtVerify(token, jwks, {
        algorithms: ["RS256"],
        issuer: expectedIssuer,
        audience: projectId,
      });
      payload = verified.payload as Record<string, unknown>;
    } else {
      const nowSec = Math.floor(Date.now() / 1000);
      if (payload.aud !== projectId) throw new Error("Firebase emulator token audience mismatch.");
      if (payload.iss && payload.iss !== expectedIssuer) {
        throw new Error("Firebase emulator token issuer mismatch.");
      }
      if (typeof payload.exp === "number" && payload.exp <= nowSec) {
        throw new Error("Firebase emulator token has expired.");
      }
    }
  } else {
    const jwks = getRemoteJwks(options.jwksUrl ?? DEFAULT_FIREBASE_JWKS_URL);
    const verified = await jwtVerify(token, jwks, {
      algorithms: ["RS256"],
      issuer: expectedIssuer,
      audience: projectId,
    });
    payload = verified.payload as Record<string, unknown>;
  }

  const uid = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!uid) {
    throw new Error("Firebase ID token is missing a valid subject (uid).");
  }

  const firebaseClaim =
    payload.firebase && typeof payload.firebase === "object"
      ? (payload.firebase as { sign_in_provider?: unknown })
      : null;

  return {
    uid,
    email: typeof payload.email === "string" ? payload.email : null,
    name: typeof payload.name === "string" ? payload.name : null,
    picture: typeof payload.picture === "string" ? payload.picture : null,
    emailVerified: Boolean(payload.email_verified),
    signInProvider:
      firebaseClaim && typeof firebaseClaim.sign_in_provider === "string"
        ? firebaseClaim.sign_in_provider
        : null,
  };
}

export async function mintFirebaseSessionToken(
  user: { uid: string; email: string | null; name: string | null; picture: string | null },
  secretOverride?: string,
): Promise<string> {
  const secret = resolveSessionSigningSecret(secretOverride);
  return new SignJWT({
    uid: user.uid,
    email: user.email,
    name: user.name,
    picture: user.picture,
    provider: "firebase",
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.uid)
    .setIssuer(FIREBASE_SESSION_ISSUER)
    .setAudience(FIREBASE_SESSION_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE_SECONDS}s`)
    .sign(secret);
}

export async function verifyFirebaseSessionToken(
  token: string,
  secretOverride?: string,
): Promise<FirebaseSessionUser | null> {
  const trimmed = token.trim();
  if (!trimmed) return null;
  try {
    const secret = resolveSessionSigningSecret(secretOverride);
    const { payload } = await jwtVerify(trimmed, secret, {
      algorithms: ["HS256"],
      issuer: FIREBASE_SESSION_ISSUER,
      audience: FIREBASE_SESSION_AUDIENCE,
    });
    const uid =
      typeof payload.sub === "string" && payload.sub.trim()
        ? payload.sub.trim()
        : typeof payload.uid === "string" && payload.uid.trim()
          ? payload.uid.trim()
          : "";
    if (!uid) return null;
    return {
      id: uid,
      uid,
      email: typeof payload.email === "string" ? payload.email : null,
      name: typeof payload.name === "string" ? payload.name : null,
      picture: typeof payload.picture === "string" ? payload.picture : null,
      provider: "firebase",
    };
  } catch {
    return null;
  }
}

function isSecureRequest(request: Request): boolean {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (forwarded) return forwarded === "https";
  return request.url.startsWith("https://");
}

export function buildFirebaseSessionCookieHeader(token: string, request: Request): string {
  const parts = [
    `${FIREBASE_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ];
  if (isSecureRequest(request)) parts.push("Secure");
  return parts.join("; ");
}

export function buildClearFirebaseSessionCookieHeader(request: Request): string {
  const parts = [
    `${FIREBASE_SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isSecureRequest(request)) parts.push("Secure");
  return parts.join("; ");
}

function readCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq === -1) continue;
    const key = pair.slice(0, eq).trim();
    if (key === name) {
      const raw = pair.slice(eq + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

export async function resolveFirebaseSessionFromRequest(
  request: Request,
  options?: {
    secret?: string;
    projectId?: string;
    jwksUrl?: string;
    emulatorHost?: string;
    sqlOverride?: AppConfigSql;
  },
): Promise<FirebaseSessionUser | null> {
  const cookieToken = readCookieValue(request.headers.get("cookie"), FIREBASE_SESSION_COOKIE);
  if (cookieToken) {
    const verified = await verifyFirebaseSessionToken(cookieToken, options?.secret);
    if (verified) return verified;
  }

  const authHeader = request.headers.get("authorization");
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    const bearer = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (bearer) {
      const sessionVerified = await verifyFirebaseSessionToken(bearer, options?.secret);
      if (sessionVerified) return sessionVerified;

      const projectId =
        options?.projectId?.trim() ||
        (await getFirebaseWebConfig(options?.sqlOverride)).config?.projectId ||
        "";
      if (projectId) {
        try {
          const idVerified = await verifyFirebaseIdToken(bearer, {
            projectId,
            jwksUrl: options?.jwksUrl,
            emulatorHost: options?.emulatorHost,
          });
          return {
            id: idVerified.uid,
            uid: idVerified.uid,
            email: idVerified.email,
            name: idVerified.name,
            picture: idVerified.picture,
            provider: "firebase",
          };
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

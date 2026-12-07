import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const globalVault = globalThis as typeof globalThis & {
  __thryvexaVaultKey__?: Buffer;
  __thryvexaVaultRaw__?: string;
};

function resolveMasterSecret(): string {
  const fromEnv =
    process.env.THRYVEXA_VAULT_SECRET?.trim() ||
    process.env.BETTER_AUTH_SECRET?.trim();
  if (fromEnv && fromEnv.length >= 16) return fromEnv;

  if (globalVault.__thryvexaVaultRaw__) {
    return globalVault.__thryvexaVaultRaw__;
  }

  // Re-use the same persistent local secret directory used by desktop/local auth
  if (!process.env.NODE_TEST_CONTEXT && process.env.PGLITE_MEMORY !== "1") {
    try {
      const dir =
        process.env.NEXUS_AUTH_DATA_DIR?.trim() ||
        (process.env.NEXUS_USER_DATA_DIR?.trim()
          ? join(process.env.NEXUS_USER_DATA_DIR.trim(), "auth")
          : join(process.cwd(), ".nexus-data"));
      const file = join(dir, ".auth-dev-secret");
      if (existsSync(file)) {
        const stored = readFileSync(file, "utf8").trim();
        if (stored.length >= 32) {
          globalVault.__thryvexaVaultRaw__ = stored;
          return stored;
        }
      }
      mkdirSync(dir, { recursive: true });
      const fresh = randomBytes(32).toString("hex");
      writeFileSync(file, fresh, { encoding: "utf8", mode: 0o600 });
      globalVault.__thryvexaVaultRaw__ = fresh;
      return fresh;
    } catch {
      /* fallback to process-local ephemeral key */
    }
  }

  const ephemeral = randomBytes(32).toString("hex");
  globalVault.__thryvexaVaultRaw__ = ephemeral;
  return ephemeral;
}

function deriveAesKey(): Buffer {
  if (globalVault.__thryvexaVaultKey__) return globalVault.__thryvexaVaultKey__;
  const key = createHash("sha256").update(`thryvexa-vault-v1:${resolveMasterSecret()}`).digest();
  globalVault.__thryvexaVaultKey__ = key;
  return key;
}

/**
 * Encrypts a JSON-serializable object with AES-256-GCM.
 */
export function encryptVaultJson(value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveAesKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(value ?? {}), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

/**
 * Decrypts a vault payload produced by `encryptVaultJson`.
 * Returns `null` if empty, tampered, or undecryptable under the active secret.
 */
export function decryptVaultJson<T = Record<string, unknown>>(payload: string | null | undefined): T | null {
  if (!payload || !payload.startsWith("v1:")) return null;
  const parts = payload.slice(3).split(".");
  if (parts.length !== 3) return null;
  try {
    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, "base64url");
    const tag = Buffer.from(tagB64, "base64url");
    const data = Buffer.from(dataB64, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", deriveAesKey(), iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
    return JSON.parse(decrypted) as T;
  } catch {
    return null;
  }
}

/**
 * Signs and verifies short-lived OAuth state payloads using HMAC-SHA256.
 */
export function signOAuthState(payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", deriveAesKey()).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyOAuthState<T = Record<string, unknown>>(token: string): T | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", deriveAesKey()).update(encoded).digest("base64url");
  if (sig.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) {
    diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  if (diff !== 0) return null;
  try {
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

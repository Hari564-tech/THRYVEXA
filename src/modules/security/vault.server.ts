import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type VaultBackendMode = "os-keychain" | "env-secret" | "local-keyfile" | "ephemeral";

export interface VaultBackendInfo {
  mode: VaultBackendMode;
  algorithm: "aes-256-gcm";
}

const globalVault = globalThis as typeof globalThis & {
  __thryvexaVaultRaw__?: string;
  __thryvexaVaultRawMode__?: "local-keyfile";
  __thryvexaVaultEphemeral__?: string;
  __thryvexaVaultKeyCache__?: {
    secret: string;
    v1Key: Buffer;
    v2Key: Buffer;
  };
};

function parseBackendOverride(raw: string | undefined): VaultBackendMode | null {
  const val = raw?.trim().toLowerCase();
  if (val === "os-keychain" || val === "env-secret" || val === "local-keyfile" || val === "ephemeral") {
    return val;
  }
  return null;
}

function resolveMasterKeyState(): { secret: string; mode: VaultBackendMode } {
  const vaultSecret = process.env.THRYVEXA_VAULT_SECRET?.trim();
  if (vaultSecret && vaultSecret.length >= 16) {
    const override = parseBackendOverride(process.env.THRYVEXA_VAULT_BACKEND);
    return {
      secret: vaultSecret,
      mode: override ?? "env-secret",
    };
  }

  const authSecret = process.env.BETTER_AUTH_SECRET?.trim();
  if (authSecret && authSecret.length >= 16) {
    return {
      secret: authSecret,
      mode: "env-secret",
    };
  }

  // Re-use the same persistent local secret directory used by desktop/local auth
  if (!process.env.NODE_TEST_CONTEXT && process.env.PGLITE_MEMORY !== "1") {
    if (globalVault.__thryvexaVaultRaw__ && globalVault.__thryvexaVaultRawMode__ === "local-keyfile") {
      return {
        secret: globalVault.__thryvexaVaultRaw__,
        mode: "local-keyfile",
      };
    }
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
          globalVault.__thryvexaVaultRawMode__ = "local-keyfile";
          return { secret: stored, mode: "local-keyfile" };
        }
      }
      mkdirSync(dir, { recursive: true });
      const fresh = randomBytes(32).toString("hex");
      writeFileSync(file, fresh, { encoding: "utf8", mode: 0o600 });
      try {
        chmodSync(file, 0o600);
      } catch {
        /* ignore on Windows */
      }
      globalVault.__thryvexaVaultRaw__ = fresh;
      globalVault.__thryvexaVaultRawMode__ = "local-keyfile";
      return { secret: fresh, mode: "local-keyfile" };
    } catch {
      /* fallback to process-local ephemeral key */
    }
  }

  globalVault.__thryvexaVaultEphemeral__ ??= randomBytes(32).toString("hex");
  return { secret: globalVault.__thryvexaVaultEphemeral__, mode: "ephemeral" };
}

function getDerivedKeys(): { v1Key: Buffer; v2Key: Buffer } {
  const { secret } = resolveMasterKeyState();
  const cached = globalVault.__thryvexaVaultKeyCache__;
  if (cached && cached.secret === secret) {
    return { v1Key: cached.v1Key, v2Key: cached.v2Key };
  }
  const v1Key = createHash("sha256").update(`thryvexa-vault-v1:${secret}`).digest();
  const v2Key = createHash("sha256").update(`thryvexa-vault-v2:${secret}`).digest();
  globalVault.__thryvexaVaultKeyCache__ = { secret, v1Key, v2Key };
  return { v1Key, v2Key };
}

export function getVaultBackendInfo(): VaultBackendInfo {
  const { mode } = resolveMasterKeyState();
  return {
    mode,
    algorithm: "aes-256-gcm",
  };
}

/**
 * Encrypts a UTF-8 plaintext secret string using the v2 AES-256-GCM envelope:
 * `v2:<iv_b64url>.<tag_b64url>.<data_b64url>`.
 */
export function encryptSecret(plaintext: string): string {
  const { v2Key } = getDerivedKeys();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", v2Key, iv);
  const input = Buffer.from(plaintext, "utf8");
  const encrypted = Buffer.concat([cipher.update(input), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2:${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

/**
 * Decrypts a `v2:` (or legacy `v1:`) AES-256-GCM envelope back to UTF-8 plaintext.
 * Returns `null` if empty, malformed, tampered, or undecryptable under the active key.
 */
export function decryptSecret(payload: string | null | undefined): string | null {
  if (!payload) return null;
  let key: Buffer;
  let encodedBody: string;
  if (payload.startsWith("v2:")) {
    key = getDerivedKeys().v2Key;
    encodedBody = payload.slice(3);
  } else if (payload.startsWith("v1:")) {
    key = getDerivedKeys().v1Key;
    encodedBody = payload.slice(3);
  } else {
    return null;
  }

  const parts = encodedBody.split(".");
  if (parts.length !== 3) return null;
  try {
    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, "base64url");
    const tag = Buffer.from(tagB64, "base64url");
    const data = Buffer.from(dataB64, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * Encrypts a JSON-serializable object with AES-256-GCM.
 */
export function encryptVaultJson(value: unknown): string {
  const { v1Key } = getDerivedKeys();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", v1Key, iv);
  const plaintext = Buffer.from(JSON.stringify(value ?? {}), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

/**
 * Decrypts a vault payload produced by `encryptVaultJson` (`v1:` or `v2:`).
 * Returns `null` if empty, tampered, or undecryptable under the active secret.
 */
export function decryptVaultJson<T = Record<string, unknown>>(payload: string | null | undefined): T | null {
  const raw = decryptSecret(payload);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Signs and verifies short-lived OAuth state payloads using HMAC-SHA256.
 */
export function signOAuthState(payload: Record<string, unknown>): string {
  const { v1Key } = getDerivedKeys();
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", v1Key).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyOAuthState<T = Record<string, unknown>>(token: string): T | null {
  const { v1Key } = getDerivedKeys();
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", v1Key).update(encoded).digest("base64url");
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

import electronPkg from "electron";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

type SafeStorageLike = {
  isEncryptionAvailable: () => boolean;
  encryptString?: (plainText: string) => Buffer;
  decryptString?: (encrypted: Buffer) => string;
};

const electronApi =
  typeof electronPkg === "object" && electronPkg !== null
    ? (electronPkg as unknown as {
        app?: { getPath: (name: string) => string };
        safeStorage?: SafeStorageLike;
      })
    : null;
const defaultApp = electronApi?.app ?? null;
const defaultSafeStorage = electronApi?.safeStorage ?? null;

export type DesktopVaultBackend = "os-keychain" | "local-keyfile";

export interface DesktopVaultStatus {
  ok: boolean;
  backend: DesktopVaultBackend;
  encryptionAvailable: boolean;
  initialized: boolean;
  keyPath: string;
}

export interface DesktopVaultSecretResolution {
  secret: string;
  backend: DesktopVaultBackend;
  keyPath: string;
}

let cachedResolution: DesktopVaultSecretResolution | null = null;

function ensureDir(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
}

function writeRestrictedFile(filePath: string, data: Buffer | string): void {
  ensureDir(filePath);
  if (typeof data === "string") {
    writeFileSync(filePath, data, { encoding: "utf8", mode: 0o600 });
  } else {
    writeFileSync(filePath, data, { mode: 0o600 });
  }
  try {
    chmodSync(filePath, 0o600);
  } catch {
    /* ignore chmod failures on Windows */
  }
}

function getVaultPaths(userDataDir = defaultApp?.getPath("userData") ?? process.cwd()): {
  userDataDir: string;
  encryptedKeyPath: string;
  fallbackKeyPath: string;
} {
  return {
    userDataDir,
    encryptedKeyPath: join(userDataDir, "vault.key.enc"),
    fallbackKeyPath: join(userDataDir, "vault.key"),
  };
}

function deriveLocalKey(secret: string): Buffer {
  return createHash("sha256").update(`thryvexa-electron-vault:${secret}`).digest();
}

/**
 * Generates or unseals the 32-byte (64-hex-char) master key for the THRYVEXA vault.
 * Uses Electron `safeStorage` (`<userData>/vault.key.enc`) when available, and falls
 * back cleanly to a `0o600` local keyfile (`<userData>/vault.key`) in headless/CI environments.
 */
export function resolveOrInitDesktopVaultSecret(
  userDataDirOrOptions?: string | { userDataDir?: string; safeStorage?: SafeStorageLike },
): DesktopVaultSecretResolution {
  const userDataDir =
    typeof userDataDirOrOptions === "string"
      ? userDataDirOrOptions
      : userDataDirOrOptions?.userDataDir;
  const activeSafeStorage =
    typeof userDataDirOrOptions === "object" && userDataDirOrOptions !== null && userDataDirOrOptions.safeStorage
      ? userDataDirOrOptions.safeStorage
      : defaultSafeStorage;

  if (!userDataDir && cachedResolution) {
    return cachedResolution;
  }

  const paths = getVaultPaths(userDataDir);
  const encryptionAvailable = (() => {
    try {
      return Boolean(
        activeSafeStorage?.isEncryptionAvailable() &&
          typeof activeSafeStorage.encryptString === "function" &&
          typeof activeSafeStorage.decryptString === "function",
      );
    } catch {
      return false;
    }
  })();

  if (encryptionAvailable && activeSafeStorage?.encryptString && activeSafeStorage.decryptString) {
    if (existsSync(paths.encryptedKeyPath)) {
      try {
        const sealed = readFileSync(paths.encryptedKeyPath);
        const unsealed = activeSafeStorage.decryptString(sealed).trim();
        if (unsealed.length >= 32) {
          const res: DesktopVaultSecretResolution = {
            secret: unsealed,
            backend: "os-keychain",
            keyPath: paths.encryptedKeyPath,
          };
          if (!userDataDir) cachedResolution = res;
          return res;
        }
      } catch {
        /* regenerate or migrate below if sealed blob cannot be decrypted */
      }
    }

    let candidateSecret = "";
    if (existsSync(paths.fallbackKeyPath)) {
      try {
        const raw = readFileSync(paths.fallbackKeyPath, "utf8").trim();
        if (raw.length >= 32) candidateSecret = raw;
      } catch {
        /* ignore */
      }
    }
    if (!candidateSecret) {
      candidateSecret = randomBytes(32).toString("hex");
    }

    const sealed = activeSafeStorage.encryptString(candidateSecret);
    writeRestrictedFile(paths.encryptedKeyPath, sealed);

    const res: DesktopVaultSecretResolution = {
      secret: candidateSecret,
      backend: "os-keychain",
      keyPath: paths.encryptedKeyPath,
    };
    if (!userDataDir) cachedResolution = res;
    return res;
  }

  // Headless / CI / no OS keychain fallback: 0o600 keyfile
  if (existsSync(paths.fallbackKeyPath)) {
    try {
      const existing = readFileSync(paths.fallbackKeyPath, "utf8").trim();
      if (existing.length >= 32) {
        const res: DesktopVaultSecretResolution = {
          secret: existing,
          backend: "local-keyfile",
          keyPath: paths.fallbackKeyPath,
        };
        if (!userDataDir) cachedResolution = res;
        return res;
      }
    } catch {
      /* regenerate below */
    }
  }

  const fresh = randomBytes(32).toString("hex");
  writeRestrictedFile(paths.fallbackKeyPath, fresh);
  const res: DesktopVaultSecretResolution = {
    secret: fresh,
    backend: "local-keyfile",
    keyPath: paths.fallbackKeyPath,
  };
  if (!userDataDir) cachedResolution = res;
  return res;
}

export const initElectronVault = resolveOrInitDesktopVaultSecret;

export function getVaultStatus(userDataDir?: string): DesktopVaultStatus {
  const paths = getVaultPaths(userDataDir);
  const encryptionAvailable = (() => {
    try {
      return Boolean(defaultSafeStorage?.isEncryptionAvailable());
    } catch {
      return false;
    }
  })();

  const resolution = resolveOrInitDesktopVaultSecret(userDataDir);
  const initialized =
    existsSync(resolution.keyPath) ||
    existsSync(paths.encryptedKeyPath) ||
    existsSync(paths.fallbackKeyPath);
  return {
    ok: true,
    backend: resolution.backend,
    encryptionAvailable,
    initialized,
    keyPath: resolution.keyPath,
  };
}

export function encryptWithKeychain(plaintext: string): {
  ok: boolean;
  ciphertext: string;
  backend: DesktopVaultBackend;
} {
  const encryptionAvailable = (() => {
    try {
      return Boolean(defaultSafeStorage?.isEncryptionAvailable() && defaultSafeStorage.encryptString);
    } catch {
      return false;
    }
  })();

  if (encryptionAvailable && defaultSafeStorage?.encryptString) {
    const sealed = defaultSafeStorage.encryptString(plaintext);
    return {
      ok: true,
      ciphertext: `safe:${sealed.toString("base64")}`,
      backend: "os-keychain",
    };
  }

  const { secret } = resolveOrInitDesktopVaultSecret();
  const key = deriveLocalKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(Buffer.from(plaintext, "utf8")), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ok: true,
    ciphertext: `kf:${iv.toString("base64url")}.${tag.toString("base64url")}.${enc.toString("base64url")}`,
    backend: "local-keyfile",
  };
}

export function decryptWithKeychain(ciphertext: string): string | null {
  if (!ciphertext || typeof ciphertext !== "string") return null;

  if (ciphertext.startsWith("safe:")) {
    try {
      if (!defaultSafeStorage?.isEncryptionAvailable() || !defaultSafeStorage.decryptString) return null;
      const buf = Buffer.from(ciphertext.slice(5), "base64");
      return defaultSafeStorage.decryptString(buf);
    } catch {
      return null;
    }
  }

  if (ciphertext.startsWith("kf:")) {
    const parts = ciphertext.slice(3).split(".");
    if (parts.length !== 3) return null;
    try {
      const { secret } = resolveOrInitDesktopVaultSecret();
      const key = deriveLocalKey(secret);
      const iv = Buffer.from(parts[0], "base64url");
      const tag = Buffer.from(parts[1], "base64url");
      const data = Buffer.from(parts[2], "base64url");
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
    } catch {
      return null;
    }
  }

  try {
    if (defaultSafeStorage?.isEncryptionAvailable() && defaultSafeStorage.decryptString) {
      return defaultSafeStorage.decryptString(Buffer.from(ciphertext, "base64"));
    }
  } catch {
    /* ignore */
  }
  return null;
}

import { randomUUID } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { z } from "zod";
import { redactSecrets, redactUnknown } from "../../security/redact.ts";
import { isAlwaysBlockedLinkLocalOrMetadataIp } from "../../integrations/mcp-client.server.ts";
import {
  resolvePluginApiBaseUrl,
  validatePluginUrl,
  type PluginToolSpec,
  type ThryvexaPluginAdapter,
} from "../sdk.ts";

const DEFAULT_GMAIL_API_BASE = "https://gmail.googleapis.com";

function isLoopbackHost(host: string): boolean {
  const clean = host.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  return clean === "localhost" || clean === "127.0.0.1" || clean === "::1";
}

function isLoopbackUrl(raw: string): boolean {
  try {
    return isLoopbackHost(new URL(raw).hostname);
  } catch {
    return false;
  }
}

function sanitizeHeaderValue(val: string): string {
  return val.replace(/[\r\n]+/g, " ").trim();
}

export function buildRfc2822Email(params: {
  from: string;
  to: string | string[];
  cc?: string[];
  replyTo?: string;
  subject: string;
  body: string;
}): string {
  const from = sanitizeHeaderValue(params.from);
  const toList = Array.isArray(params.to) ? params.to : [params.to];
  const to = toList.map(sanitizeHeaderValue).filter(Boolean).join(", ");
  const subject = sanitizeHeaderValue(params.subject);
  const body = params.body.replace(/\r?\n/g, "\r\n");

  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    ...(params.cc?.length ? [`Cc: ${params.cc.map(sanitizeHeaderValue).join(", ")}`] : []),
    ...(params.replyTo ? [`Reply-To: ${sanitizeHeaderValue(params.replyTo)}`] : []),
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@thryvexa.local>`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset=UTF-8`,
    `Content-Transfer-Encoding: 8bit`,
    ``,
    body,
  ];
  return headers.join("\r\n");
}

function assertSafeMailHost(host: string, allowLocalhost?: boolean): string {
  const clean = host.replace(/^\[(.*)\]$/, "$1").trim().toLowerCase();
  if (!clean || clean === "metadata.google.internal" || clean === "metadata" || clean === "0.0.0.0" || clean === "::") {
    throw new Error(`Blocked restricted mail host "${host}".`);
  }
  if (net.isIP(clean) && isAlwaysBlockedLinkLocalOrMetadataIp(clean)) {
    throw new Error(`Blocked link-local or metadata mail IP "${clean}".`);
  }
  if (allowLocalhost === false && isLoopbackHost(clean)) {
    throw new Error(`Loopback mail host "${clean}" is disabled.`);
  }
  return clean;
}

// ── Native Node net/tls SMTP Client ───────────────────────────────────────────

export type MailSecurityMode = "tls" | "starttls" | "plain";

export interface SmtpSendOptions {
  host: string;
  port: number;
  secure?: MailSecurityMode;
  rejectUnauthorized?: boolean;
  allowLocalhost?: boolean;
  authMethod?: "auto" | "plain" | "login" | "none";
  username?: string;
  password?: string;
  from: string;
  to: string | string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  subject: string;
  body: string;
  verifyOnly?: boolean;
  timeoutMs?: number;
}

class LineSocketSession {
  private socket: net.Socket | tls.TLSSocket;
  private buffer = "";
  private closed = false;
  private lineQueue: string[] = [];
  private waiter: { resolve: (line: string) => void; reject: (err: Error) => void } | null = null;
  private errorReason: Error | null = null;

  constructor(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    this.attachListeners(socket);
  }

  private attachListeners(sock: net.Socket | tls.TLSSocket) {
    sock.setEncoding("utf8");
    sock.on("data", (chunk: string) => {
      this.buffer += chunk;
      while (this.buffer.includes("\n")) {
        const idx = this.buffer.indexOf("\n");
        const line = this.buffer.slice(0, idx).replace(/\r$/, "");
        this.buffer = this.buffer.slice(idx + 1);
        if (this.waiter) {
          const w = this.waiter;
          this.waiter = null;
          w.resolve(line);
        } else {
          this.lineQueue.push(line);
        }
      }
    });
    sock.on("error", (err) => {
      this.errorReason = err;
      if (this.waiter) {
        const w = this.waiter;
        this.waiter = null;
        w.reject(err);
      }
    });
    sock.on("timeout", () => {
      const err = new Error("Mail socket timed out.");
      this.errorReason = err;
      if (this.waiter) {
        const w = this.waiter;
        this.waiter = null;
        w.reject(err);
      }
    });
    sock.on("close", () => {
      this.closed = true;
      if (this.waiter) {
        const w = this.waiter;
        this.waiter = null;
        w.reject(this.errorReason ?? new Error("Mail connection closed unexpectedly."));
      }
    });
  }

  async nextLine(timeoutMs: number): Promise<string> {
    if (this.lineQueue.length > 0) {
      return this.lineQueue.shift()!;
    }
    if (this.errorReason) throw this.errorReason;
    if (this.closed) throw new Error("Mail connection closed.");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter) {
          this.waiter = null;
          reject(new Error(`Timed out waiting for mail server response after ${timeoutMs}ms.`));
        }
      }, timeoutMs);
      this.waiter = {
        resolve: (line) => {
          clearTimeout(timer);
          resolve(line);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
    });
  }

  async readSmtpReply(timeoutMs: number): Promise<{ code: number; lines: string[]; raw: string }> {
    const lines: string[] = [];
    while (true) {
      const line = await this.nextLine(timeoutMs);
      lines.push(line);
      const m = line.match(/^(\d{3})([ -])(.*)$/);
      if (!m) {
        return { code: 0, lines, raw: lines.join("\n") };
      }
      if (m[2] === " ") {
        return { code: Number(m[1]), lines, raw: lines.join("\n") };
      }
    }
  }

  write(data: string): void {
    this.socket.write(data);
  }

  async upgradeToTls(host: string, rejectUnauthorized: boolean, timeoutMs: number): Promise<void> {
    const prevSocket = this.socket;
    prevSocket.removeAllListeners("data");
    prevSocket.removeAllListeners("error");
    prevSocket.removeAllListeners("timeout");
    prevSocket.removeAllListeners("close");
    this.buffer = "";
    this.lineQueue = [];

    const tlsSocket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const upgraded = tls.connect({
        socket: prevSocket,
        servername: host,
        rejectUnauthorized,
        timeout: timeoutMs,
      });
      upgraded.once("secureConnect", () => resolve(upgraded));
      upgraded.once("error", reject);
    });

    this.socket = tlsSocket;
    this.attachListeners(tlsSocket);
  }

  close(): void {
    try {
      this.socket.end();
    } catch {
      /* ignore */
    }
  }

  destroy(): void {
    try {
      this.socket.destroy();
    } catch {
      /* ignore */
    }
  }
}

function connectRawSocket(options: {
  host: string;
  port: number;
  useTls: boolean;
  rejectUnauthorized: boolean;
  timeoutMs: number;
}): Promise<net.Socket | tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out connecting to ${options.host}:${options.port}.`));
    }, options.timeoutMs);

    if (options.useTls) {
      const sock = tls.connect(
        {
          host: options.host,
          port: options.port,
          servername: options.host,
          rejectUnauthorized: options.rejectUnauthorized,
          timeout: options.timeoutMs,
        },
        () => {
          clearTimeout(timer);
          resolve(sock);
        },
      );
      sock.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    } else {
      const sock = net.connect(
        {
          host: options.host,
          port: options.port,
          timeout: options.timeoutMs,
        },
        () => {
          clearTimeout(timer);
          resolve(sock);
        },
      );
      sock.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    }
  });
}

export async function sendSmtpEmail(options: SmtpSendOptions): Promise<{
  ok: boolean;
  detail: string;
  code: number;
  tlsUpgraded: boolean;
  authUsed: string;
}> {
  const safeHost = assertSafeMailHost(options.host, options.allowLocalhost);
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 15_000, 1000), 60_000);
  const security: MailSecurityMode =
    options.secure ?? (options.port === 465 ? "tls" : "starttls");
  const rejectUnauthorized = options.rejectUnauthorized ?? !isLoopbackHost(safeHost);

  const rawSock = await connectRawSocket({
    host: safeHost,
    port: options.port,
    useTls: security === "tls",
    rejectUnauthorized,
    timeoutMs,
  });

  const session = new LineSocketSession(rawSock);
  let tlsUpgraded = security === "tls";
  let authUsed = "none";

  try {
    const greeting = await session.readSmtpReply(timeoutMs);
    if (greeting.code !== 220) {
      throw new Error(`SMTP greeting rejected (${greeting.raw}).`);
    }

    const sendEhlo = async () => {
      session.write("EHLO thryvexa.local\r\n");
      let res = await session.readSmtpReply(timeoutMs);
      if (res.code === 500 || res.code === 502 || res.code === 504) {
        session.write("HELO thryvexa.local\r\n");
        res = await session.readSmtpReply(timeoutMs);
      }
      if (res.code !== 250) {
        throw new Error(`SMTP EHLO/HELO failed (${res.raw}).`);
      }
      return res.lines.map((l) => l.toUpperCase());
    };

    let caps = await sendEhlo();
    const supportsStartTls = caps.some((l) => l.includes("STARTTLS"));

    if (!tlsUpgraded && (security === "starttls" || (supportsStartTls && security !== "plain"))) {
      if (supportsStartTls) {
        session.write("STARTTLS\r\n");
        const startTlsRes = await session.readSmtpReply(timeoutMs);
        if (startTlsRes.code !== 220) {
          if (security === "starttls") {
            throw new Error(`SMTP STARTTLS rejected (${startTlsRes.raw}).`);
          }
        } else {
          await session.upgradeToTls(safeHost, rejectUnauthorized, timeoutMs);
          tlsUpgraded = true;
          caps = await sendEhlo();
        }
      } else if (security === "starttls") {
        // Check if server didn't advertise STARTTLS; allow only if explicit plain fallback is not banned
        throw new Error("SMTP server does not advertise STARTTLS.");
      }
    }

    const username = sanitizeHeaderValue(options.username ?? "");
    const password = options.password ?? "";
    const requestedAuth = options.authMethod ?? "auto";

    if (username && password && requestedAuth !== "none") {
      const authLine = caps.find((l) => l.includes("AUTH")) ?? "";
      const hasPlain = authLine.includes("PLAIN");
      const hasLogin = authLine.includes("LOGIN");

      const tryAuthPlain = async (): Promise<boolean> => {
        const token = Buffer.from(`\0${username}\0${password}`, "utf8").toString("base64");
        session.write(`AUTH PLAIN ${token}\r\n`);
        const res = await session.readSmtpReply(timeoutMs);
        if (res.code === 235) {
          authUsed = "PLAIN";
          return true;
        }
        if (requestedAuth === "plain" || !hasLogin) {
          throw new Error(`SMTP AUTH PLAIN failed (${res.raw}).`);
        }
        return false;
      };

      const tryAuthLogin = async (): Promise<void> => {
        session.write("AUTH LOGIN\r\n");
        const r1 = await session.readSmtpReply(timeoutMs);
        if (r1.code !== 334) {
          throw new Error(`SMTP AUTH LOGIN rejected (${r1.raw}).`);
        }
        session.write(`${Buffer.from(username, "utf8").toString("base64")}\r\n`);
        const r2 = await session.readSmtpReply(timeoutMs);
        if (r2.code !== 334) {
          throw new Error(`SMTP AUTH LOGIN username rejected (${r2.raw}).`);
        }
        session.write(`${Buffer.from(password, "utf8").toString("base64")}\r\n`);
        const r3 = await session.readSmtpReply(timeoutMs);
        if (r3.code !== 235) {
          throw new Error(`SMTP AUTH LOGIN authentication failed (${r3.raw}).`);
        }
        authUsed = "LOGIN";
      };

      if (requestedAuth === "plain") {
        await tryAuthPlain();
      } else if (requestedAuth === "login") {
        await tryAuthLogin();
      } else if (hasPlain) {
        const okPlain = await tryAuthPlain();
        if (!okPlain) await tryAuthLogin();
      } else {
        await tryAuthLogin();
      }
    }

    if (options.verifyOnly) {
      session.write("QUIT\r\n");
      await session.readSmtpReply(timeoutMs).catch(() => undefined);
      session.close();
      return {
        ok: true,
        detail: `Verified SMTP connection to ${safeHost}:${options.port} (${authUsed})`,
        code: 235,
        tlsUpgraded,
        authUsed,
      };
    }

    const from = sanitizeHeaderValue(options.from);
    session.write(`MAIL FROM:<${from}>\r\n`);
    const mailFromRes = await session.readSmtpReply(timeoutMs);
    if (mailFromRes.code !== 250) {
      throw new Error(`SMTP MAIL FROM rejected (${mailFromRes.raw}).`);
    }

    const toList = (Array.isArray(options.to) ? options.to : [options.to])
      .map(sanitizeHeaderValue)
      .filter(Boolean);
    const allRecipients = [
      ...toList,
      ...(options.cc ?? []).map(sanitizeHeaderValue).filter(Boolean),
      ...(options.bcc ?? []).map(sanitizeHeaderValue).filter(Boolean),
    ];
    if (allRecipients.length === 0) {
      throw new Error("At least one recipient address is required.");
    }

    for (const rcpt of allRecipients) {
      session.write(`RCPT TO:<${rcpt}>\r\n`);
      const rcptRes = await session.readSmtpReply(timeoutMs);
      if (rcptRes.code !== 250 && rcptRes.code !== 251) {
        throw new Error(`SMTP RCPT TO <${rcpt}> rejected (${rcptRes.raw}).`);
      }
    }

    session.write("DATA\r\n");
    const dataRes = await session.readSmtpReply(timeoutMs);
    if (dataRes.code !== 354) {
      throw new Error(`SMTP DATA command rejected (${dataRes.raw}).`);
    }

    const rfc2822 = buildRfc2822Email({
      from,
      to: toList,
      cc: options.cc,
      replyTo: options.replyTo,
      subject: options.subject,
      body: options.body,
    }).replace(/^\./gm, "..");

    session.write(`${rfc2822}\r\n.\r\n`);
    const queuedRes = await session.readSmtpReply(timeoutMs);
    if (queuedRes.code !== 250) {
      throw new Error(`SMTP failed to queue message (${queuedRes.raw}).`);
    }

    session.write("QUIT\r\n");
    await session.readSmtpReply(timeoutMs).catch(() => undefined);
    session.close();

    return {
      ok: true,
      detail: `Sent email via SMTP (${safeHost}:${options.port}) to ${toList.join(", ")}`,
      code: queuedRes.code,
      tlsUpgraded,
      authUsed,
    };
  } catch (err) {
    session.destroy();
    throw new Error(redactSecrets(err instanceof Error ? err.message : "SMTP operation failed."));
  }
}

// ── Native Node net/tls IMAP4rev1 Client ──────────────────────────────────────

export interface ImapConfig {
  host: string;
  port: number;
  secure?: MailSecurityMode;
  rejectUnauthorized?: boolean;
  allowLocalhost?: boolean;
  username: string;
  password: string;
  timeoutMs?: number;
}

export interface ImapFolderInfo {
  name: string;
  flags: string[];
  delimiter: string;
}

export interface ImapMessageDetail {
  id: number;
  flags: string[];
  subject: string;
  from: string;
  to: string;
  date: string;
  body: string;
  raw: string;
}

function escapeImapQuoted(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

class ImapClientSession {
  private socket: net.Socket | tls.TLSSocket;
  private rxBuf: Buffer = Buffer.alloc(0);
  private closed = false;
  private errorReason: Error | null = null;
  private notifyData: (() => void) | null = null;
  private tagCounter = 1;

  constructor(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    this.attach(socket);
  }

  private attach(sock: net.Socket | tls.TLSSocket) {
    sock.on("data", (chunk: Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      this.rxBuf = Buffer.concat([this.rxBuf, buf]);
      const fn = this.notifyData;
      this.notifyData = null;
      fn?.();
    });
    sock.on("error", (err) => {
      this.errorReason = err;
      const fn = this.notifyData;
      this.notifyData = null;
      fn?.();
    });
    sock.on("timeout", () => {
      this.errorReason = new Error("IMAP connection timed out.");
      const fn = this.notifyData;
      this.notifyData = null;
      fn?.();
    });
    sock.on("close", () => {
      this.closed = true;
      const fn = this.notifyData;
      this.notifyData = null;
      fn?.();
    });
  }

  private waitForMore(timeoutMs: number): Promise<void> {
    if (this.errorReason) return Promise.reject(this.errorReason);
    if (this.closed) return Promise.reject(new Error("IMAP connection closed."));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.notifyData = null;
        reject(new Error(`IMAP timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      this.notifyData = () => {
        clearTimeout(timer);
        if (this.errorReason) reject(this.errorReason);
        else resolve();
      };
    });
  }

  private async readLine(timeoutMs: number): Promise<string> {
    while (true) {
      const lfIdx = this.rxBuf.indexOf(0x0a);
      if (lfIdx !== -1) {
        const lineBuf = this.rxBuf.subarray(0, lfIdx);
        this.rxBuf = this.rxBuf.subarray(lfIdx + 1);
        return lineBuf.toString("utf8").replace(/\r$/, "");
      }
      await this.waitForMore(timeoutMs);
    }
  }

  private async readBytes(byteLen: number, timeoutMs: number): Promise<Buffer> {
    while (this.rxBuf.length < byteLen) {
      await this.waitForMore(timeoutMs);
    }
    const slice = this.rxBuf.subarray(0, byteLen);
    this.rxBuf = this.rxBuf.subarray(byteLen);
    return slice;
  }

  async readGreeting(timeoutMs: number): Promise<string> {
    const line = await this.readLine(timeoutMs);
    if (!line.startsWith("* OK") && !line.startsWith("* PREAUTH")) {
      throw new Error(`IMAP server greeting rejected (${line}).`);
    }
    return line;
  }

  async command(
    cmd: string,
    timeoutMs: number,
  ): Promise<{ tag: string; status: "OK" | "NO" | "BAD"; text: string; untagged: Array<{ line: string; literals: string[] }> }> {
    const tag = `A${String(this.tagCounter++).padStart(4, "0")}`;
    this.socket.write(`${tag} ${cmd}\r\n`);

    const untagged: Array<{ line: string; literals: string[] }> = [];
    while (true) {
      let line = await this.readLine(timeoutMs);
      const literals: string[] = [];

      while (true) {
        const litMatch = line.match(/\{(\d+)\}$/);
        if (!litMatch) break;
        const size = Number(litMatch[1]);
        const litBuf = await this.readBytes(size, timeoutMs);
        literals.push(litBuf.toString("utf8"));
        const contLine = await this.readLine(timeoutMs);
        line = `${line}\n${contLine}`;
      }

      const tagMatch = line.match(new RegExp(`^${tag}\\s+(OK|NO|BAD)\\s*(.*)$`, "i"));
      if (tagMatch) {
        return {
          tag,
          status: tagMatch[1].toUpperCase() as "OK" | "NO" | "BAD",
          text: tagMatch[2] ?? "",
          untagged,
        };
      }
      untagged.push({ line, literals });
    }
  }

  async upgradeToTls(host: string, rejectUnauthorized: boolean, timeoutMs: number): Promise<void> {
    const prevSocket = this.socket;
    prevSocket.removeAllListeners("data");
    prevSocket.removeAllListeners("error");
    prevSocket.removeAllListeners("timeout");
    prevSocket.removeAllListeners("close");
    this.rxBuf = Buffer.alloc(0);

    const tlsSocket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const upgraded = tls.connect({
        socket: prevSocket,
        servername: host,
        rejectUnauthorized,
        timeout: timeoutMs,
      });
      upgraded.once("secureConnect", () => resolve(upgraded));
      upgraded.once("error", reject);
    });

    this.socket = tlsSocket;
    this.attach(tlsSocket);
  }

  close(): void {
    try {
      this.socket.end();
    } catch {
      /* ignore */
    }
  }

  destroy(): void {
    try {
      this.socket.destroy();
    } catch {
      /* ignore */
    }
  }
}

async function withImapSession<T>(
  cfg: ImapConfig,
  fn: (client: ImapClientSession, timeoutMs: number) => Promise<T>,
): Promise<T> {
  const safeHost = assertSafeMailHost(cfg.host, cfg.allowLocalhost);
  const timeoutMs = Math.min(Math.max(cfg.timeoutMs ?? 15_000, 1000), 60_000);
  const security: MailSecurityMode = cfg.secure ?? (cfg.port === 993 ? "tls" : "plain");
  const rejectUnauthorized = cfg.rejectUnauthorized ?? !isLoopbackHost(safeHost);

  const rawSock = await connectRawSocket({
    host: safeHost,
    port: cfg.port,
    useTls: security === "tls",
    rejectUnauthorized,
    timeoutMs,
  });

  const client = new ImapClientSession(rawSock);
  try {
    await client.readGreeting(timeoutMs);

    if (security === "starttls") {
      const startTlsRes = await client.command("STARTTLS", timeoutMs);
      if (startTlsRes.status !== "OK") {
        throw new Error(`IMAP STARTTLS failed (${startTlsRes.text}).`);
      }
      await client.upgradeToTls(safeHost, rejectUnauthorized, timeoutMs);
    }

    const loginRes = await client.command(
      `LOGIN "${escapeImapQuoted(cfg.username)}" "${escapeImapQuoted(cfg.password)}"`,
      timeoutMs,
    );
    if (loginRes.status !== "OK") {
      throw new Error(`IMAP authentication failed (${loginRes.text}).`);
    }

    const out = await fn(client, timeoutMs);
    await client.command("LOGOUT", 4000).catch(() => undefined);
    client.close();
    return out;
  } catch (err) {
    client.destroy();
    throw new Error(redactSecrets(err instanceof Error ? err.message : "IMAP operation failed."));
  }
}

export async function listImapFolders(cfg: ImapConfig): Promise<ImapFolderInfo[]> {
  return withImapSession(cfg, async (client, timeoutMs) => {
    const res = await client.command('LIST "" "*"', timeoutMs);
    if (res.status !== "OK") {
      throw new Error(`IMAP LIST failed (${res.text}).`);
    }
    const folders: ImapFolderInfo[] = [];
    for (const item of res.untagged) {
      const m = item.line.match(/^\*\s+LIST\s+\(([^)]*)\)\s+(?:"([^"]*)"|NIL)\s+(?:"([^"]*)"|([^\r\n]+))$/i);
      if (!m) continue;
      const flags = m[1].split(/\s+/).filter(Boolean);
      const delimiter = m[2] ?? "/";
      const name = (m[3] ?? m[4] ?? "").trim();
      if (name) folders.push({ name, flags, delimiter });
    }
    return folders;
  });
}

export async function searchImapMessages(
  cfg: ImapConfig,
  options: { mailbox?: string; criteria?: string; limit?: number } = {},
): Promise<{ mailbox: string; messageIds: number[] }> {
  const mailbox = options.mailbox?.trim() || "INBOX";
  const criteria = options.criteria?.trim() || "ALL";
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);

  return withImapSession(cfg, async (client, timeoutMs) => {
    const sel = await client.command(`SELECT "${escapeImapQuoted(mailbox)}"`, timeoutMs);
    if (sel.status !== "OK") {
      throw new Error(`IMAP SELECT ${mailbox} failed (${sel.text}).`);
    }
    const searchRes = await client.command(`SEARCH ${criteria}`, timeoutMs);
    if (searchRes.status !== "OK") {
      throw new Error(`IMAP SEARCH failed (${searchRes.text}).`);
    }
    const ids: number[] = [];
    for (const item of searchRes.untagged) {
      const m = item.line.match(/^\*\s+SEARCH(?:\s+(.*))?$/i);
      if (!m || !m[1]) continue;
      for (const tok of m[1].trim().split(/\s+/)) {
        const num = Number(tok);
        if (Number.isInteger(num) && num > 0) ids.push(num);
      }
    }
    return {
      mailbox,
      messageIds: ids.slice(-limit).reverse(),
    };
  });
}

function parseRawRfc2822Headers(raw: string): {
  subject: string;
  from: string;
  to: string;
  date: string;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  const sep = normalized.indexOf("\n\n");
  const headerPart = sep === -1 ? normalized : normalized.slice(0, sep);
  const bodyPart = sep === -1 ? "" : normalized.slice(sep + 2);

  const unfolded = headerPart.replace(/\n[ \t]+/g, " ");
  const headers = new Map<string, string>();
  for (const line of unfolded.split("\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const k = line.slice(0, colon).trim().toLowerCase();
    const v = line.slice(colon + 1).trim();
    if (!headers.has(k)) headers.set(k, v);
  }

  return {
    subject: headers.get("subject") ?? "",
    from: headers.get("from") ?? "",
    to: headers.get("to") ?? "",
    date: headers.get("date") ?? "",
    body: bodyPart.trim(),
  };
}

export async function readImapMessage(
  cfg: ImapConfig,
  options: { mailbox?: string; messageId: number },
): Promise<ImapMessageDetail> {
  const mailbox = options.mailbox?.trim() || "INBOX";
  const messageId = Math.max(1, Math.floor(options.messageId));

  return withImapSession(cfg, async (client, timeoutMs) => {
    const sel = await client.command(`SELECT "${escapeImapQuoted(mailbox)}"`, timeoutMs);
    if (sel.status !== "OK") {
      throw new Error(`IMAP SELECT ${mailbox} failed (${sel.text}).`);
    }

    let fetchRes = await client.command(`FETCH ${messageId} (FLAGS BODY.PEEK[])`, timeoutMs);
    if (fetchRes.status !== "OK") {
      fetchRes = await client.command(`FETCH ${messageId} (FLAGS RFC822)`, timeoutMs);
    }
    if (fetchRes.status !== "OK") {
      throw new Error(`IMAP FETCH ${messageId} failed (${fetchRes.text}).`);
    }

    const fetchItem = fetchRes.untagged.find((u) => /^\*\s+\d+\s+FETCH\b/i.test(u.line));
    if (!fetchItem) {
      throw new Error(`IMAP message ${messageId} not found in ${mailbox}.`);
    }

    const flagsMatch = fetchItem.line.match(/FLAGS\s+\(([^)]*)\)/i);
    const flags = flagsMatch ? flagsMatch[1].split(/\s+/).filter(Boolean) : [];
    const raw = fetchItem.literals[0] ?? "";
    const parsed = parseRawRfc2822Headers(raw);

    return {
      id: messageId,
      flags,
      subject: redactSecrets(parsed.subject),
      from: redactSecrets(parsed.from),
      to: redactSecrets(parsed.to),
      date: parsed.date,
      body: redactSecrets(parsed.body),
      raw: redactSecrets(raw),
    };
  });
}

// ── Plugin SDK Tool Definitions ───────────────────────────────────────────────

const SendEmailInputSchema = z.object({
  to: z.string().trim().min(3, "Recipient email address is required.").max(320),
  subject: z.string().trim().min(1, "Subject is required.").max(400),
  body: z.string().trim().min(1, "Body is required.").max(50_000),
  from: z.string().trim().max(320).optional(),
  cc: z.array(z.string().trim().min(3)).max(20).optional(),
  replyTo: z.string().trim().max(320).optional(),
  // Optional overrides for local SMTP protocol testing / custom servers
  host: z.string().trim().max(255).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  secure: z.enum(["tls", "starttls", "plain"]).optional(),
  username: z.string().trim().max(320).optional(),
  password: z.string().max(500).optional(),
  authMethod: z.enum(["auto", "plain", "login", "none"]).optional(),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

const ListFoldersInputSchema = z.object({
  host: z.string().trim().max(255).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  secure: z.enum(["tls", "starttls", "plain"]).optional(),
  username: z.string().trim().max(320).optional(),
  password: z.string().max(500).optional(),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

const SearchMessagesInputSchema = z.object({
  mailbox: z.string().trim().max(120).optional().default("INBOX"),
  query: z.string().trim().max(300).optional().default("ALL"),
  limit: z.number().int().min(1).max(50).optional().default(15),
  host: z.string().trim().max(255).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  secure: z.enum(["tls", "starttls", "plain"]).optional(),
  username: z.string().trim().max(320).optional(),
  password: z.string().max(500).optional(),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

const ReadMessageInputSchema = z.object({
  messageId: z.union([z.number().int().positive(), z.string().trim().min(1)]),
  mailbox: z.string().trim().max(120).optional().default("INBOX"),
  host: z.string().trim().max(255).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  secure: z.enum(["tls", "starttls", "plain"]).optional(),
  username: z.string().trim().max(320).optional(),
  password: z.string().max(500).optional(),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

function resolveEmailCreds(ctx: {
  authMethod?: string;
  accountEmail?: string;
  credentials: Record<string, unknown>;
  config: Record<string, unknown>;
}) {
  const accessToken = String(ctx.credentials.accessToken ?? ctx.credentials.token ?? "").trim();
  const smtpHost = String(ctx.config.smtpHost ?? ctx.credentials.smtpHost ?? (ctx.authMethod === "smtp_app_password" ? "smtp.gmail.com" : "")).trim();
  const smtpPort = Number(ctx.config.smtpPort ?? ctx.credentials.smtpPort ?? (ctx.authMethod === "smtp_app_password" ? 465 : 587));
  const smtpSecure = (ctx.config.smtpSecure ?? ctx.credentials.smtpSecure) as MailSecurityMode | undefined;
  const imapHost = String(ctx.config.imapHost ?? ctx.credentials.imapHost ?? (ctx.authMethod === "smtp_app_password" ? "imap.gmail.com" : "")).trim();
  const imapPort = Number(ctx.config.imapPort ?? ctx.credentials.imapPort ?? 993);
  const imapSecure = (ctx.config.imapSecure ?? ctx.credentials.imapSecure) as MailSecurityMode | undefined;
  const username = String(ctx.credentials.username ?? ctx.accountEmail ?? "").trim();
  const password = String(ctx.credentials.password ?? ctx.credentials.appPassword ?? "").trim();
  const from = String(ctx.config.from ?? ctx.accountEmail ?? username ?? "").trim();
  return { accessToken, smtpHost, smtpPort, smtpSecure, imapHost, imapPort, imapSecure, username, password, from };
}

const sendEmailTool: PluginToolSpec<typeof SendEmailInputSchema> = {
  name: "send_email",
  qualifiedName: "email.send_email",
  description: "Send an email via native SMTP (HELO/EHLO, STARTTLS/TLS, AUTH PLAIN/LOGIN) or Gmail OAuth2 REST API.",
  inputSchema: SendEmailInputSchema,
  authorityLevel: 4,
  requiresApproval: true,
  execute: async (input, ctx) => {
    const creds = resolveEmailCreds(ctx);
    const useSmtp = Boolean(input.host || creds.smtpHost || (creds.username && creds.password && !creds.accessToken));

    if (useSmtp) {
      const host = input.host || creds.smtpHost || "smtp.gmail.com";
      const port = input.port ?? (Number.isFinite(creds.smtpPort) && creds.smtpPort > 0 ? creds.smtpPort : 465);
      const from = input.from || creds.from || creds.username || "noreply@thryvexa.local";
      ctx.log(`Sending SMTP email via ${host}:${port} to ${input.to}`);
      const res = await sendSmtpEmail({
        host,
        port,
        secure: input.secure ?? creds.smtpSecure,
        allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined),
        rejectUnauthorized: ctx.config.rejectUnauthorized as boolean | undefined,
        authMethod: input.authMethod,
        username: input.username ?? creds.username,
        password: input.password ?? creds.password,
        from,
        to: input.to,
        cc: input.cc,
        replyTo: input.replyTo,
        subject: input.subject,
        body: input.body,
        timeoutMs: ctx.timeoutMs,
      });
      return { ok: true, summary: res.detail, data: redactUnknown(res) };
    }

    if (!creds.accessToken) {
      const err = "Email credentials missing: configure SMTP host/password or Gmail OAuth2 access token.";
      return { ok: false, summary: err, error: err };
    }

    const base = resolvePluginApiBaseUrl(input.apiBaseUrl, ctx.config, DEFAULT_GMAIL_API_BASE);
    const safeBase = await validatePluginUrl(base, {
      allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
    });

    const rawMime = buildRfc2822Email({
      from: input.from || creds.from || "me",
      to: input.to,
      cc: input.cc,
      replyTo: input.replyTo,
      subject: input.subject,
      body: input.body,
    });
    const encodedRaw = Buffer.from(rawMime, "utf8").toString("base64url");

    ctx.log(`Sending email via Gmail REST API (${safeBase}) to ${input.to}`);
    const res = await ctx.fetchImpl(`${safeBase}/gmail/v1/users/me/messages/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${creds.accessToken}`,
      },
      body: JSON.stringify({ raw: encodedRaw }),
      signal: ctx.signal,
    });
    const json = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
    if (!res.ok) {
      const err = redactSecrets(json.error?.message || `Gmail API returned HTTP ${res.status}.`);
      return { ok: false, summary: err, error: err };
    }
    return {
      ok: true,
      summary: `Sent email via Gmail API to ${input.to} (id: ${json.id ?? "ok"}).`,
      data: redactUnknown(json),
    };
  },
};

const listFoldersTool: PluginToolSpec<typeof ListFoldersInputSchema> = {
  name: "list_folders",
  qualifiedName: "email.list_folders",
  description: "List email folders/mailboxes via native IMAP4rev1 or Gmail labels API.",
  inputSchema: ListFoldersInputSchema,
  authorityLevel: 2,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const creds = resolveEmailCreds(ctx);
    const useImap = Boolean(input.host || creds.imapHost || (creds.username && creds.password && !creds.accessToken));

    if (useImap) {
      const host = input.host || creds.imapHost;
      if (!host) {
        return { ok: false, summary: "IMAP host is required.", error: "IMAP host is required." };
      }
      const port = input.port ?? (Number.isFinite(creds.imapPort) && creds.imapPort > 0 ? creds.imapPort : 993);
      ctx.log(`Listing IMAP folders on ${host}:${port}`);
      const folders = await listImapFolders({
        host,
        port,
        secure: input.secure ?? creds.imapSecure,
        allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined),
        rejectUnauthorized: ctx.config.rejectUnauthorized as boolean | undefined,
        username: input.username ?? creds.username,
        password: input.password ?? creds.password,
        timeoutMs: ctx.timeoutMs,
      });
      return {
        ok: true,
        summary: `Loaded ${folders.length} IMAP folder(s).`,
        data: { folders },
      };
    }

    if (!creds.accessToken) {
      return { ok: false, summary: "Email IMAP or Gmail OAuth2 credentials required.", error: "Missing credentials." };
    }
    const base = resolvePluginApiBaseUrl(input.apiBaseUrl, ctx.config, DEFAULT_GMAIL_API_BASE);
    const safeBase = await validatePluginUrl(base, {
      allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
    });
    const res = await ctx.fetchImpl(`${safeBase}/gmail/v1/users/me/labels`, {
      headers: { Authorization: `Bearer ${creds.accessToken}` },
      signal: ctx.signal,
    });
    const json = (await res.json().catch(() => ({}))) as { labels?: unknown[]; error?: { message?: string } };
    if (!res.ok) {
      const err = redactSecrets(json.error?.message || `Gmail labels API returned HTTP ${res.status}.`);
      return { ok: false, summary: err, error: err };
    }
    const labels = Array.isArray(json.labels) ? json.labels : [];
    return { ok: true, summary: `Loaded ${labels.length} Gmail label(s).`, data: redactUnknown({ folders: labels }) };
  },
};

const searchMessagesTool: PluginToolSpec<typeof SearchMessagesInputSchema> = {
  name: "search_messages",
  qualifiedName: "email.search_messages",
  description: "Search email messages via native IMAP4rev1 SEARCH or Gmail REST search.",
  inputSchema: SearchMessagesInputSchema,
  authorityLevel: 2,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const creds = resolveEmailCreds(ctx);
    const useImap = Boolean(input.host || creds.imapHost || (creds.username && creds.password && !creds.accessToken));

    if (useImap) {
      const host = input.host || creds.imapHost;
      if (!host) return { ok: false, summary: "IMAP host is required.", error: "IMAP host is required." };
      const port = input.port ?? (Number.isFinite(creds.imapPort) && creds.imapPort > 0 ? creds.imapPort : 993);
      ctx.log(`Searching IMAP ${input.mailbox} on ${host}:${port} (${input.query})`);
      const res = await searchImapMessages(
        {
          host,
          port,
          secure: input.secure ?? creds.imapSecure,
          allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined),
          rejectUnauthorized: ctx.config.rejectUnauthorized as boolean | undefined,
          username: input.username ?? creds.username,
          password: input.password ?? creds.password,
          timeoutMs: ctx.timeoutMs,
        },
        { mailbox: input.mailbox, criteria: input.query || "ALL", limit: input.limit },
      );
      return {
        ok: true,
        summary: `Found ${res.messageIds.length} message(s) in ${res.mailbox}.`,
        data: res,
      };
    }

    if (!creds.accessToken) {
      return { ok: false, summary: "Email IMAP or Gmail OAuth2 credentials required.", error: "Missing credentials." };
    }
    const base = resolvePluginApiBaseUrl(input.apiBaseUrl, ctx.config, DEFAULT_GMAIL_API_BASE);
    const safeBase = await validatePluginUrl(base, {
      allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
    });
    const qParam = input.query && input.query !== "ALL" ? `&q=${encodeURIComponent(input.query)}` : "";
    const res = await ctx.fetchImpl(
      `${safeBase}/gmail/v1/users/me/messages?maxResults=${input.limit}${qParam}`,
      {
        headers: { Authorization: `Bearer ${creds.accessToken}` },
        signal: ctx.signal,
      },
    );
    const json = (await res.json().catch(() => ({}))) as { messages?: unknown[]; error?: { message?: string } };
    if (!res.ok) {
      const err = redactSecrets(json.error?.message || `Gmail search API returned HTTP ${res.status}.`);
      return { ok: false, summary: err, error: err };
    }
    const messages = Array.isArray(json.messages) ? json.messages : [];
    return { ok: true, summary: `Found ${messages.length} Gmail message(s).`, data: redactUnknown({ messages }) };
  },
};

const readMessageTool: PluginToolSpec<typeof ReadMessageInputSchema> = {
  name: "read_message",
  qualifiedName: "email.read_message",
  description: "Read a specific email message by ID via native IMAP4rev1 FETCH or Gmail REST API.",
  inputSchema: ReadMessageInputSchema,
  authorityLevel: 2,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const creds = resolveEmailCreds(ctx);
    const useImap = Boolean(input.host || creds.imapHost || (creds.username && creds.password && !creds.accessToken));

    if (useImap) {
      const host = input.host || creds.imapHost;
      if (!host) return { ok: false, summary: "IMAP host is required.", error: "IMAP host is required." };
      const port = input.port ?? (Number.isFinite(creds.imapPort) && creds.imapPort > 0 ? creds.imapPort : 993);
      const numericId = Number(input.messageId);
      if (!Number.isInteger(numericId) || numericId <= 0) {
        return { ok: false, summary: "IMAP messageId must be a positive integer.", error: "Invalid IMAP messageId." };
      }
      ctx.log(`Fetching IMAP message #${numericId} from ${input.mailbox}`);
      const detail = await readImapMessage(
        {
          host,
          port,
          secure: input.secure ?? creds.imapSecure,
          allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined),
          rejectUnauthorized: ctx.config.rejectUnauthorized as boolean | undefined,
          username: input.username ?? creds.username,
          password: input.password ?? creds.password,
          timeoutMs: ctx.timeoutMs,
        },
        { mailbox: input.mailbox, messageId: numericId },
      );
      return {
        ok: true,
        summary: `Read message #${numericId}${detail.subject ? `: ${detail.subject}` : ""}`,
        data: redactUnknown(detail),
      };
    }

    if (!creds.accessToken) {
      return { ok: false, summary: "Email IMAP or Gmail OAuth2 credentials required.", error: "Missing credentials." };
    }
    const base = resolvePluginApiBaseUrl(input.apiBaseUrl, ctx.config, DEFAULT_GMAIL_API_BASE);
    const safeBase = await validatePluginUrl(base, {
      allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
    });
    const res = await ctx.fetchImpl(
      `${safeBase}/gmail/v1/users/me/messages/${encodeURIComponent(String(input.messageId))}?format=full`,
      {
        headers: { Authorization: `Bearer ${creds.accessToken}` },
        signal: ctx.signal,
      },
    );
    const json = (await res.json().catch(() => ({}))) as { id?: string; snippet?: string; error?: { message?: string } };
    if (!res.ok) {
      const err = redactSecrets(json.error?.message || `Gmail message fetch returned HTTP ${res.status}.`);
      return { ok: false, summary: err, error: err };
    }
    return {
      ok: true,
      summary: `Read Gmail message ${json.id ?? input.messageId}`,
      data: redactUnknown(json),
    };
  },
};

export const emailPluginAdapter: ThryvexaPluginAdapter = {
  id: "email",
  name: "Email (SMTP / IMAP / Gmail)",
  description: "Send emails over native TLS/STARTTLS SMTP or Gmail OAuth2, and read folders/messages over native IMAP4rev1.",
  connectorIds: ["email", "gmail"],
  tools: [sendEmailTool, listFoldersTool, searchMessagesTool, readMessageTool],
  verifyConnection: async (ctx) => {
    const creds = resolveEmailCreds(ctx);
    if (creds.smtpHost && creds.username && creds.password) {
      const res = await sendSmtpEmail({
        host: creds.smtpHost,
        port: Number.isFinite(creds.smtpPort) && creds.smtpPort > 0 ? creds.smtpPort : 465,
        secure: creds.smtpSecure,
        allowLocalhost: ctx.config.allowLocalhost as boolean | undefined,
        rejectUnauthorized: ctx.config.rejectUnauthorized as boolean | undefined,
        username: creds.username,
        password: creds.password,
        from: creds.from || creds.username,
        to: creds.from || creds.username,
        subject: "verify",
        body: "verify",
        verifyOnly: true,
        timeoutMs: ctx.timeoutMs,
      });
      return {
        ok: res.ok,
        pluginId: "email",
        detail: res.detail,
        accountLabel: creds.username,
      };
    }
    if (creds.accessToken) {
      const base = resolvePluginApiBaseUrl(undefined, ctx.config, DEFAULT_GMAIL_API_BASE);
      const safeBase = await validatePluginUrl(base, {
        allowLocalhost: (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
      });
      const res = await ctx.fetchImpl(`${safeBase}/gmail/v1/users/me/profile`, {
        headers: { Authorization: `Bearer ${creds.accessToken}` },
        signal: ctx.signal,
      });
      const json = (await res.json().catch(() => ({}))) as { emailAddress?: string; error?: { message?: string } };
      if (!res.ok) {
        return {
          ok: false,
          pluginId: "email",
          detail: redactSecrets(json.error?.message || `Gmail verification failed (HTTP ${res.status}).`),
        };
      }
      return {
        ok: true,
        pluginId: "email",
        detail: `Verified Gmail OAuth2 (${json.emailAddress || creds.from || "connected"})`,
        accountLabel: json.emailAddress || creds.from,
      };
    }
    return {
      ok: false,
      pluginId: "email",
      detail: "No SMTP/IMAP or Gmail OAuth2 credentials configured.",
    };
  },
};

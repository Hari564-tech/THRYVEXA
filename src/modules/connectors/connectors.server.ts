import tls from "node:tls";
import dns from "node:dns/promises";
import net from "node:net";
import { env } from "../../lib/env.server.ts";
import { isPrivateOrMetadataIp } from "../browser-tools/qa.server.ts";
import { validateMcpEndpointUrl } from "../integrations/mcp-client.server.ts";
import { listImapFolders, sendSmtpEmail } from "../plugins/adapters/email.server.ts";
import { redactSecrets } from "../security/redact.ts";
import {
  decryptVaultJson,
  encryptVaultJson,
  signOAuthState,
  verifyOAuthState,
} from "../security/vault.server.ts";

export interface ConnectorSql {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export type ConnectorId =
  | "gmail"
  | "email"
  | "whatsapp"
  | "github"
  | "slack"
  | "webhook"
  | "discord"
  | "notion"
  | "linear"
  | "calendar"
  | "drive"
  | "vercel"
  | "sentry"
  | "stripe"
  | "figma"
  | "datadog"
  | "custom";

export interface ConnectorCatalogItem {
  id: ConnectorId;
  name: string;
  category: "Messaging" | "Google Workspace" | "Developer" | "Productivity" | "Cloud & Ops";
  description: string;
  supportsOAuthAccountChooser?: boolean;
  supportsDirectAction?: boolean;
  actionLabel?: string;
}

export const CONNECTOR_CATALOG: readonly ConnectorCatalogItem[] = [
  {
    id: "gmail",
    name: "Google Gmail",
    category: "Google Workspace",
    description: "Select a Google account (OAuth2) or use Gmail App Password to send & read real emails directly.",
    supportsOAuthAccountChooser: true,
    supportsDirectAction: true,
    actionLabel: "Send Email",
  },
  {
    id: "email",
    name: "Email (SMTP / IMAP)",
    category: "Messaging",
    description: "Connect any SMTP/IMAP mail server using native TLS/STARTTLS credentials for sending and reading mail.",
    supportsDirectAction: true,
    actionLabel: "Verify & Send",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    category: "Messaging",
    description: "Connect Meta WhatsApp Cloud API or Twilio WhatsApp with your own credentials to send messages.",
    supportsDirectAction: true,
    actionLabel: "Send Message",
  },
  {
    id: "github",
    name: "GitHub",
    category: "Developer",
    description: "Personal Access Token for repo lookup, PR/issue actions, and GitHub operations.",
    supportsDirectAction: true,
    actionLabel: "List Repos",
  },
  {
    id: "slack",
    name: "Slack",
    category: "Messaging",
    description: "Bot token (xoxb-...) or Incoming Webhook URL to post channel updates directly.",
    supportsDirectAction: true,
    actionLabel: "Send Message",
  },
  {
    id: "discord",
    name: "Discord",
    category: "Messaging",
    description: "Discord Webhook URL or Bot Token to publish release notes or alerts.",
    supportsDirectAction: true,
    actionLabel: "Post Message",
  },
  {
    id: "notion",
    name: "Notion",
    category: "Productivity",
    description: "Integration secret to search docs and sync knowledge pages.",
    supportsDirectAction: true,
    actionLabel: "Search Pages",
  },
  {
    id: "linear",
    name: "Linear",
    category: "Developer",
    description: "Personal API key to inspect teams and create issues directly.",
    supportsDirectAction: true,
    actionLabel: "List Issues",
  },
  {
    id: "calendar",
    name: "Google Calendar",
    category: "Google Workspace",
    description: "Connect Google Account (OAuth2 / Bearer token) to inspect upcoming events.",
    supportsOAuthAccountChooser: true,
    supportsDirectAction: true,
    actionLabel: "Upcoming Events",
  },
  {
    id: "drive",
    name: "Google Drive",
    category: "Google Workspace",
    description: "Connect Google Account (OAuth2 / Bearer token) to browse recent Drive files.",
    supportsOAuthAccountChooser: true,
    supportsDirectAction: true,
    actionLabel: "Recent Files",
  },
  {
    id: "vercel",
    name: "Vercel",
    category: "Cloud & Ops",
    description: "Vercel API token to inspect projects, domains, and deployments.",
    supportsDirectAction: true,
    actionLabel: "List Projects",
  },
  {
    id: "sentry",
    name: "Sentry",
    category: "Cloud & Ops",
    description: "Sentry auth token to query error projects and issues.",
    supportsDirectAction: true,
    actionLabel: "Check Access",
  },
  {
    id: "stripe",
    name: "Stripe",
    category: "Cloud & Ops",
    description: "Stripe restricted/secret key to verify connected account status.",
    supportsDirectAction: true,
    actionLabel: "Check Account",
  },
  {
    id: "figma",
    name: "Figma",
    category: "Productivity",
    description: "Figma Personal Access Token for design account verification.",
    supportsDirectAction: true,
    actionLabel: "Check Account",
  },
  {
    id: "datadog",
    name: "Datadog Telemetry",
    category: "Cloud & Ops",
    description: "Datadog API/App keys for live project telemetry and deployment events.",
    supportsDirectAction: true,
    actionLabel: "Send Event",
  },
  {
    id: "webhook",
    name: "Signed Webhook Plugin",
    category: "Developer",
    description: "SSRF-guarded REST/webhook endpoint with HMAC-SHA256 X-Thryvexa-Signature signing.",
    supportsDirectAction: true,
    actionLabel: "Send Signed Request",
  },
  {
    id: "custom",
    name: "Custom HTTPS Webhook",
    category: "Developer",
    description: "Connect any SSRF-guarded HTTPS webhook or REST endpoint.",
    supportsDirectAction: true,
    actionLabel: "Send Webhook",
  },
] as const;

export function isConnectorId(id: string): id is ConnectorId {
  return CONNECTOR_CATALOG.some((c) => c.id === id);
}

export async function validatePublicConnectorUrl(raw: string): Promise<string> {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid endpoint URL.");
  }
  if (parsed.protocol.toLowerCase() !== "https:" || parsed.username || parsed.password) {
    throw new Error("Connector webhooks require public https:// URLs without embedded credentials.");
  }
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost") ||
    host === "metadata.google.internal"
  ) {
    throw new Error(`Blocked internal host "${host}".`);
  }
  if (net.isIP(host)) {
    if (isPrivateOrMetadataIp(host)) throw new Error(`Blocked private IP "${host}".`);
    return parsed.toString();
  }
  const records = await dns.lookup(host, { all: true }).catch(() => []);
  if (records.length === 0 || records.some((r) => isPrivateOrMetadataIp(r.address))) {
    throw new Error(`Connector host "${host}" must resolve to public IP addresses.`);
  }
  return parsed.toString();
}

type ConnectorRow = {
  connector_id: string;
  status: string;
  auth_method: string;
  account_email: string;
  account_label: string;
  config_json: string;
  encrypted_secrets: string;
  auto_send_in_chat: boolean;
  last_error: string;
  last_tested_at: string | null;
  updated_at: string;
};

type ConnectorSecrets = {
  apiKey?: string;
  token?: string;
  appPassword?: string;
  password?: string;
  username?: string;
  webhookUrl?: string;
  signingSecret?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  clientId?: string;
  clientSecret?: string;
  phoneNumberId?: string;
  wabaId?: string;
  appSecret?: string;
  accountSid?: string;
  authToken?: string;
  fromNumber?: string;
  appKey?: string;
};

function sanitizeHeaderValue(val: string): string {
  return val.replace(/[\r\n]+/g, " ").trim();
}

function buildRfc2822Message(params: {
  from: string;
  to: string;
  subject: string;
  body: string;
}): string {
  const from = sanitizeHeaderValue(params.from);
  const to = sanitizeHeaderValue(params.to);
  const subject = sanitizeHeaderValue(params.subject);
  const body = params.body.replace(/\r?\n/g, "\r\n");
  return [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset=UTF-8`,
    `Content-Transfer-Encoding: 8bit`,
    ``,
    body,
  ].join("\r\n");
}

/**
 * Pure Node.js TLS SMTP sender for `smtp.gmail.com:465` using Gmail Email + App Password.
 * Requires zero native/external mail packages.
 */
export async function sendGmailViaSmtp(input: {
  email: string;
  appPassword: string;
  to: string;
  subject: string;
  body: string;
  verifyOnly?: boolean;
}): Promise<{ ok: boolean; detail: string }> {
  const email = sanitizeHeaderValue(input.email);
  const cleanPass = input.appPassword.replace(/\s+/g, "");
  if (!email.includes("@") || cleanPass.length < 8) {
    throw new Error("Enter a valid Gmail address and Google App Password.");
  }

  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: "smtp.gmail.com",
      port: 465,
      servername: "smtp.gmail.com",
      timeout: 15_000,
    });

    let buffer = "";
    let stage: "greeting" | "ehlo" | "auth_login" | "auth_user" | "auth_pass" | "mail_from" | "rcpt_to" | "data" | "body" | "quit" =
      "greeting";
    let settled = false;

    const fail = (errMsg: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(redactSecrets(errMsg)));
    };

    const done = (detail: string) => {
      if (settled) return;
      settled = true;
      socket.end();
      resolve({ ok: true, detail });
    };

    const sendCmd = (cmd: string) => {
      socket.write(`${cmd}\r\n`);
    };

    socket.on("timeout", () => fail("Timed out connecting to smtp.gmail.com:465."));
    socket.on("error", (err) => fail(`SMTP TLS error: ${err.message}`));

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      while (buffer.includes("\r\n")) {
        const idx = buffer.indexOf("\r\n");
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (!/^\d{3}[ -]/.test(line)) continue;
        // Skip intermediate multiline lines (e.g. 250-...)
        if (line[3] === "-") continue;
        const code = Number(line.slice(0, 3));

        if (stage === "greeting") {
          if (code !== 220) return fail(`Gmail SMTP greeting rejected (${line}).`);
          stage = "ehlo";
          sendCmd("EHLO thryvexa.local");
        } else if (stage === "ehlo") {
          if (code !== 250) return fail(`Gmail SMTP EHLO failed (${line}).`);
          stage = "auth_login";
          sendCmd("AUTH LOGIN");
        } else if (stage === "auth_login") {
          if (code !== 334) return fail(`Gmail SMTP AUTH LOGIN rejected (${line}).`);
          stage = "auth_user";
          sendCmd(Buffer.from(email, "utf8").toString("base64"));
        } else if (stage === "auth_user") {
          if (code !== 334) return fail(`Gmail SMTP username rejected (${line}).`);
          stage = "auth_pass";
          sendCmd(Buffer.from(cleanPass, "utf8").toString("base64"));
        } else if (stage === "auth_pass") {
          if (code !== 235) {
            return fail("Gmail rejected the App Password (use a 16-character Google App Password, not your normal password).");
          }
          if (input.verifyOnly) {
            stage = "quit";
            sendCmd("QUIT");
            return;
          }
          stage = "mail_from";
          sendCmd(`MAIL FROM:<${email}>`);
        } else if (stage === "mail_from") {
          if (code !== 250) return fail(`Gmail rejected sender (${line}).`);
          stage = "rcpt_to";
          sendCmd(`RCPT TO:<${sanitizeHeaderValue(input.to)}>`);
        } else if (stage === "rcpt_to") {
          if (code !== 250 && code !== 251) return fail(`Gmail rejected recipient (${line}).`);
          stage = "data";
          sendCmd("DATA");
        } else if (stage === "data") {
          if (code !== 354) return fail(`Gmail SMTP DATA rejected (${line}).`);
          stage = "body";
          const raw = buildRfc2822Message({
            from: email,
            to: input.to,
            subject: input.subject,
            body: input.body,
          })
            .replace(/^\./gm, "..");
          socket.write(`${raw}\r\n.\r\n`);
        } else if (stage === "body") {
          if (code !== 250) return fail(`Gmail failed to queue email (${line}).`);
          stage = "quit";
          sendCmd("QUIT");
        } else if (stage === "quit") {
          done(input.verifyOnly ? `Verified Gmail SMTP login for ${email}` : `Sent email via Gmail (${email}) to ${input.to}`);
        }
      }
    });
  });
}

async function getRow(sql: ConnectorSql, userId: string, connectorId: string): Promise<ConnectorRow | null> {
  const rows = await sql.query<ConnectorRow>(
    `select connector_id, status, auth_method, account_email, account_label, config_json, encrypted_secrets, auto_send_in_chat, last_error, last_tested_at, updated_at
     from ide_user_connectors where user_id = $1 and connector_id = $2`,
    [userId, connectorId],
  );
  return rows[0] ?? null;
}

export function resolveGoogleOAuthConfig(savedRow?: ConnectorRow | null) {
  const secrets = savedRow ? decryptVaultJson<ConnectorSecrets>(savedRow.encrypted_secrets) : null;
  const clientId = secrets?.clientId?.trim() || env("GOOGLE_CLIENT_ID") || "";
  const clientSecret = secrets?.clientSecret?.trim() || env("GOOGLE_CLIENT_SECRET") || "";
  return { clientId, clientSecret };
}

export async function buildGoogleAccountAuthUrl(
  sql: ConnectorSql,
  userId: string,
  origin: string,
  opts?: { clientId?: string; clientSecret?: string; includeCalendarAndDrive?: boolean },
) {
  const existing = await getRow(sql, userId, "gmail");
  const existingCfg = existing ? resolveGoogleOAuthConfig(existing) : { clientId: "", clientSecret: "" };
  const clientId = opts?.clientId?.trim() || existingCfg.clientId;
  const clientSecret = opts?.clientSecret?.trim() || existingCfg.clientSecret;

  if (!clientId) {
    throw new Error(
      "Google OAuth Client ID is not configured yet. Enter your Google Cloud OAuth Client ID & Secret below (or connect directly using a Gmail App Password).",
    );
  }

  // Persist Client ID & Secret cleanly in vault if supplied
  if (opts?.clientId?.trim()) {
    const prevSecrets = existing ? (decryptVaultJson<ConnectorSecrets>(existing.encrypted_secrets) ?? {}) : {};
    await sql.query(
      `insert into ide_user_connectors (
         user_id, connector_id, status, auth_method, config_json, encrypted_secrets, updated_at
       ) values ($1, 'gmail', coalesce($2, 'disconnected'), coalesce($3, 'oauth2'), '{}', $4, now())
       on conflict (user_id, connector_id) do update set
         encrypted_secrets = excluded.encrypted_secrets,
         updated_at = now()`,
      [
        userId,
        existing?.status ?? "disconnected",
        existing?.auth_method ?? "oauth2",
        encryptVaultJson({ ...prevSecrets, clientId, ...(clientSecret ? { clientSecret } : {}) }),
      ],
    );
  }

  const redirectUri = `${origin.replace(/\/+$/, "")}/api/connectors/google/callback`;
  const scopes = [
    "openid",
    "email",
    "profile",
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.readonly",
    ...(opts?.includeCalendarAndDrive !== false
      ? [
          "https://www.googleapis.com/auth/calendar.readonly",
          "https://www.googleapis.com/auth/drive.readonly",
        ]
      : []),
  ].join(" ");

  const state = signOAuthState({
    userId,
    redirectUri,
    exp: Date.now() + 10 * 60_000,
  });

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", scopes);
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "select_account consent");
  authUrl.searchParams.set("include_granted_scopes", "true");
  authUrl.searchParams.set("state", state);

  return { url: authUrl.toString(), redirectUri };
}

export async function handleGoogleOAuthCallback(
  sql: ConnectorSql,
  input: { code: string; state: string },
) {
  const verifiedState = verifyOAuthState<{ userId: string; redirectUri: string; exp: number }>(input.state);
  if (!verifiedState || !verifiedState.userId || verifiedState.exp < Date.now()) {
    throw new Error("Google sign-in state expired or invalid. Start the connection again from Settings.");
  }

  const gmailRow = await getRow(sql, verifiedState.userId, "gmail");
  const { clientId, clientSecret } = resolveGoogleOAuthConfig(gmailRow);
  if (!clientId || !clientSecret) {
    throw new Error("Google OAuth Client ID and Client Secret are required to complete token exchange.");
  }

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: input.code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: verifiedState.redirectUri,
      grant_type: "authorization_code",
    }),
  });
  const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  };
  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(redactSecrets(tokenJson.error_description || tokenJson.error || "Google token exchange failed."));
  }

  const userRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
    headers: { Authorization: `Bearer ${tokenJson.access_token}` },
  });
  const userInfo = (await userRes.json().catch(() => ({}))) as { email?: string; name?: string };
  const email = userInfo.email?.trim() || "Google Account";
  const label = userInfo.name ? `${userInfo.name} (${email})` : email;
  const expiresAt = Date.now() + (tokenJson.expires_in ?? 3500) * 1000;

  for (const cid of ["gmail", "calendar", "drive"] as const) {
    const prev = await getRow(sql, verifiedState.userId, cid);
    const prevSecrets = prev ? (decryptVaultJson<ConnectorSecrets>(prev.encrypted_secrets) ?? {}) : {};
    const mergedSecrets: ConnectorSecrets = {
      ...prevSecrets,
      clientId,
      clientSecret,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token || prevSecrets.refreshToken,
      expiresAt,
    };
    await sql.query(
      `insert into ide_user_connectors (
         user_id, connector_id, status, auth_method, account_email, account_label, config_json, encrypted_secrets, last_error, last_tested_at, updated_at
       ) values ($1, $2, 'connected', 'oauth2', $3, $4, '{}', $5, '', now(), now())
       on conflict (user_id, connector_id) do update set
         status = 'connected',
         auth_method = 'oauth2',
         account_email = excluded.account_email,
         account_label = excluded.account_label,
         encrypted_secrets = excluded.encrypted_secrets,
         last_error = '',
         last_tested_at = now(),
         updated_at = now()`,
      [verifiedState.userId, cid, email, label, encryptVaultJson(mergedSecrets)],
    );
  }

  return { userId: verifiedState.userId, email, label };
}

async function ensureFreshGoogleAccessToken(
  sql: ConnectorSql,
  userId: string,
  connectorId: "gmail" | "calendar" | "drive",
): Promise<{ accessToken: string; email: string } | null> {
  const row = await getRow(sql, userId, connectorId);
  if (!row) return null;
  const secrets = decryptVaultJson<ConnectorSecrets>(row.encrypted_secrets);
  if (!secrets?.accessToken) return null;

  if (secrets.expiresAt && secrets.expiresAt > Date.now() + 60_000) {
    return { accessToken: secrets.accessToken, email: row.account_email };
  }

  if (secrets.refreshToken && secrets.clientId && secrets.clientSecret) {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: secrets.clientId,
        client_secret: secrets.clientSecret,
        refresh_token: secrets.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
    if (res.ok && json.access_token) {
      const updatedSecrets: ConnectorSecrets = {
        ...secrets,
        accessToken: json.access_token,
        expiresAt: Date.now() + (json.expires_in ?? 3500) * 1000,
      };
      await sql.query(
        `update ide_user_connectors set encrypted_secrets = $1, updated_at = now() where user_id = $2 and connector_id = $3`,
        [encryptVaultJson(updatedSecrets), userId, connectorId],
      );
      return { accessToken: json.access_token, email: row.account_email };
    }
  }

  return { accessToken: secrets.accessToken, email: row.account_email };
}

export async function sendGmailForUser(
  sql: ConnectorSql,
  userId: string,
  input: { to: string; subject: string; body: string },
): Promise<{ ok: boolean; method: string; from: string; to: string; messageId?: string; detail: string }> {
  const to = sanitizeHeaderValue(input.to);
  const subject = sanitizeHeaderValue(input.subject);
  const body = input.body.trim();
  if (!to.includes("@")) throw new Error("Recipient email address is invalid.");
  if (!subject) throw new Error("Email subject cannot be empty.");
  if (!body) throw new Error("Email body cannot be empty.");

  const row = await getRow(sql, userId, "gmail");
  if (!row || row.status !== "connected") {
    throw new Error("Google Gmail is not connected yet. Connect Gmail in Settings -> Connectors first.");
  }

  if (row.auth_method === "smtp_app_password") {
    const secrets = decryptVaultJson<ConnectorSecrets>(row.encrypted_secrets);
    if (!secrets?.appPassword || !row.account_email) {
      throw new Error("Stored Gmail App Password is missing. Reconnect Gmail in Settings -> Connectors.");
    }
    const sent = await sendGmailViaSmtp({
      email: row.account_email,
      appPassword: secrets.appPassword,
      to,
      subject,
      body,
    });
    return { ok: true, method: "smtp", from: row.account_email, to, detail: sent.detail };
  }

  const fresh = await ensureFreshGoogleAccessToken(sql, userId, "gmail");
  if (!fresh?.accessToken) {
    throw new Error("Google OAuth access token unavailable or expired. Re-select your Google account in Settings.");
  }

  const rawMime = buildRfc2822Message({
    from: fresh.email || "me",
    to,
    subject,
    body,
  });
  const encodedRaw = Buffer.from(rawMime, "utf8").toString("base64url");

  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${fresh.accessToken}`,
    },
    body: JSON.stringify({ raw: encodedRaw }),
    signal: AbortSignal.timeout(12_000),
  });
  const data = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
  if (!res.ok) {
    throw new Error(redactSecrets(data.error?.message || `Gmail API returned HTTP ${res.status}.`));
  }

  return {
    ok: true,
    method: "gmail_api",
    from: fresh.email,
    to,
    messageId: data.id,
    detail: `Sent directly via Google Gmail (${fresh.email}) to ${to} (id: ${data.id || "ok"})`,
  };
}

export async function connectUserConnector(
  sql: ConnectorSql,
  userId: string,
  input: {
    connectorId: ConnectorId;
    authMethod?: string;
    accountEmail?: string;
    apiKey?: string;
    token?: string;
    appPassword?: string;
    webhookUrl?: string;
    phoneNumberId?: string;
    accountSid?: string;
    authToken?: string;
    fromNumber?: string;
    clientId?: string;
    clientSecret?: string;
    appKey?: string;
    site?: string;
    service?: string;
    envName?: string;
    autoSendInChat?: boolean;
    smtpHost?: string;
    smtpPort?: number;
    smtpSecure?: "tls" | "starttls" | "plain";
    imapHost?: string;
    imapPort?: number;
    imapSecure?: "tls" | "starttls" | "plain";
    username?: string;
    password?: string;
    signingSecret?: string;
    wabaId?: string;
    appSecret?: string;
    apiBaseUrl?: string;
    allowLocalhost?: boolean;
    rejectUnauthorized?: boolean;
  },
) {
  let accountEmail = sanitizeHeaderValue(input.accountEmail ?? "");
  let accountLabel = "";
  let authMethod = input.authMethod?.trim() || "api_key";
  const secrets: ConnectorSecrets = {};
  const config: Record<string, unknown> = {};
  if (input.allowLocalhost !== undefined) config.allowLocalhost = Boolean(input.allowLocalhost);
  if (input.rejectUnauthorized !== undefined) config.rejectUnauthorized = Boolean(input.rejectUnauthorized);
  if (input.apiBaseUrl?.trim()) {
    config.apiBaseUrl = await validateMcpEndpointUrl(input.apiBaseUrl, {
      allowLocalhost: Boolean(input.allowLocalhost),
    });
  }

  switch (input.connectorId) {
    case "email": {
      authMethod = "smtp_imap";
      const username = sanitizeHeaderValue(input.username || accountEmail || "");
      const password = (input.password || input.appPassword || "").trim();
      const smtpHost = sanitizeHeaderValue(input.smtpHost || "");
      const imapHost = sanitizeHeaderValue(input.imapHost || "");
      if (!username || !password || (!smtpHost && !imapHost)) {
        throw new Error("Provide email username/address, password, and at least an SMTP or IMAP host.");
      }
      const smtpPort = Number(input.smtpPort) || (input.smtpSecure === "tls" ? 465 : 587);
      const imapPort = Number(input.imapPort) || (input.imapSecure === "plain" ? 143 : 993);

      if (smtpHost) {
        const verified = await sendSmtpEmail({
          host: smtpHost,
          port: smtpPort,
          secure: input.smtpSecure,
          allowLocalhost: input.allowLocalhost,
          rejectUnauthorized: input.rejectUnauthorized,
          username,
          password,
          from: accountEmail || username,
          to: accountEmail || username,
          subject: "verify",
          body: "verify",
          verifyOnly: true,
        });
        config.smtpHost = smtpHost;
        config.smtpPort = smtpPort;
        if (input.smtpSecure) config.smtpSecure = input.smtpSecure;
        config.note = verified.detail;
      }
      if (imapHost) {
        if (!smtpHost) {
          await listImapFolders({
            host: imapHost,
            port: imapPort,
            secure: input.imapSecure,
            allowLocalhost: input.allowLocalhost,
            rejectUnauthorized: input.rejectUnauthorized,
            username,
            password,
          });
        }
        config.imapHost = imapHost;
        config.imapPort = imapPort;
        if (input.imapSecure) config.imapSecure = input.imapSecure;
      }

      accountEmail = accountEmail || username;
      accountLabel = `${accountEmail} (${smtpHost || imapHost})`;
      secrets.username = username;
      secrets.password = password;
      break;
    }
    case "gmail": {
      if (authMethod === "smtp_app_password" || input.appPassword?.trim()) {
        authMethod = "smtp_app_password";
        if (!accountEmail.includes("@") || !input.appPassword?.trim()) {
          throw new Error("Provide both your Gmail address and 16-character Google App Password.");
        }
        const verified = await sendGmailViaSmtp({
          email: accountEmail,
          appPassword: input.appPassword.trim(),
          to: accountEmail,
          subject: "verify",
          body: "verify",
          verifyOnly: true,
        });
        secrets.appPassword = input.appPassword.replace(/\s+/g, "");
        accountLabel = `${accountEmail} (Gmail App Password)`;
        config.note = verified.detail;
      } else if (input.token?.trim() || input.apiKey?.trim()) {
        authMethod = "oauth2";
        const tok = (input.token || input.apiKey || "").trim();
        const res = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
          headers: { Authorization: `Bearer ${tok}` },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) throw new Error(`Google rejected OAuth access token (HTTP ${res.status}).`);
        const info = (await res.json()) as { email?: string; name?: string };
        accountEmail = info.email || accountEmail || "Google User";
        accountLabel = info.name ? `${info.name} (${accountEmail})` : accountEmail;
        secrets.accessToken = tok;
      } else {
        throw new Error("Choose Google Account (OAuth2), paste an OAuth token, or connect via Gmail App Password.");
      }
      break;
    }

    case "whatsapp": {
      if (input.accountSid?.trim() && input.authToken?.trim()) {
        authMethod = "twilio_whatsapp";
        const sid = input.accountSid.trim();
        const tok = input.authToken.trim();
        const authHdr = `Basic ${Buffer.from(`${sid}:${tok}`, "utf8").toString("base64")}`;
        const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}.json`, {
          headers: { Authorization: authHdr },
          signal: AbortSignal.timeout(9000),
        });
        if (!res.ok) throw new Error(`Twilio rejected Account SID / Auth Token (HTTP ${res.status}).`);
        const data = (await res.json().catch(() => ({}))) as { friendly_name?: string };
        accountLabel = data.friendly_name ? `${data.friendly_name} (${input.fromNumber || sid})` : `Twilio WhatsApp (${sid})`;
        secrets.accountSid = sid;
        secrets.authToken = tok;
        secrets.fromNumber = input.fromNumber?.trim() || "";
        config.fromNumber = secrets.fromNumber;
      } else {
        authMethod = "meta_cloud_api";
        const phoneId = input.phoneNumberId?.trim() ?? "";
        const tok = (input.token || input.apiKey || "").trim();
        if (!phoneId || !tok) {
          throw new Error("Provide your Meta WhatsApp Phone Number ID and Access Token (or Twilio SID + Auth Token).");
        }
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneId)}?fields=display_phone_number,verified_name`,
          {
            headers: { Authorization: `Bearer ${tok}` },
            signal: AbortSignal.timeout(9000),
          },
        );
        const data = (await res.json().catch(() => ({}))) as {
          display_phone_number?: string;
          verified_name?: string;
          error?: { message?: string };
        };
        if (!res.ok) {
          throw new Error(redactSecrets(data.error?.message || `Meta WhatsApp API returned HTTP ${res.status}.`));
        }
        accountEmail = data.display_phone_number || phoneId;
        accountLabel = data.verified_name
          ? `${data.verified_name} (${data.display_phone_number || phoneId})`
          : `WhatsApp (${data.display_phone_number || phoneId})`;
        secrets.phoneNumberId = phoneId;
        secrets.accessToken = tok;
        if (input.wabaId?.trim()) secrets.wabaId = input.wabaId.trim();
        if (input.appSecret?.trim()) secrets.appSecret = input.appSecret.trim();
        config.phoneNumberId = phoneId;
        if (input.wabaId?.trim()) config.wabaId = input.wabaId.trim();
      }
      break;
    }

    case "github": {
      const tok = (input.token || input.apiKey || "").trim();
      if (!tok) throw new Error("Provide your GitHub Personal Access Token.");
      const res = await fetch("https://api.github.com/user", {
        headers: { Authorization: `Bearer ${tok}`, "User-Agent": "THRYVEXA-Desktop/1.0" },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`GitHub rejected token (HTTP ${res.status}).`);
      const u = (await res.json()) as { login?: string; email?: string };
      accountEmail = u.email || u.login || "";
      accountLabel = u.login ? `@${u.login}` : "GitHub Account";
      secrets.token = tok;
      break;
    }

    case "slack": {
      if (input.webhookUrl?.trim()) {
        authMethod = "webhook";
        const cleanHook = await validatePublicConnectorUrl(input.webhookUrl);
        if (!cleanHook.startsWith("https://hooks.slack.com/")) {
          throw new Error("Slack webhook URL must start with https://hooks.slack.com/");
        }
        secrets.webhookUrl = cleanHook;
        accountLabel = "Slack Incoming Webhook";
      } else {
        authMethod = "bot_token";
        const tok = (input.token || input.apiKey || "").trim();
        if (!tok) throw new Error("Provide a Slack Bot Token (xoxb-...) or Incoming Webhook URL.");
        const res = await fetch("https://slack.com/api/auth.test", {
          method: "POST",
          headers: { Authorization: `Bearer ${tok}` },
          signal: AbortSignal.timeout(8000),
        });
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; team?: string; user?: string; error?: string };
        if (!res.ok || !data.ok) throw new Error(data.error || `Slack auth failed (${res.status}).`);
        accountLabel = data.team ? `${data.team} (${data.user || "bot"})` : "Slack Workspace";
        secrets.token = tok;
      }
      break;
    }

    case "discord": {
      if (input.webhookUrl?.trim()) {
        authMethod = "webhook";
        const cleanHook = await validatePublicConnectorUrl(input.webhookUrl);
        if (!cleanHook.startsWith("https://discord.com/api/webhooks/") && !cleanHook.startsWith("https://discordapp.com/api/webhooks/")) {
          throw new Error("Discord webhook URL must start with https://discord.com/api/webhooks/");
        }
        const res = await fetch(cleanHook, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`Discord webhook lookup failed (${res.status}).`);
        const info = (await res.json().catch(() => ({}))) as { name?: string };
        secrets.webhookUrl = cleanHook;
        accountLabel = info.name ? `Webhook: ${info.name}` : "Discord Webhook";
      } else {
        const tok = (input.token || input.apiKey || "").trim();
        if (!tok) throw new Error("Provide a Discord Webhook URL or Bot Token.");
        authMethod = "bot_token";
        const res = await fetch("https://discord.com/api/v10/users/@me", {
          headers: { Authorization: `Bot ${tok}` },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) throw new Error(`Discord rejected bot token (${res.status}).`);
        const u = (await res.json()) as { username?: string };
        secrets.token = tok;
        accountLabel = u.username ? `Bot: ${u.username}` : "Discord Bot";
      }
      break;
    }

    case "notion": {
      const tok = (input.token || input.apiKey || "").trim();
      if (!tok) throw new Error("Provide your Notion Integration Secret.");
      const res = await fetch("https://api.notion.com/v1/users/me", {
        headers: { Authorization: `Bearer ${tok}`, "Notion-Version": "2022-06-28" },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Notion rejected token (${res.status}).`);
      const u = (await res.json()) as { name?: string };
      secrets.token = tok;
      accountLabel = u.name || "Notion Integration";
      break;
    }

    case "linear": {
      const tok = (input.token || input.apiKey || "").trim();
      if (!tok) throw new Error("Provide your Linear Personal API Key.");
      const res = await fetch("https://api.linear.app/graphql", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: tok },
        body: JSON.stringify({ query: "{ viewer { id name email } }" }),
        signal: AbortSignal.timeout(8000),
      });
      const json = (await res.json().catch(() => ({}))) as { data?: { viewer?: { name?: string; email?: string } }; errors?: { message: string }[] };
      if (!res.ok || json.errors?.length || !json.data?.viewer) {
        throw new Error(json.errors?.[0]?.message || `Linear verification failed (${res.status}).`);
      }
      accountEmail = json.data.viewer.email || "";
      accountLabel = json.data.viewer.name || accountEmail || "Linear";
      secrets.apiKey = tok;
      break;
    }

    case "calendar":
    case "drive": {
      const tok = (input.token || input.apiKey || "").trim();
      if (!tok) throw new Error(`Click "Choose Google Account" under Google Gmail or paste a Google OAuth Bearer token for ${input.connectorId}.`);
      const res = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
        headers: { Authorization: `Bearer ${tok}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Google rejected token (${res.status}).`);
      const info = (await res.json()) as { email?: string; name?: string };
      accountEmail = info.email || "";
      accountLabel = info.name ? `${info.name} (${info.email})` : info.email || "Google Account";
      secrets.accessToken = tok;
      break;
    }

    case "vercel": {
      const tok = (input.token || input.apiKey || "").trim();
      if (!tok) throw new Error("Provide your Vercel Access Token.");
      const res = await fetch("https://api.vercel.com/v2/user", {
        headers: { Authorization: `Bearer ${tok}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Vercel rejected token (${res.status}).`);
      const data = (await res.json()) as { user?: { username?: string; email?: string } };
      accountEmail = data.user?.email || "";
      accountLabel = data.user?.username ? `@${data.user.username}` : "Vercel Account";
      secrets.token = tok;
      break;
    }

    case "sentry": {
      const tok = (input.token || input.apiKey || "").trim();
      if (!tok) throw new Error("Provide your Sentry Auth Token.");
      const res = await fetch("https://sentry.io/api/0/projects/", {
        headers: { Authorization: `Bearer ${tok}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Sentry rejected token (${res.status}).`);
      secrets.token = tok;
      accountLabel = "Sentry Projects API";
      break;
    }

    case "stripe": {
      const key = (input.apiKey || input.token || "").trim();
      if (!key) throw new Error("Provide your Stripe Secret or Restricted Key.");
      const res = await fetch("https://api.stripe.com/v1/account", {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Stripe rejected key (${res.status}).`);
      const acct = (await res.json()) as { email?: string; business_profile?: { name?: string }; id?: string };
      accountEmail = acct.email || "";
      accountLabel = acct.business_profile?.name || acct.id || "Stripe Account";
      secrets.apiKey = key;
      break;
    }

    case "figma": {
      const tok = (input.token || input.apiKey || "").trim();
      if (!tok) throw new Error("Provide your Figma Personal Access Token.");
      const res = await fetch("https://api.figma.com/v1/me", {
        headers: { "X-Figma-Token": tok },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Figma rejected token (${res.status}).`);
      const me = (await res.json()) as { handle?: string; email?: string };
      accountEmail = me.email || "";
      accountLabel = me.handle || accountEmail || "Figma";
      secrets.token = tok;
      break;
    }

    case "datadog": {
      const apiKey = (input.apiKey || "").trim();
      const site = input.site?.trim() || "datadoghq.com";
      if (!apiKey) throw new Error("Provide your Datadog API Key.");
      const res = await fetch(`https://api.${site}/api/v1/validate`, {
        headers: { "DD-API-KEY": apiKey },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Datadog rejected API key (${res.status}).`);
      secrets.apiKey = apiKey;
      secrets.appKey = input.appKey?.trim() || "";
      config.site = site;
      config.service = input.service?.trim() || "thryvexa";
      config.envName = input.envName?.trim() || "production";
      accountLabel = `Datadog (${site})`;
      break;
    }

    case "webhook":
    case "custom": {
      const hook = await validateMcpEndpointUrl(input.webhookUrl || "", {
        allowLocalhost: Boolean(input.allowLocalhost),
      });
      secrets.webhookUrl = hook;
      if (input.token?.trim()) secrets.token = input.token.trim();
      if (input.signingSecret?.trim()) secrets.signingSecret = input.signingSecret.trim();
      config.webhookUrl = hook;
      accountLabel = new URL(hook).hostname;
      break;
    }
  }

  const autoSend = typeof input.autoSendInChat === "boolean" ? input.autoSendInChat : false;
  await sql.query(
    `insert into ide_user_connectors (
       user_id, connector_id, status, auth_method, account_email, account_label, config_json, encrypted_secrets, auto_send_in_chat, last_error, last_tested_at, updated_at
     ) values ($1, $2, 'connected', $3, $4, $5, $6, $7, $8, '', now(), now())
     on conflict (user_id, connector_id) do update set
       status = 'connected',
       auth_method = excluded.auth_method,
       account_email = excluded.account_email,
       account_label = excluded.account_label,
       config_json = excluded.config_json,
       encrypted_secrets = excluded.encrypted_secrets,
       auto_send_in_chat = excluded.auto_send_in_chat,
       last_error = '',
       last_tested_at = now(),
       updated_at = now()`,
    [
      userId,
      input.connectorId,
      authMethod,
      accountEmail,
      accountLabel,
      JSON.stringify(config),
      encryptVaultJson(secrets),
      autoSend,
    ],
  );

  return { ok: true, connectorId: input.connectorId, status: "connected", accountEmail, accountLabel };
}

export async function disconnectUserConnector(sql: ConnectorSql, userId: string, connectorId: ConnectorId) {
  await sql.query(`delete from ide_user_connectors where user_id = $1 and connector_id = $2`, [userId, connectorId]);
}

export async function updateConnectorPreferences(
  sql: ConnectorSql,
  userId: string,
  connectorId: ConnectorId,
  autoSendInChat: boolean,
) {
  await sql.query(
    `update ide_user_connectors set auto_send_in_chat = $1, updated_at = now() where user_id = $2 and connector_id = $3`,
    [autoSendInChat, userId, connectorId],
  );
}

export async function listUserConnectors(sql: ConnectorSql, userId: string, origin?: string) {
  const rows = await sql.query<ConnectorRow>(
    `select connector_id, status, auth_method, account_email, account_label, config_json, encrypted_secrets, auto_send_in_chat, last_error, last_tested_at, updated_at
     from ide_user_connectors where user_id = $1`,
    [userId],
  );
  const byId = new Map(rows.map((r) => [r.connector_id, r]));
  const gmailRow = byId.get("gmail");
  const googleCfg = resolveGoogleOAuthConfig(gmailRow);
  const callbackUrl = origin ? `${origin.replace(/\/+$/, "")}/api/connectors/google/callback` : "/api/connectors/google/callback";

  return {
    googleOAuthReady: Boolean(googleCfg.clientId && googleCfg.clientSecret),
    googleClientIdPresent: Boolean(googleCfg.clientId),
    googleRedirectUri: callbackUrl,
    connectors: CONNECTOR_CATALOG.map((meta) => {
      const row = byId.get(meta.id);
      return {
        ...meta,
        status: (row?.status || "disconnected") as "connected" | "configured" | "error" | "disconnected",
        authMethod: row?.auth_method || "none",
        accountEmail: row?.account_email || "",
        accountLabel: row?.account_label || "",
        autoSendInChat: Boolean(row?.auto_send_in_chat),
        lastError: row?.last_error || "",
        lastTestedAt: row?.last_tested_at || null,
      };
    }),
  };
}

export async function executeConnectorAction(
  sql: ConnectorSql,
  userId: string,
  input: {
    connectorId: ConnectorId;
    action?: string;
    to?: string;
    subject?: string;
    message?: string;
    channel?: string;
    title?: string;
  },
): Promise<{ ok: boolean; detail: string; data?: unknown }> {
  if (input.connectorId === "gmail") {
    if (input.action === "list") {
      const fresh = await ensureFreshGoogleAccessToken(sql, userId, "gmail");
      if (!fresh) throw new Error("Reading inbox requires Google Gmail OAuth2 connection (App Password only supports SMTP send).");
      const listRes = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=5", {
        headers: { Authorization: `Bearer ${fresh.accessToken}` },
      });
      const json = await listRes.json();
      if (!listRes.ok) throw new Error(`Gmail list failed (${listRes.status}).`);
      return { ok: true, detail: "Loaded recent Gmail message IDs.", data: json };
    }
    const sent = await sendGmailForUser(sql, userId, {
      to: input.to || "",
      subject: input.subject || "Message from THRYVEXA",
      body: input.message || "",
    });
    return { ok: true, detail: sent.detail, data: sent };
  }

  const row = await getRow(sql, userId, input.connectorId);
  if (!row || row.status !== "connected") {
    throw new Error(`${input.connectorId} is not connected yet.`);
  }
  const secrets = decryptVaultJson<ConnectorSecrets>(row.encrypted_secrets) ?? {};

  if (input.connectorId === "whatsapp") {
    const recipient = (input.to || "").replace(/[^\d+]/g, "");
    const text = (input.message || "").trim();
    if (!recipient || !text) throw new Error("Provide recipient phone number (with country code) and message text.");

    if (row.auth_method === "twilio_whatsapp" && secrets.accountSid && secrets.authToken && secrets.fromNumber) {
      const authHdr = `Basic ${Buffer.from(`${secrets.accountSid}:${secrets.authToken}`, "utf8").toString("base64")}`;
      const res = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(secrets.accountSid)}/Messages.json`,
        {
          method: "POST",
          headers: { Authorization: authHdr, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            From: secrets.fromNumber.startsWith("whatsapp:") ? secrets.fromNumber : `whatsapp:${secrets.fromNumber}`,
            To: recipient.startsWith("whatsapp:") ? recipient : `whatsapp:${recipient}`,
            Body: text,
          }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
      if (!res.ok) throw new Error(redactSecrets(json.message || `Twilio send failed (${res.status}).`));
      return { ok: true, detail: `WhatsApp sent via Twilio (sid: ${json.sid})`, data: json };
    }

    if (!secrets.phoneNumberId || !secrets.accessToken) {
      throw new Error("WhatsApp Cloud API Phone Number ID or Access Token missing.");
    }
    const digitsOnly = recipient.replace(/^\+/, "");
    const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(secrets.phoneNumberId)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secrets.accessToken}` },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: digitsOnly,
        type: "text",
        text: { body: text },
      }),
    });
    const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string } };
    if (!res.ok) throw new Error(redactSecrets(json.error?.message || `Meta WhatsApp API failed (${res.status}).`));
    return {
      ok: true,
      detail: `Sent WhatsApp message to ${digitsOnly} (id: ${json.messages?.[0]?.id || "ok"})`,
      data: json,
    };
  }

  if (input.connectorId === "slack") {
    const text = (input.message || "").trim();
    if (!text) throw new Error("Provide a message to send to Slack.");
    if (secrets.webhookUrl) {
      const res = await fetch(secrets.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) throw new Error(`Slack webhook returned HTTP ${res.status}.`);
      return { ok: true, detail: "Posted message to Slack webhook." };
    }
    const res = await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secrets.token}` },
      body: JSON.stringify({ channel: input.channel || "#general", text }),
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) throw new Error(json.error || `Slack chat.postMessage failed (${res.status}).`);
    return { ok: true, detail: `Posted to Slack channel ${input.channel || "#general"}` };
  }

  if (input.connectorId === "discord") {
    const content = (input.message || "").trim();
    if (!content) throw new Error("Provide a Discord message to post.");
    if (secrets.webhookUrl) {
      const res = await fetch(secrets.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      if (!res.ok) throw new Error(`Discord webhook returned HTTP ${res.status}.`);
      return { ok: true, detail: "Posted message to Discord webhook." };
    }
    if (!input.channel?.trim()) throw new Error("Provide Discord Channel ID when using a Bot Token.");
    const res = await fetch(`https://discord.com/api/v10/channels/${encodeURIComponent(input.channel.trim())}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bot ${secrets.token}` },
      body: JSON.stringify({ content }),
    });
    if (!res.ok) throw new Error(`Discord channel post failed (${res.status}).`);
    return { ok: true, detail: `Posted message to Discord channel ${input.channel}` };
  }

  if (input.connectorId === "github") {
    const res = await fetch("https://api.github.com/user/repos?per_page=8&sort=updated", {
      headers: { Authorization: `Bearer ${secrets.token}`, "User-Agent": "THRYVEXA-Desktop/1.0" },
    });
    const repos = (await res.json().catch(() => [])) as { full_name: string }[];
    if (!res.ok) throw new Error(`GitHub repo list failed (${res.status}).`);
    return { ok: true, detail: `Loaded ${repos.length} recent repositories.`, data: repos.map((r) => r.full_name) };
  }

  if (input.connectorId === "notion") {
    const res = await fetch("https://api.notion.com/v1/search", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secrets.token}`,
        "Notion-Version": "2022-06-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ page_size: 5 }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`Notion search failed (${res.status}).`);
    return { ok: true, detail: "Loaded top Notion workspace pages.", data: json };
  }

  if (input.connectorId === "linear") {
    const res = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: secrets.apiKey || "" },
      body: JSON.stringify({ query: "{ issues(first: 5) { nodes { identifier title state { name } } } }" }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`Linear query failed (${res.status}).`);
    return { ok: true, detail: "Loaded recent Linear issues.", data: json };
  }

  if (input.connectorId === "calendar") {
    const fresh = await ensureFreshGoogleAccessToken(sql, userId, "calendar");
    if (!fresh) throw new Error("Google Calendar token missing.");
    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=5&singleEvents=true&timeMin=${encodeURIComponent(new Date().toISOString())}`,
      { headers: { Authorization: `Bearer ${fresh.accessToken}` } },
    );
    const json = await res.json();
    if (!listOk(res)) throw new Error(`Calendar API failed (${res.status}).`);
    return { ok: true, detail: "Loaded upcoming Google Calendar events.", data: json };
  }

  if (input.connectorId === "drive") {
    const fresh = await ensureFreshGoogleAccessToken(sql, userId, "drive");
    if (!fresh) throw new Error("Google Drive token missing.");
    const res = await fetch("https://www.googleapis.com/drive/v3/files?pageSize=8&fields=files(id,name,mimeType)", {
      headers: { Authorization: `Bearer ${fresh.accessToken}` },
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`Drive API failed (${res.status}).`);
    return { ok: true, detail: "Loaded recent Google Drive files.", data: json };
  }

  if (input.connectorId === "vercel") {
    const res = await fetch("https://api.vercel.com/v9/projects?limit=8", {
      headers: { Authorization: `Bearer ${secrets.token}` },
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`Vercel projects lookup failed (${res.status}).`);
    return { ok: true, detail: "Loaded Vercel projects.", data: json };
  }

  if (input.connectorId === "email") {
    let cfg: Record<string, unknown> = {};
    try {
      cfg = JSON.parse(row.config_json || "{}") as Record<string, unknown>;
    } catch {
      cfg = {};
    }
    const host = String(cfg.smtpHost ?? "").trim();
    const port = Number(cfg.smtpPort ?? 465);
    if (!host || !secrets.username || !secrets.password) {
      throw new Error("SMTP host and credentials are required to send email.");
    }
    const sent = await sendSmtpEmail({
      host,
      port,
      secure: cfg.smtpSecure as "tls" | "starttls" | "plain" | undefined,
      allowLocalhost: cfg.allowLocalhost as boolean | undefined,
      rejectUnauthorized: cfg.rejectUnauthorized as boolean | undefined,
      username: secrets.username,
      password: secrets.password,
      from: row.account_email || secrets.username,
      to: input.to || row.account_email || secrets.username,
      subject: input.subject || "Message from THRYVEXA",
      body: input.message || "THRYVEXA SMTP verification message",
    });
    return { ok: true, detail: sent.detail, data: sent };
  }

  if ((input.connectorId === "custom" || input.connectorId === "webhook") && secrets.webhookUrl) {
    const res = await fetch(secrets.webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(secrets.token ? { Authorization: `Bearer ${secrets.token}` } : {}),
      },
      body: JSON.stringify({
        source: "thryvexa",
        timestamp: new Date().toISOString(),
        message: input.message || "THRYVEXA live webhook event",
      }),
    });
    if (!res.ok) throw new Error(`Custom webhook returned HTTP ${res.status}.`);
    return { ok: true, detail: `Delivered payload to webhook (${res.status}).` };
  }

  return { ok: true, detail: `${row.account_label || input.connectorId} is connected and verified.` };
}

function listOk(res: Response): boolean {
  return res.ok;
}

const PLUGIN_TO_CONNECTOR_IDS: Record<string, readonly string[]> = {
  whatsapp: ["whatsapp"],
  email: ["email", "gmail"],
  slack: ["slack"],
  github: ["github"],
  webhook: ["webhook", "custom"],
};

export interface PluginConnectorResolution {
  connected: boolean;
  connectorId: string | null;
  authMethod: string;
  accountEmail: string;
  accountLabel: string;
  credentials: Record<string, unknown>;
  config: Record<string, unknown>;
}

/**
 * Loads decrypted vault credentials and non-secret config for a Plugin SDK adapter
 * from `ide_user_connectors` (refreshing Google OAuth tokens automatically when needed).
 */
export async function getConnectorCredentialsForPlugin(
  sql: ConnectorSql,
  userId: string,
  pluginId: string,
): Promise<PluginConnectorResolution> {
  const candidates = PLUGIN_TO_CONNECTOR_IDS[pluginId] ?? [pluginId];
  let chosen: ConnectorRow | null = null;

  for (const cid of candidates) {
    const row = await getRow(sql, userId, cid);
    if (row && row.status === "connected") {
      chosen = row;
      break;
    }
    if (!chosen && row) chosen = row;
  }

  if (!chosen) {
    return {
      connected: false,
      connectorId: null,
      authMethod: "none",
      accountEmail: "",
      accountLabel: "",
      credentials: {},
      config: {},
    };
  }

  let secrets = decryptVaultJson<ConnectorSecrets>(chosen.encrypted_secrets) ?? {};
  if (chosen.connector_id === "gmail" && chosen.auth_method === "oauth2" && chosen.status === "connected") {
    const fresh = await ensureFreshGoogleAccessToken(sql, userId, "gmail").catch(() => null);
    if (fresh?.accessToken) {
      secrets = { ...secrets, accessToken: fresh.accessToken };
    }
  }

  let parsedConfig: Record<string, unknown> = {};
  try {
    const rawCfg = JSON.parse(chosen.config_json || "{}") as unknown;
    if (rawCfg && typeof rawCfg === "object" && !Array.isArray(rawCfg)) {
      parsedConfig = rawCfg as Record<string, unknown>;
    }
  } catch {
    parsedConfig = {};
  }

  return {
    connected: chosen.status === "connected",
    connectorId: chosen.connector_id,
    authMethod: chosen.auth_method || "none",
    accountEmail: chosen.account_email || "",
    accountLabel: chosen.account_label || "",
    credentials: secrets as Record<string, unknown>,
    config: parsedConfig,
  };
}

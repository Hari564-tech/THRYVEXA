import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { redactSecrets, redactUnknown } from "../../security/redact.ts";
import {
  resolvePluginApiBaseUrl,
  validatePluginUrl,
  type PluginToolSpec,
  type ThryvexaPluginAdapter,
} from "../sdk.ts";

const DEFAULT_META_GRAPH_BASE = "https://graph.facebook.com/v21.0";

function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    const h = u.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "::1";
  } catch {
    return false;
  }
}

export function verifyMetaWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | null | undefined,
  appSecret: string,
): boolean {
  const sig = (signatureHeader ?? "").trim();
  const secret = appSecret.trim();
  if (!sig || !secret || !sig.toLowerCase().startsWith("sha256=")) {
    return false;
  }
  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const bufSig = Buffer.from(sig.toLowerCase(), "utf8");
  const bufExp = Buffer.from(expected.toLowerCase(), "utf8");
  if (bufSig.length !== bufExp.length) return false;
  return timingSafeEqual(bufSig, bufExp);
}

const SendMessageInputSchema = z.object({
  to: z.string().trim().min(5, "Recipient phone number is required.").max(40),
  message: z.string().trim().min(1).max(4096).optional(),
  templateName: z.string().trim().min(1).max(200).optional(),
  languageCode: z.string().trim().min(2).max(20).optional().default("en_US"),
  phoneNumberId: z.string().trim().min(1).max(120).optional(),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
}).refine((val) => Boolean(val.message || val.templateName), {
  message: "Provide either message text or templateName.",
});

const ListTemplatesInputSchema = z.object({
  wabaId: z.string().trim().min(1).max(120).optional(),
  limit: z.number().int().min(1).max(100).optional().default(25),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

const VerifyWebhookSignatureInputSchema = z.object({
  rawBody: z.string(),
  signature: z.string().min(1),
  appSecret: z.string().min(1).optional(),
});

function resolveWhatsAppCreds(ctx: { credentials: Record<string, unknown>; config: Record<string, unknown> }) {
  const accessToken = String(ctx.credentials.accessToken ?? ctx.credentials.token ?? ctx.credentials.apiKey ?? "").trim();
  const phoneNumberId = String(ctx.credentials.phoneNumberId ?? ctx.config.phoneNumberId ?? "").trim();
  const wabaId = String(ctx.credentials.wabaId ?? ctx.config.wabaId ?? "").trim();
  const appSecret = String(ctx.credentials.appSecret ?? process.env.WHATSAPP_APP_SECRET ?? "").trim();
  const accountSid = String(ctx.credentials.accountSid ?? "").trim();
  const authToken = String(ctx.credentials.authToken ?? "").trim();
  const fromNumber = String(ctx.credentials.fromNumber ?? ctx.config.fromNumber ?? "").trim();
  return { accessToken, phoneNumberId, wabaId, appSecret, accountSid, authToken, fromNumber };
}

const sendMessageTool: PluginToolSpec<typeof SendMessageInputSchema> = {
  name: "send_message",
  qualifiedName: "whatsapp.send_message",
  description: "Send a WhatsApp text or template message via Meta WhatsApp Business Cloud API (or Twilio).",
  inputSchema: SendMessageInputSchema,
  authorityLevel: 4,
  requiresApproval: true,
  execute: async (input, ctx) => {
    const creds = resolveWhatsAppCreds(ctx);
    const recipient = input.to.replace(/[^\d+]/g, "");
    if (!recipient) {
      return { ok: false, summary: "Invalid recipient phone number.", error: "Invalid recipient phone number." };
    }

    if (ctx.authMethod === "twilio_whatsapp" && creds.accountSid && creds.authToken && creds.fromNumber && !input.apiBaseUrl) {
      const authHdr = `Basic ${Buffer.from(`${creds.accountSid}:${creds.authToken}`, "utf8").toString("base64")}`;
      const twilioBase = resolvePluginApiBaseUrl(undefined, ctx.config, "https://api.twilio.com");
      const safeBase = await validatePluginUrl(twilioBase, {
        allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(twilioBase),
      });
      ctx.log(`Sending WhatsApp message via Twilio to ${recipient}`);
      const res = await ctx.fetchImpl(
        `${safeBase}/2010-04-01/Accounts/${encodeURIComponent(creds.accountSid)}/Messages.json`,
        {
          method: "POST",
          headers: { Authorization: authHdr, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            From: creds.fromNumber.startsWith("whatsapp:") ? creds.fromNumber : `whatsapp:${creds.fromNumber}`,
            To: recipient.startsWith("whatsapp:") ? recipient : `whatsapp:${recipient}`,
            Body: input.message || `Template: ${input.templateName}`,
          }),
          signal: ctx.signal,
        },
      );
      const json = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
      if (!res.ok) {
        const err = redactSecrets(json.message || `Twilio WhatsApp API returned HTTP ${res.status}.`);
        return { ok: false, summary: err, error: err };
      }
      return {
        ok: true,
        summary: `WhatsApp message sent via Twilio to ${recipient} (sid: ${json.sid ?? "ok"}).`,
        data: redactUnknown(json),
      };
    }

    const phoneNumberId = input.phoneNumberId || creds.phoneNumberId;
    if (!phoneNumberId || !creds.accessToken) {
      const err = "WhatsApp Phone Number ID and Access Token are required.";
      return { ok: false, summary: err, error: err };
    }

    const base = resolvePluginApiBaseUrl(input.apiBaseUrl, ctx.config, DEFAULT_META_GRAPH_BASE);
    const safeBase = await validatePluginUrl(base, {
      allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
    });

    const digitsOnly = recipient.replace(/^\+/, "");
    const payload = input.templateName
      ? {
          messaging_product: "whatsapp",
          to: digitsOnly,
          type: "template",
          template: {
            name: input.templateName,
            language: { code: input.languageCode },
          },
        }
      : {
          messaging_product: "whatsapp",
          to: digitsOnly,
          type: "text",
          text: { body: input.message },
        };

    ctx.log(`Posting WhatsApp message to ${safeBase}/${phoneNumberId}/messages`);
    const res = await ctx.fetchImpl(`${safeBase}/${encodeURIComponent(phoneNumberId)}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${creds.accessToken}`,
      },
      body: JSON.stringify(payload),
      signal: ctx.signal,
    });

    const data = (await res.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string };
    };
    if (!res.ok) {
      const err = redactSecrets(data.error?.message || `Meta WhatsApp API returned HTTP ${res.status}.`);
      return { ok: false, summary: err, error: err, data: redactUnknown(data) };
    }

    const msgId = data.messages?.[0]?.id ?? "ok";
    return {
      ok: true,
      summary: `Sent WhatsApp message to ${digitsOnly} (id: ${msgId}).`,
      data: redactUnknown(data),
    };
  },
};

const listTemplatesTool: PluginToolSpec<typeof ListTemplatesInputSchema> = {
  name: "list_templates",
  qualifiedName: "whatsapp.list_templates",
  description: "List approved WhatsApp Business message templates.",
  inputSchema: ListTemplatesInputSchema,
  authorityLevel: 2,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const creds = resolveWhatsAppCreds(ctx);
    const targetId = input.wabaId || creds.wabaId || creds.phoneNumberId;
    if (!targetId || !creds.accessToken) {
      const err = "WhatsApp Business Account ID (or Phone Number ID) and Access Token are required.";
      return { ok: false, summary: err, error: err };
    }
    const base = resolvePluginApiBaseUrl(input.apiBaseUrl, ctx.config, DEFAULT_META_GRAPH_BASE);
    const safeBase = await validatePluginUrl(base, {
      allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
    });

    ctx.log(`Listing WhatsApp templates from ${safeBase}/${targetId}/message_templates`);
    const res = await ctx.fetchImpl(
      `${safeBase}/${encodeURIComponent(targetId)}/message_templates?limit=${input.limit}`,
      {
        headers: { Authorization: `Bearer ${creds.accessToken}` },
        signal: ctx.signal,
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      data?: unknown[];
      error?: { message?: string };
    };
    if (!res.ok) {
      const err = redactSecrets(data.error?.message || `Meta WhatsApp API returned HTTP ${res.status}.`);
      return { ok: false, summary: err, error: err };
    }
    const templates = Array.isArray(data.data) ? data.data : [];
    return {
      ok: true,
      summary: `Loaded ${templates.length} WhatsApp template(s).`,
      data: redactUnknown({ templates }),
    };
  },
};

const verifyWebhookTool: PluginToolSpec<typeof VerifyWebhookSignatureInputSchema> = {
  name: "verify_webhook_signature",
  qualifiedName: "whatsapp.verify_webhook_signature",
  description: "Verify an inbound Meta WhatsApp webhook payload using X-Hub-Signature-256 HMAC-SHA256.",
  inputSchema: VerifyWebhookSignatureInputSchema,
  authorityLevel: 1,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const creds = resolveWhatsAppCreds(ctx);
    const secret = input.appSecret || creds.appSecret;
    if (!secret) {
      return { ok: false, summary: "WhatsApp App Secret is required for signature verification.", error: "Missing appSecret." };
    }
    const valid = verifyMetaWebhookSignature(input.rawBody, input.signature, secret);
    return {
      ok: valid,
      summary: valid ? "Webhook X-Hub-Signature-256 verified." : "Webhook signature mismatch.",
      data: { valid },
      ...(valid ? {} : { error: "Invalid X-Hub-Signature-256 signature." }),
    };
  },
};

export const whatsappPluginAdapter: ThryvexaPluginAdapter = {
  id: "whatsapp",
  name: "WhatsApp Business Cloud",
  description: "Send WhatsApp messages, inspect templates, and verify Meta webhook signatures.",
  connectorIds: ["whatsapp"],
  tools: [sendMessageTool, listTemplatesTool, verifyWebhookTool],
  verifyConnection: async (ctx) => {
    const creds = resolveWhatsAppCreds(ctx);
    if (!creds.phoneNumberId || !creds.accessToken) {
      return {
        ok: false,
        pluginId: "whatsapp",
        detail: "Missing Meta Phone Number ID or Access Token.",
      };
    }
    const base = resolvePluginApiBaseUrl(undefined, ctx.config, DEFAULT_META_GRAPH_BASE);
    const safeBase = await validatePluginUrl(base, {
      allowLocalhost: (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
    });
    const res = await ctx.fetchImpl(
      `${safeBase}/${encodeURIComponent(creds.phoneNumberId)}?fields=display_phone_number,verified_name`,
      {
        headers: { Authorization: `Bearer ${creds.accessToken}` },
        signal: ctx.signal,
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      display_phone_number?: string;
      verified_name?: string;
      error?: { message?: string };
    };
    if (!res.ok) {
      return {
        ok: false,
        pluginId: "whatsapp",
        detail: redactSecrets(data.error?.message || `WhatsApp verification failed (HTTP ${res.status}).`),
      };
    }
    return {
      ok: true,
      pluginId: "whatsapp",
      detail: `Verified WhatsApp number ${data.display_phone_number || creds.phoneNumberId}`,
      accountLabel: data.verified_name || data.display_phone_number || creds.phoneNumberId,
    };
  },
};

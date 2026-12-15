import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { redactSecrets, redactUnknown } from "../../security/redact.ts";
import { validatePluginUrl, type PluginToolSpec, type ThryvexaPluginAdapter } from "../sdk.ts";

export function signWebhookPayload(payload: string | Buffer, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`;
}

export function verifyWebhookSignature(
  payload: string | Buffer,
  signatureHeader: string | null | undefined,
  secret: string,
): boolean {
  const sig = (signatureHeader ?? "").trim().toLowerCase();
  if (!sig || !secret || !sig.startsWith("sha256=")) return false;
  const expected = signWebhookPayload(payload, secret).toLowerCase();
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const SendRequestInputSchema = z.object({
  url: z.string().trim().max(500).optional(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional().default("POST"),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())]).optional(),
  signingSecret: z.string().max(500).optional(),
  allowLocalhost: z.boolean().optional(),
});

const sendRequestTool: PluginToolSpec<typeof SendRequestInputSchema> = {
  name: "send_request",
  qualifiedName: "webhook.send_request",
  description: "Send an SSRF-guarded HTTP/webhook request signed with HMAC-SHA256 X-Thryvexa-Signature.",
  inputSchema: SendRequestInputSchema,
  authorityLevel: 4,
  requiresApproval: true,
  execute: async (input, ctx) => {
    const storedUrl = String(ctx.credentials.webhookUrl ?? ctx.config.webhookUrl ?? "").trim();
    const targetUrl = input.url?.trim() || storedUrl;
    if (!targetUrl) {
      return { ok: false, summary: "Webhook target URL is required.", error: "Missing target URL." };
    }

    const allowLocalhost = input.allowLocalhost ?? Boolean(ctx.config.allowLocalhost);
    const safeUrl = await validatePluginUrl(targetUrl, { allowLocalhost });

    const headers: Record<string, string> = {
      "user-agent": "THRYVEXA-Webhook/1.0",
    };
    if (input.headers) {
      for (const [k, v] of Object.entries(input.headers)) {
        if (k.trim()) headers[k.toLowerCase()] = v;
      }
    }

    const bearer = String(ctx.credentials.token ?? ctx.credentials.apiKey ?? "").trim();
    if (bearer && !headers.authorization) {
      headers.authorization = `Bearer ${bearer}`;
    }

    let bodyString: string | undefined;
    if (input.method !== "GET" && input.body !== undefined) {
      if (typeof input.body === "string") {
        bodyString = input.body;
      } else {
        bodyString = JSON.stringify(input.body);
        if (!headers["content-type"]) headers["content-type"] = "application/json";
      }
    } else if (input.method !== "GET" && input.method !== "DELETE") {
      bodyString = JSON.stringify({
        source: "thryvexa",
        timestamp: new Date().toISOString(),
      });
      if (!headers["content-type"]) headers["content-type"] = "application/json";
    }

    const signingSecret = (
      input.signingSecret ??
      String(ctx.credentials.signingSecret ?? ctx.credentials.secret ?? "")
    ).trim();

    const timestamp = String(Math.floor(Date.now() / 1000));
    headers["x-thryvexa-timestamp"] = timestamp;
    if (signingSecret) {
      headers["x-thryvexa-signature"] = signWebhookPayload(bodyString ?? "", signingSecret);
    }

    ctx.log(`Sending signed ${input.method} webhook request to ${safeUrl}`);
    const res = await ctx.fetchImpl(safeUrl, {
      method: input.method,
      redirect: "manual",
      headers,
      ...(bodyString !== undefined ? { body: bodyString } : {}),
      signal: ctx.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        summary: "Webhook target attempted a redirect (blocked for SSRF safety).",
        error: `Redirect ${res.status} blocked.`,
      };
    }

    const rawText = await res.text().catch(() => "");
    let parsedBody: unknown = redactSecrets(rawText.slice(0, 8000));
    try {
      parsedBody = redactUnknown(JSON.parse(rawText));
    } catch {
      /* keep text */
    }

    if (!res.ok) {
      const err = `Webhook returned HTTP ${res.status}.`;
      return {
        ok: false,
        summary: err,
        error: err,
        data: { status: res.status, body: parsedBody },
      };
    }

    return {
      ok: true,
      summary: `Delivered ${input.method} webhook request (HTTP ${res.status}).`,
      data: {
        status: res.status,
        signed: Boolean(signingSecret),
        body: parsedBody,
      },
    };
  },
};

export const webhookPluginAdapter: ThryvexaPluginAdapter = {
  id: "webhook",
  name: "Signed Webhook / REST",
  description: "Execute SSRF-guarded HTTP/webhook calls with HMAC-SHA256 X-Thryvexa-Signature headers.",
  connectorIds: ["webhook", "custom"],
  tools: [sendRequestTool],
  verifyConnection: async (ctx) => {
    const targetUrl = String(ctx.credentials.webhookUrl ?? ctx.config.webhookUrl ?? "").trim();
    if (!targetUrl) {
      return { ok: false, pluginId: "webhook", detail: "No webhook URL configured." };
    }
    const safe = await validatePluginUrl(targetUrl, {
      allowLocalhost: Boolean(ctx.config.allowLocalhost),
    });
    return {
      ok: true,
      pluginId: "webhook",
      detail: `Webhook endpoint validated (${new URL(safe).hostname}).`,
      accountLabel: new URL(safe).hostname,
    };
  },
};

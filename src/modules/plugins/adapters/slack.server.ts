import { z } from "zod";
import { redactSecrets, redactUnknown } from "../../security/redact.ts";
import {
  resolvePluginApiBaseUrl,
  validatePluginUrl,
  type PluginToolSpec,
  type ThryvexaPluginAdapter,
} from "../sdk.ts";

const DEFAULT_SLACK_API_BASE = "https://slack.com/api";

function isLoopbackUrl(raw: string): boolean {
  try {
    const h = new URL(raw).hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "::1";
  } catch {
    return false;
  }
}

function resolveSlackCreds(ctx: { credentials: Record<string, unknown> }) {
  const token = String(ctx.credentials.token ?? ctx.credentials.accessToken ?? ctx.credentials.apiKey ?? "").trim();
  const webhookUrl = String(ctx.credentials.webhookUrl ?? "").trim();
  return { token, webhookUrl };
}

const ListChannelsInputSchema = z.object({
  types: z.string().trim().max(120).optional().default("public_channel,private_channel"),
  limit: z.number().int().min(1).max(200).optional().default(50),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

const ReadChannelHistoryInputSchema = z.object({
  channel: z.string().trim().min(1, "Slack channel ID is required.").max(120),
  limit: z.number().int().min(1).max(100).optional().default(20),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

const PostMessageInputSchema = z.object({
  channel: z.string().trim().min(1, "Slack channel is required.").max(120),
  text: z.string().trim().min(1, "Message text is required.").max(40_000),
  threadTs: z.string().trim().max(64).optional(),
  apiBaseUrl: z.string().trim().max(360).optional(),
  allowLocalhost: z.boolean().optional(),
});

const PostWebhookInputSchema = z.object({
  text: z.string().trim().min(1, "Webhook text is required.").max(40_000),
  webhookUrl: z.string().trim().max(500).optional(),
  blocks: z.array(z.record(z.string(), z.unknown())).optional(),
  allowLocalhost: z.boolean().optional(),
});

const listChannelsTool: PluginToolSpec<typeof ListChannelsInputSchema> = {
  name: "list_channels",
  qualifiedName: "slack.list_channels",
  description: "List Slack channels visible to the connected bot token.",
  inputSchema: ListChannelsInputSchema,
  authorityLevel: 2,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const { token } = resolveSlackCreds(ctx);
    if (!token) {
      return { ok: false, summary: "Slack Bot Token is required.", error: "Missing Slack Bot Token." };
    }
    const base = resolvePluginApiBaseUrl(input.apiBaseUrl, ctx.config, DEFAULT_SLACK_API_BASE);
    const safeBase = await validatePluginUrl(base, {
      allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
    });

    const params = new URLSearchParams({
      types: input.types,
      limit: String(input.limit),
    });
    ctx.log(`Listing Slack channels from ${safeBase}/conversations.list`);
    const res = await ctx.fetchImpl(`${safeBase}/conversations.list?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: ctx.signal,
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      channels?: Array<{ id: string; name?: string; is_private?: boolean }>;
      error?: string;
    };
    if (!res.ok || !json.ok) {
      const err = redactSecrets(json.error || `Slack conversations.list failed (HTTP ${res.status}).`);
      return { ok: false, summary: err, error: err };
    }
    const channels = Array.isArray(json.channels) ? json.channels : [];
    return {
      ok: true,
      summary: `Loaded ${channels.length} Slack channel(s).`,
      data: redactUnknown({ channels }),
    };
  },
};

const readChannelHistoryTool: PluginToolSpec<typeof ReadChannelHistoryInputSchema> = {
  name: "read_channel_history",
  qualifiedName: "slack.read_channel_history",
  description: "Read recent messages from a Slack channel.",
  inputSchema: ReadChannelHistoryInputSchema,
  authorityLevel: 2,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const { token } = resolveSlackCreds(ctx);
    if (!token) {
      return { ok: false, summary: "Slack Bot Token is required.", error: "Missing Slack Bot Token." };
    }
    const base = resolvePluginApiBaseUrl(input.apiBaseUrl, ctx.config, DEFAULT_SLACK_API_BASE);
    const safeBase = await validatePluginUrl(base, {
      allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
    });

    const params = new URLSearchParams({
      channel: input.channel,
      limit: String(input.limit),
    });
    ctx.log(`Reading Slack history for channel ${input.channel}`);
    const res = await ctx.fetchImpl(`${safeBase}/conversations.history?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: ctx.signal,
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      messages?: unknown[];
      error?: string;
    };
    if (!res.ok || !json.ok) {
      const err = redactSecrets(json.error || `Slack conversations.history failed (HTTP ${res.status}).`);
      return { ok: false, summary: err, error: err };
    }
    const messages = Array.isArray(json.messages) ? json.messages : [];
    return {
      ok: true,
      summary: `Loaded ${messages.length} message(s) from ${input.channel}.`,
      data: redactUnknown({ messages }),
    };
  },
};

const postMessageTool: PluginToolSpec<typeof PostMessageInputSchema> = {
  name: "post_message",
  qualifiedName: "slack.post_message",
  description: "Post a message to a Slack channel using chat.postMessage.",
  inputSchema: PostMessageInputSchema,
  authorityLevel: 4,
  requiresApproval: true,
  execute: async (input, ctx) => {
    const { token } = resolveSlackCreds(ctx);
    if (!token) {
      return { ok: false, summary: "Slack Bot Token is required.", error: "Missing Slack Bot Token." };
    }
    const base = resolvePluginApiBaseUrl(input.apiBaseUrl, ctx.config, DEFAULT_SLACK_API_BASE);
    const safeBase = await validatePluginUrl(base, {
      allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
    });

    ctx.log(`Posting Slack message to ${input.channel}`);
    const res = await ctx.fetchImpl(`${safeBase}/chat.postMessage`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        channel: input.channel,
        text: input.text,
        ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
      }),
      signal: ctx.signal,
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      ts?: string;
      channel?: string;
      error?: string;
    };
    if (!res.ok || !json.ok) {
      const err = redactSecrets(json.error || `Slack chat.postMessage failed (HTTP ${res.status}).`);
      return { ok: false, summary: err, error: err };
    }
    return {
      ok: true,
      summary: `Posted message to Slack channel ${json.channel ?? input.channel} (ts: ${json.ts ?? "ok"}).`,
      data: redactUnknown(json),
    };
  },
};

const postWebhookTool: PluginToolSpec<typeof PostWebhookInputSchema> = {
  name: "post_webhook",
  qualifiedName: "slack.post_webhook",
  description: "Post a payload to a Slack Incoming Webhook URL.",
  inputSchema: PostWebhookInputSchema,
  authorityLevel: 4,
  requiresApproval: true,
  execute: async (input, ctx) => {
    const { webhookUrl: storedHook } = resolveSlackCreds(ctx);
    const targetUrl = input.webhookUrl?.trim() || storedHook;
    if (!targetUrl) {
      return { ok: false, summary: "Slack Incoming Webhook URL is required.", error: "Missing Slack webhookUrl." };
    }
    const safeUrl = await validatePluginUrl(targetUrl, {
      allowLocalhost: input.allowLocalhost ?? (ctx.config.allowLocalhost as boolean | undefined),
    });

    ctx.log("Posting payload to Slack Incoming Webhook");
    const res = await ctx.fetchImpl(safeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: input.text,
        ...(input.blocks ? { blocks: input.blocks } : {}),
      }),
      signal: ctx.signal,
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      const err = redactSecrets(text || `Slack webhook returned HTTP ${res.status}.`);
      return { ok: false, summary: err, error: err };
    }
    return {
      ok: true,
      summary: "Delivered message to Slack Incoming Webhook.",
      data: { status: res.status, body: redactSecrets(text) },
    };
  },
};

export const slackPluginAdapter: ThryvexaPluginAdapter = {
  id: "slack",
  name: "Slack Workspace",
  description: "List channels, read channel history, post bot messages, and trigger incoming webhooks.",
  connectorIds: ["slack"],
  tools: [listChannelsTool, readChannelHistoryTool, postMessageTool, postWebhookTool],
  verifyConnection: async (ctx) => {
    const { token, webhookUrl } = resolveSlackCreds(ctx);
    if (webhookUrl && !token) {
      return {
        ok: true,
        pluginId: "slack",
        detail: "Slack Incoming Webhook configured.",
        accountLabel: "Slack Incoming Webhook",
      };
    }
    if (!token) {
      return { ok: false, pluginId: "slack", detail: "Missing Slack Bot Token or Webhook URL." };
    }
    const base = resolvePluginApiBaseUrl(undefined, ctx.config, DEFAULT_SLACK_API_BASE);
    const safeBase = await validatePluginUrl(base, {
      allowLocalhost: (ctx.config.allowLocalhost as boolean | undefined) ?? isLoopbackUrl(base),
    });
    const res = await ctx.fetchImpl(`${safeBase}/auth.test`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: ctx.signal,
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      team?: string;
      user?: string;
      error?: string;
    };
    if (!res.ok || !json.ok) {
      return {
        ok: false,
        pluginId: "slack",
        detail: redactSecrets(json.error || `Slack auth.test failed (HTTP ${res.status}).`),
      };
    }
    return {
      ok: true,
      pluginId: "slack",
      detail: `Verified Slack workspace ${json.team || "connected"}`,
      accountLabel: json.team ? `${json.team} (${json.user || "bot"})` : "Slack",
    };
  },
};

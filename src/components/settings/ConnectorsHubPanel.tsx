import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Mail,
  MessageCircle,
  Play,
  Plug,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { ApprovalInlineBanner } from "@/components/ide/ApprovalInlineBanner";
import { cn } from "@/lib/utils";
import type { ApprovalRecord } from "@/modules/shared/contracts";

type ConnectorSummary = {
  id: string;
  name: string;
  category: string;
  description: string;
  supportsOAuthAccountChooser?: boolean;
  supportsDirectAction?: boolean;
  actionLabel?: string;
  status: "connected" | "configured" | "error" | "disconnected";
  authMethod: string;
  accountEmail: string;
  accountLabel: string;
  autoSendInChat: boolean;
  lastError: string;
};

type PluginToolItem = {
  name: string;
  qualifiedName: string;
  description: string;
  authorityLevel: number;
  requiresApproval: boolean;
};

type PluginAdapterSummary = {
  id: string;
  name: string;
  description: string;
  connectorIds: string[];
  connected: boolean;
  connectorId: string | null;
  authMethod: string;
  accountLabel: string;
  tools: PluginToolItem[];
};

export function ConnectorsHubPanel() {
  const [connectors, setConnectors] = useState<ConnectorSummary[]>([]);
  const [googleOAuthReady, setGoogleOAuthReady] = useState(false);
  const [googleRedirectUri, setGoogleRedirectUri] = useState("");
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string>("gmail");
  const [busy, setBusy] = useState(false);

  // Google Gmail configuration states
  const [gmailMode, setGmailMode] = useState<"oauth" | "smtp">("oauth");
  const [googleClientId, setGoogleClientId] = useState("");
  const [googleClientSecret, setGoogleClientSecret] = useState("");
  const [gmailAddress, setGmailAddress] = useState("");
  const [gmailAppPassword, setGmailAppPassword] = useState("");
  const [gmailOAuthToken, setGmailOAuthToken] = useState("");

  // Compose & Direct Send Gmail state
  const [emailTo, setEmailTo] = useState("");
  const [emailSubject, setEmailSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");

  // WhatsApp configuration states
  const [waMode, setWaMode] = useState<"meta" | "twilio">("meta");
  const [waPhoneId, setWaPhoneId] = useState("");
  const [waAccessToken, setWaAccessToken] = useState("");
  const [waSid, setWaSid] = useState("");
  const [waAuthToken, setWaAuthToken] = useState("");
  const [waFrom, setWaFrom] = useState("");
  const [waTestTo, setWaTestTo] = useState("");
  const [waTestMsg, setWaTestMsg] = useState("");

  // Generic connector fields
  const [tokenInput, setTokenInput] = useState("");
  const [webhookInput, setWebhookInput] = useState("");
  const [signingSecretInput, setSigningSecretInput] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("465");
  const [smtpSecure, setSmtpSecure] = useState<"tls" | "starttls" | "plain">("tls");
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [imapSecure, setImapSecure] = useState<"tls" | "starttls" | "plain">("tls");
  const [emailUsername, setEmailUsername] = useState("");
  const [emailPassword, setEmailPassword] = useState("");
  const [channelInput, setChannelInput] = useState("");
  const [messageInput, setMessageInput] = useState("");
  const [actionResult, setActionResult] = useState<string | null>(null);

  // Plugin SDK state
  const [plugins, setPlugins] = useState<PluginAdapterSummary[]>([]);
  const [selectedPluginId, setSelectedPluginId] = useState<string>("whatsapp");
  const [pluginToolArgs, setPluginToolArgs] = useState<Record<string, string>>({});
  const [pluginBusyKey, setPluginBusyKey] = useState<string | null>(null);
  const [pluginResult, setPluginResult] = useState<string | null>(null);
  const [pendingPluginRun, setPendingPluginRun] = useState<{
    pluginId: string;
    toolName: string;
    args: Record<string, unknown>;
    approvalId: string;
  } | null>(null);

  const loadPlugins = useCallback(async () => {
    try {
      const res = await fetch("/api/plugins");
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; plugins?: PluginAdapterSummary[] };
      if (data.ok && Array.isArray(data.plugins)) {
        setPlugins(data.plugins);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const loadConnectors = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/connectors");
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        googleOAuthReady?: boolean;
        googleRedirectUri?: string;
        connectors?: ConnectorSummary[];
      };
      if (data.ok && Array.isArray(data.connectors)) {
        setConnectors(data.connectors);
        setGoogleOAuthReady(Boolean(data.googleOAuthReady));
        setGoogleRedirectUri(data.googleRedirectUri || "");
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadConnectors();
    void loadPlugins();
    const onMsg = (ev: MessageEvent) => {
      if (ev.data?.type === "thryvexa-google-connected") {
        toast.success(`Google account connected: ${ev.data.label || ev.data.email || ""}`);
        void loadConnectors();
        void loadPlugins();
      } else if (ev.data?.type === "thryvexa-google-error") {
        toast.error(`Google connection cancelled: ${ev.data.error || "Unknown"}`);
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [loadPlugins]);

  const current = connectors.find((c) => c.id === selectedId) ?? connectors[0] ?? null;

  useEffect(() => {
    setTokenInput("");
    setWebhookInput("");
    setChannelInput("");
    setMessageInput("");
    setActionResult(null);
  }, [selectedId]);

  const handleOpenGoogleAccountChooser = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/connectors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "google_oauth_url",
          clientId: googleClientId.trim() || undefined,
          clientSecret: googleClientSecret.trim() || undefined,
          includeCalendarAndDrive: true,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; url?: string; error?: string };
      if (!res.ok || !data.ok || !data.url) {
        toast.error(data.error || "Google OAuth Client ID needed before launching Google Account Chooser.");
        return;
      }
      window.open(data.url, "thryvexa_google_oauth", "width=540,height=680,noopener=false");
      toast.info("Select your Google account in the opened sign-in window.");
    } finally {
      setBusy(false);
    }
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!current) return;
    setBusy(true);
    setActionResult(null);
    try {
      const payload: Record<string, unknown> = {
        action: "connect",
        connectorId: current.id,
      };
      if (current.id === "gmail") {
        if (gmailMode === "smtp") {
          payload.authMethod = "smtp_app_password";
          payload.accountEmail = gmailAddress.trim();
          payload.appPassword = gmailAppPassword.trim();
        } else {
          payload.authMethod = "oauth2";
          payload.token = gmailOAuthToken.trim();
        }
      } else if (current.id === "whatsapp") {
        if (waMode === "twilio") {
          payload.accountSid = waSid.trim();
          payload.authToken = waAuthToken.trim();
          payload.fromNumber = waFrom.trim();
        } else {
          payload.phoneNumberId = waPhoneId.trim();
          payload.token = waAccessToken.trim();
        }
      } else if (current.id === "email") {
        payload.username = emailUsername.trim();
        payload.accountEmail = emailUsername.trim();
        payload.password = emailPassword;
        payload.smtpHost = smtpHost.trim() || undefined;
        payload.smtpPort = Number(smtpPort) || undefined;
        payload.smtpSecure = smtpSecure;
        payload.imapHost = imapHost.trim() || undefined;
        payload.imapPort = Number(imapPort) || undefined;
        payload.imapSecure = imapSecure;
      } else {
        payload.token = tokenInput.trim() || undefined;
        payload.apiKey = tokenInput.trim() || undefined;
        payload.webhookUrl = webhookInput.trim() || undefined;
        if (signingSecretInput.trim()) payload.signingSecret = signingSecretInput.trim();
      }

      const res = await fetch("/api/connectors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { ok?: boolean; accountLabel?: string; error?: string };
      if (!res.ok || !data.ok) {
        toast.error(data.error || `Could not connect ${current.name}.`);
        return;
      }
      toast.success(`Connected ${current.name}${data.accountLabel ? `: ${data.accountLabel}` : ""}`);
      setGmailAppPassword("");
      setGmailOAuthToken("");
      setWaAccessToken("");
      setWaAuthToken("");
      setTokenInput("");
      setSigningSecretInput("");
      setEmailPassword("");
      await loadConnectors();
      await loadPlugins();
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    if (!current) return;
    setBusy(true);
    try {
      const res = await fetch("/api/connectors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "disconnect", connectorId: current.id }),
      });
      if (res.ok) {
        toast.success(`Disconnected ${current.name}`);
        await loadConnectors();
        await loadPlugins();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAutoSendGmail = async (next: boolean) => {
    if (!current) return;
    await fetch("/api/connectors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "set_prefs", connectorId: current.id, autoSendInChat: next }),
    });
    await loadConnectors();
    toast.success(next ? "Chat auto-send via Gmail enabled" : "Chat will ask before sending via Gmail");
  };

  const handleDirectSendGmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setActionResult(null);
    try {
      const res = await fetch("/api/connectors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_gmail",
          to: emailTo.trim(),
          subject: emailSubject.trim(),
          body: emailBody.trim(),
        }),
      });
      const data = (await res.json()) as { ok?: boolean; detail?: string; error?: string };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Gmail send failed.");
        setActionResult(`Error: ${data.error || "Failed"}`);
        return;
      }
      toast.success(data.detail || "Email sent directly via Gmail!");
      setActionResult(data.detail || "Sent.");
      setEmailBody("");
    } finally {
      setBusy(false);
    }
  };

  const handleExecuteConnectorAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!current) return;
    setBusy(true);
    setActionResult(null);
    try {
      const res = await fetch("/api/connectors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "execute",
          connectorId: current.id,
          to: current.id === "whatsapp" ? waTestTo.trim() : undefined,
          message: current.id === "whatsapp" ? waTestMsg.trim() : messageInput.trim() || undefined,
          channel: channelInput.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; detail?: string; data?: unknown; error?: string };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Connector action failed.");
        setActionResult(`Error: ${data.error || "Failed"}`);
        return;
      }
      toast.success(data.detail || "Action completed");
      setActionResult(
        data.data ? `${data.detail}\n\n${JSON.stringify(data.data, null, 2)}` : data.detail || "Completed.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyPlugin = async (pluginId: string) => {
    setPluginBusyKey(`verify:${pluginId}`);
    setPluginResult(null);
    try {
      const res = await fetch("/api/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify", pluginId }),
      });
      const data = (await res.json()) as { ok?: boolean; detail?: string; error?: string };
      const msg = data.detail || data.error || (data.ok ? "Plugin verified." : "Plugin verification failed.");
      setPluginResult(msg);
      if (res.ok && data.ok) {
        toast.success(msg);
        await loadPlugins();
      } else {
        toast.error(msg);
      }
    } finally {
      setPluginBusyKey(null);
    }
  };

  const handleRunPluginTool = async (
    pluginId: string,
    toolName: string,
    overrideArgs?: Record<string, unknown>,
    approvalId?: string,
  ) => {
    const key = `${pluginId}:${toolName}`;
    let parsedArgs = overrideArgs ?? {};
    if (!overrideArgs) {
      const raw = pluginToolArgs[key]?.trim();
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            toast.error("Plugin tool arguments must be a JSON object.");
            return;
          }
          parsedArgs = parsed as Record<string, unknown>;
        } catch {
          toast.error("Invalid JSON arguments for plugin tool.");
          return;
        }
      }
    }

    setPluginBusyKey(key);
    setPluginResult(null);
    try {
      const res = await fetch("/api/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "execute",
          pluginId,
          toolName,
          args: parsedArgs,
          ...(approvalId ? { approvalId } : {}),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        requiresApproval?: boolean;
        approvalId?: string;
        summary?: string;
        data?: unknown;
        error?: string;
      };

      if (res.status === 409 && data.requiresApproval && data.approvalId) {
        setPendingPluginRun({ pluginId, toolName, args: parsedArgs, approvalId: data.approvalId });
        window.dispatchEvent(new CustomEvent("thryvexa:approval-required"));
        toast.info(`HITL approval required before executing ${pluginId}.${toolName}`);
        return;
      }

      const outText = data.data
        ? `${data.summary || "Completed"}\n\n${JSON.stringify(data.data, null, 2)}`
        : data.summary || data.error || "Completed.";
      setPluginResult(outText);
      if (res.ok && data.ok) {
        toast.success(data.summary || `Executed ${pluginId}.${toolName}`);
      } else {
        toast.error(data.error || `Failed ${pluginId}.${toolName}`);
      }
    } finally {
      setPluginBusyKey(null);
    }
  };

  const handlePluginApprovalDecided = (approval: ApprovalRecord) => {
    if (!pendingPluginRun || pendingPluginRun.approvalId !== approval.id) return;
    const run = pendingPluginRun;
    setPendingPluginRun(null);
    if (approval.status === "approved") {
      void handleRunPluginTool(run.pluginId, run.toolName, run.args, approval.id);
    } else {
      toast.info(`Denied ${run.pluginId}.${run.toolName}.`);
    }
  };

  const selectedPlugin = plugins.find((p) => p.id === selectedPluginId) ?? plugins[0] ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-ink">All External Connectors (15 Real Integrations)</h3>
          <p className="mt-1 text-xs text-mist">
            Connect your own accounts with encrypted storage. Choose a Google account for Gmail, send emails directly,
            or link WhatsApp, Slack, Discord, GitHub, Notion, Linear, Vercel, Stripe, and custom webhooks.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadConnectors()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 text-xs text-mist hover:bg-raised hover:text-ink"
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          Refresh
        </button>
      </div>

      <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {connectors.map((c) => {
          const connected = c.status === "connected";
          const selected = selectedId === c.id;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => setSelectedId(c.id)}
              className={cn(
                "flex flex-col justify-between rounded-xl border p-2.5 text-left transition-colors",
                selected
                  ? "border-accent bg-raised"
                  : connected
                    ? "border-ok/40 bg-panel hover:bg-raised"
                    : "border-line bg-void hover:bg-raised",
              )}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="truncate text-xs font-medium text-ink">{c.name}</span>
                {connected ? (
                  <CheckCircle2 className="size-3.5 shrink-0 text-ok" />
                ) : (
                  <Plug className="size-3 shrink-0 text-dim" />
                )}
              </div>
              <span className="mt-1 truncate font-mono text-[10px] text-mist">
                {connected ? c.accountEmail || c.accountLabel || "Connected" : c.category}
              </span>
            </button>
          );
        })}
      </div>

      {current ? (
        <div className="space-y-4 rounded-2xl border border-line bg-panel p-4">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
            <div>
              <div className="flex items-center gap-2">
                <h4 className="text-sm font-semibold text-ink">{current.name}</h4>
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 font-mono text-[10px]",
                    current.status === "connected" ? "bg-ok/15 text-ok" : "bg-void text-dim",
                  )}
                >
                  {current.status === "connected"
                    ? `Connected · ${current.accountLabel || current.accountEmail}`
                    : "Not connected"}
                </span>
              </div>
              <p className="mt-1 text-xs text-mist">{current.description}</p>
            </div>
            {current.status === "connected" ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDisconnect()}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-line px-2.5 text-xs text-mist hover:border-danger/40 hover:text-danger"
              >
                <Trash2 className="size-3.5" />
                Disconnect
              </button>
            ) : null}
          </div>

          {current.id === "gmail" ? (
            <div className="space-y-4">
              <div className="inline-flex rounded-lg border border-line bg-void p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setGmailMode("oauth")}
                  className={cn(
                    "rounded-md px-3 py-1",
                    gmailMode === "oauth" ? "bg-raised font-medium text-ink" : "text-mist",
                  )}
                >
                  1. Google Account Selector (OAuth2)
                </button>
                <button
                  type="button"
                  onClick={() => setGmailMode("smtp")}
                  className={cn(
                    "rounded-md px-3 py-1",
                    gmailMode === "smtp" ? "bg-raised font-medium text-ink" : "text-mist",
                  )}
                >
                  2. Instant Gmail App Password (No OAuth Setup)
                </button>
              </div>

              {gmailMode === "oauth" ? (
                <div className="space-y-3 rounded-xl border border-line bg-void p-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-ink">Select Google Account (Gmail + Calendar + Drive)</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleOpenGoogleAccountChooser()}
                      className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-3.5 text-xs font-semibold text-accent-fg disabled:opacity-40"
                    >
                      <ExternalLink className="size-3.5" />
                      {current.status === "connected" ? "Switch Google Account..." : "Choose Google Account..."}
                    </button>
                  </div>
                  {!googleOAuthReady ? (
                    <div className="grid gap-2 border-t border-line pt-3 sm:grid-cols-2">
                      <p className="text-[11px] text-mist sm:col-span-2">
                        Paste your Google Cloud OAuth Client ID & Secret once (add Authorized Redirect URI:{" "}
                        <code className="rounded bg-panel px-1 py-0.5 font-mono text-[10px] text-ink">
                          {googleRedirectUri}
                        </code>
                        ):
                      </p>
                      <input
                        value={googleClientId}
                        onChange={(e) => setGoogleClientId(e.target.value)}
                        placeholder="Google OAuth Client ID (...apps.googleusercontent.com)"
                        className="h-9 rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                      />
                      <input
                        type="password"
                        value={googleClientSecret}
                        onChange={(e) => setGoogleClientSecret(e.target.value)}
                        placeholder="Google OAuth Client Secret"
                        className="h-9 rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                      />
                    </div>
                  ) : null}
                  <form onSubmit={(e) => void handleConnect(e)} className="flex gap-2 border-t border-line pt-3">
                    <input
                      type="password"
                      value={gmailOAuthToken}
                      onChange={(e) => setGmailOAuthToken(e.target.value)}
                      placeholder="Or paste an existing Google OAuth Access Token (ya29....)"
                      className="h-9 flex-1 rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                    />
                    <button
                      type="submit"
                      disabled={busy || !gmailOAuthToken.trim()}
                      className="h-9 rounded-lg border border-line bg-raised px-3 text-xs text-ink disabled:opacity-40"
                    >
                      Verify Token
                    </button>
                  </form>
                </div>
              ) : (
                <form onSubmit={(e) => void handleConnect(e)} className="grid gap-2.5 rounded-xl border border-line bg-void p-3.5 sm:grid-cols-12">
                  <div className="sm:col-span-5">
                    <input
                      required
                      type="email"
                      value={gmailAddress}
                      onChange={(e) => setGmailAddress(e.target.value)}
                      placeholder="yourname@gmail.com"
                      className="h-9 w-full rounded-lg border border-line bg-panel px-3 text-xs text-ink outline-none focus:border-accent"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <input
                      required
                      type="password"
                      value={gmailAppPassword}
                      onChange={(e) => setGmailAppPassword(e.target.value)}
                      placeholder="16-char Google App Password"
                      className="h-9 w-full rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <button
                      type="submit"
                      disabled={busy || !gmailAddress.trim() || !gmailAppPassword.trim()}
                      className="h-9 w-full rounded-lg bg-accent px-3 text-xs font-semibold text-accent-fg disabled:opacity-40"
                    >
                      {busy ? "Verifying TLS..." : "Verify & Connect Gmail"}
                    </button>
                  </div>
                  <p className="text-[11px] text-dim sm:col-span-12">
                    Verified live over TLS `smtp.gmail.com:465`. Works immediately with any Google App Password without Google Cloud OAuth setup.
                  </p>
                </form>
              )}

              {current.status === "connected" ? (
                <div className="space-y-3 rounded-xl border border-ok/30 bg-ok/5 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                      <Mail className="size-3.5 text-ok" />
                      Send Email Directly via Connected Gmail ({current.accountEmail || current.accountLabel})
                    </span>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-ink">
                      <input
                        type="checkbox"
                        checked={current.autoSendInChat}
                        onChange={(e) => void handleToggleAutoSendGmail(e.target.checked)}
                        className="accent-lime-400"
                      />
                      <span>Auto-send directly when requested in AI Chat</span>
                    </label>
                  </div>
                  <form onSubmit={(e) => void handleDirectSendGmail(e)} className="grid gap-2 sm:grid-cols-2">
                    <input
                      required
                      type="email"
                      value={emailTo}
                      onChange={(e) => setEmailTo(e.target.value)}
                      placeholder="Recipient email (to@example.com)"
                      className="h-9 rounded-lg border border-line bg-void px-3 text-xs text-ink outline-none focus:border-accent"
                    />
                    <input
                      required
                      value={emailSubject}
                      onChange={(e) => setEmailSubject(e.target.value)}
                      placeholder="Email Subject"
                      className="h-9 rounded-lg border border-line bg-void px-3 text-xs text-ink outline-none focus:border-accent"
                    />
                    <textarea
                      required
                      value={emailBody}
                      onChange={(e) => setEmailBody(e.target.value)}
                      placeholder="Write your email message..."
                      rows={3}
                      className="rounded-lg border border-line bg-void px-3 py-2 text-xs text-ink outline-none focus:border-accent sm:col-span-2"
                    />
                    <div className="flex justify-end sm:col-span-2">
                      <button
                        type="submit"
                        disabled={busy}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-xs font-semibold text-accent-fg disabled:opacity-40"
                      >
                        <Send className="size-3.5" />
                        Send Email Now
                      </button>
                    </div>
                  </form>
                </div>
              ) : null}
            </div>
          ) : current.id === "whatsapp" ? (
            <div className="space-y-3">
              <div className="inline-flex rounded-lg border border-line bg-void p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setWaMode("meta")}
                  className={cn("rounded-md px-3 py-1", waMode === "meta" ? "bg-raised font-medium text-ink" : "text-mist")}
                >
                  Meta WhatsApp Cloud API
                </button>
                <button
                  type="button"
                  onClick={() => setWaMode("twilio")}
                  className={cn("rounded-md px-3 py-1", waMode === "twilio" ? "bg-raised font-medium text-ink" : "text-mist")}
                >
                  Twilio WhatsApp
                </button>
              </div>
              <form onSubmit={(e) => void handleConnect(e)} className="grid gap-2 sm:grid-cols-12">
                {waMode === "meta" ? (
                  <>
                    <input
                      required
                      value={waPhoneId}
                      onChange={(e) => setWaPhoneId(e.target.value)}
                      placeholder="Meta Phone Number ID"
                      className="h-9 rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink sm:col-span-4"
                    />
                    <input
                      required
                      type="password"
                      value={waAccessToken}
                      onChange={(e) => setWaAccessToken(e.target.value)}
                      placeholder="WhatsApp Cloud API Access Token"
                      className="h-9 rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink sm:col-span-5"
                    />
                  </>
                ) : (
                  <>
                    <input
                      required
                      value={waSid}
                      onChange={(e) => setWaSid(e.target.value)}
                      placeholder="Twilio Account SID (AC...)"
                      className="h-9 rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink sm:col-span-3"
                    />
                    <input
                      required
                      type="password"
                      value={waAuthToken}
                      onChange={(e) => setWaAuthToken(e.target.value)}
                      placeholder="Twilio Auth Token"
                      className="h-9 rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink sm:col-span-3"
                    />
                    <input
                      required
                      value={waFrom}
                      onChange={(e) => setWaFrom(e.target.value)}
                      placeholder="From (+14155238886)"
                      className="h-9 rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink sm:col-span-3"
                    />
                  </>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-fg sm:col-span-3"
                >
                  {busy ? "Verifying..." : "Verify & Connect"}
                </button>
              </form>
              {current.status === "connected" ? (
                <form onSubmit={(e) => void handleExecuteConnectorAction(e)} className="grid gap-2 rounded-xl border border-ok/30 bg-ok/5 p-3 sm:grid-cols-12">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-ink sm:col-span-12">
                    <MessageCircle className="size-3.5 text-ok" />
                    Send WhatsApp Message
                  </div>
                  <input
                    required
                    value={waTestTo}
                    onChange={(e) => setWaTestTo(e.target.value)}
                    placeholder="Recipient phone (+9198...)"
                    className="h-9 rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink sm:col-span-4"
                  />
                  <input
                    required
                    value={waTestMsg}
                    onChange={(e) => setWaTestMsg(e.target.value)}
                    placeholder="Message text..."
                    className="h-9 rounded-lg border border-line bg-void px-3 text-xs text-ink sm:col-span-5"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex h-9 items-center justify-center gap-1 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-fg sm:col-span-3"
                  >
                    <Send className="size-3.5" /> Send WhatsApp
                  </button>
                </form>
              ) : null}
            </div>
          ) : current.id === "email" ? (
            <form onSubmit={(e) => void handleConnect(e)} className="grid gap-2.5 rounded-xl border border-line bg-void p-3.5 sm:grid-cols-12">
              <input
                required
                value={emailUsername}
                onChange={(e) => setEmailUsername(e.target.value)}
                placeholder="Email / Username (user@domain.com)"
                className="h-9 rounded-lg border border-line bg-panel px-3 text-xs text-ink outline-none focus:border-accent sm:col-span-6"
              />
              <input
                required
                type="password"
                value={emailPassword}
                onChange={(e) => setEmailPassword(e.target.value)}
                placeholder="SMTP/IMAP Password"
                className="h-9 rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink outline-none focus:border-accent sm:col-span-6"
              />
              <input
                value={smtpHost}
                onChange={(e) => setSmtpHost(e.target.value)}
                placeholder="SMTP Host (e.g. smtp.example.com)"
                className="h-9 rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink outline-none focus:border-accent sm:col-span-3"
              />
              <input
                value={smtpPort}
                onChange={(e) => setSmtpPort(e.target.value)}
                placeholder="SMTP Port (465/587)"
                className="h-9 rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink outline-none focus:border-accent sm:col-span-2"
              />
              <select
                value={smtpSecure}
                onChange={(e) => setSmtpSecure(e.target.value as "tls" | "starttls" | "plain")}
                className="h-9 rounded-lg border border-line bg-panel px-2 font-mono text-xs text-ink sm:col-span-1"
              >
                <option value="tls">TLS</option>
                <option value="starttls">STARTTLS</option>
                <option value="plain">Plain</option>
              </select>
              <input
                value={imapHost}
                onChange={(e) => setImapHost(e.target.value)}
                placeholder="IMAP Host (e.g. imap.example.com)"
                className="h-9 rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink outline-none focus:border-accent sm:col-span-3"
              />
              <input
                value={imapPort}
                onChange={(e) => setImapPort(e.target.value)}
                placeholder="IMAP Port (993)"
                className="h-9 rounded-lg border border-line bg-panel px-3 font-mono text-xs text-ink outline-none focus:border-accent sm:col-span-2"
              />
              <select
                value={imapSecure}
                onChange={(e) => setImapSecure(e.target.value as "tls" | "starttls" | "plain")}
                className="h-9 rounded-lg border border-line bg-panel px-2 font-mono text-xs text-ink sm:col-span-1"
              >
                <option value="tls">TLS</option>
                <option value="starttls">STARTTLS</option>
                <option value="plain">Plain</option>
              </select>
              <div className="flex justify-end sm:col-span-12">
                <button
                  type="submit"
                  disabled={busy || !emailUsername.trim() || !emailPassword}
                  className="h-9 rounded-lg bg-accent px-4 text-xs font-semibold text-accent-fg disabled:opacity-40"
                >
                  {busy ? "Verifying SMTP/IMAP..." : "Verify & Connect Mail Server"}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-3">
              <form onSubmit={(e) => void handleConnect(e)} className="flex flex-col gap-2 sm:flex-row">
                {current.id === "custom" || current.id === "webhook" || current.id === "slack" || current.id === "discord" ? (
                  <input
                    value={webhookInput}
                    onChange={(e) => setWebhookInput(e.target.value)}
                    placeholder={
                      current.id === "custom" || current.id === "webhook"
                        ? "https://hooks.example.com/..."
                        : `Optional ${current.name} Webhook URL (https://...)`
                    }
                    className="h-9 flex-1 rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                  />
                ) : null}
                {current.id === "webhook" ? (
                  <input
                    type="password"
                    value={signingSecretInput}
                    onChange={(e) => setSigningSecretInput(e.target.value)}
                    placeholder="HMAC-SHA256 Signing Secret (Optional)"
                    className="h-9 flex-1 rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                  />
                ) : null}
                {current.id !== "custom" ? (
                  <input
                    type="password"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder={current.id === "webhook" ? "Optional Bearer Token" : `${current.name} API Key / Access Token`}
                    className="h-9 flex-1 rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                  />
                ) : null}
                <button
                  type="submit"
                  disabled={busy || (!tokenInput.trim() && !webhookInput.trim())}
                  className="h-9 shrink-0 rounded-lg bg-accent px-4 text-xs font-semibold text-accent-fg disabled:opacity-40"
                >
                  {busy ? "Verifying..." : "Verify & Connect"}
                </button>
              </form>

              {current.status === "connected" && current.supportsDirectAction ? (
                <form onSubmit={(e) => void handleExecuteConnectorAction(e)} className="flex flex-wrap gap-2 rounded-xl border border-line bg-void p-3">
                  {current.id === "slack" || current.id === "discord" ? (
                    <input
                      value={channelInput}
                      onChange={(e) => setChannelInput(e.target.value)}
                      placeholder={current.id === "slack" ? "#general" : "Channel ID (if bot token)"}
                      className="h-8 w-36 rounded-md border border-line bg-panel px-2.5 text-xs text-ink"
                    />
                  ) : null}
                  {current.id === "slack" || current.id === "discord" || current.id === "custom" || current.id === "webhook" ? (
                    <input
                      value={messageInput}
                      onChange={(e) => setMessageInput(e.target.value)}
                      placeholder={`Message to send via ${current.name}...`}
                      className="h-8 min-w-[200px] flex-1 rounded-md border border-line bg-panel px-2.5 text-xs text-ink"
                    />
                  ) : null}
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-ok/40 bg-ok/15 px-3 text-xs font-medium text-ok hover:bg-ok/25"
                  >
                    <Send className="size-3" />
                    {current.actionLabel || "Run Action"}
                  </button>
                </form>
              ) : null}
            </div>
          )}

          {actionResult ? (
            <pre className="custom-scroll max-h-48 overflow-auto rounded-xl border border-line bg-void p-3 font-mono text-[11px] whitespace-pre-wrap text-ink">
              {actionResult}
            </pre>
          ) : null}
        </div>
      ) : null}

      {/* Sandboxed Plugin SDK & HITL Tools */}
      <div className="space-y-3 rounded-2xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
          <div>
            <h4 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <ShieldCheck className="size-4 text-ok" />
              Sandboxed Plugin SDK (Agent Tools &amp; HITL Gate)
            </h4>
            <p className="mt-1 text-xs text-mist">
              Structured protocol tools backed by the encrypted connector vault. Outbound writes/messages enforce fail-closed HITL approval.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadPlugins()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-void px-2.5 text-xs text-mist hover:text-ink"
          >
            <RefreshCw className="size-3.5" />
            Sync Plugins
          </button>
        </div>

        <ApprovalInlineBanner source="plugin" onDecided={handlePluginApprovalDecided} />

        {plugins.length > 0 ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {plugins.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedPluginId(p.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs",
                    selectedPlugin?.id === p.id
                      ? "border-accent bg-raised font-medium text-ink"
                      : "border-line bg-void text-mist hover:text-ink",
                  )}
                >
                  <span>{p.name}</span>
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0.5 font-mono text-[10px]",
                      p.connected ? "bg-ok/15 text-ok" : "bg-panel text-dim",
                    )}
                  >
                    {p.connected ? "Ready" : "Not linked"}
                  </span>
                </button>
              ))}
            </div>

            {selectedPlugin ? (
              <div className="space-y-3 rounded-xl border border-line bg-void p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-ink">
                      {selectedPlugin.name}{" "}
                      {selectedPlugin.accountLabel ? (
                        <span className="font-mono font-normal text-mist">· {selectedPlugin.accountLabel}</span>
                      ) : null}
                    </p>
                    <p className="text-[11px] text-mist">{selectedPlugin.description}</p>
                  </div>
                  <button
                    type="button"
                    disabled={pluginBusyKey === `verify:${selectedPlugin.id}`}
                    onClick={() => void handleVerifyPlugin(selectedPlugin.id)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-xs text-ink hover:bg-raised disabled:opacity-40"
                  >
                    <ShieldCheck className="size-3.5 text-ok" />
                    {pluginBusyKey === `verify:${selectedPlugin.id}` ? "Verifying..." : "Verify Adapter"}
                  </button>
                </div>

                <div className="grid gap-2 md:grid-cols-2">
                  {selectedPlugin.tools.map((tool) => {
                    const key = `${selectedPlugin.id}:${tool.name}`;
                    const running = pluginBusyKey === key;
                    return (
                      <div key={tool.qualifiedName} className="rounded-xl border border-line bg-panel p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-semibold text-ink">{tool.qualifiedName}</span>
                            <span className="rounded bg-void px-1.5 py-0.5 font-mono text-[10px] text-mist">
                              L{tool.authorityLevel}
                            </span>
                            {tool.requiresApproval ? (
                              <span className="inline-flex items-center gap-1 rounded bg-warn/15 px-1.5 py-0.5 font-mono text-[10px] text-warn">
                                <ShieldAlert className="size-2.5" />
                                HITL
                              </span>
                            ) : null}
                          </div>
                          <button
                            type="button"
                            disabled={running}
                            onClick={() => void handleRunPluginTool(selectedPlugin.id, tool.name)}
                            className="inline-flex h-7 items-center gap-1 rounded bg-accent px-2.5 text-[11px] font-medium text-accent-fg disabled:opacity-40"
                          >
                            <Play className="size-2.5" />
                            {running ? "Running..." : "Execute"}
                          </button>
                        </div>
                        <p className="mt-1 text-[11px] text-mist">{tool.description}</p>
                        <input
                          value={pluginToolArgs[key] ?? ""}
                          onChange={(e) => setPluginToolArgs((prev) => ({ ...prev, [key]: e.target.value }))}
                          placeholder='JSON args e.g. {"to":"..."}'
                          className="mt-2 h-8 w-full rounded border border-line bg-void px-2 font-mono text-[11px] text-ink outline-none focus:border-accent"
                        />
                      </div>
                    );
                  })}
                </div>

                {pluginResult ? (
                  <pre className="custom-scroll max-h-48 overflow-auto rounded-xl border border-line bg-panel p-3 font-mono text-[11px] whitespace-pre-wrap text-ink">
                    {pluginResult}
                  </pre>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

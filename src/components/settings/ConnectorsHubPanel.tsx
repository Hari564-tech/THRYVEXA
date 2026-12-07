import { useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Mail,
  MessageCircle,
  Plug,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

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
  const [channelInput, setChannelInput] = useState("");
  const [messageInput, setMessageInput] = useState("");
  const [actionResult, setActionResult] = useState<string | null>(null);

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
    const onMsg = (ev: MessageEvent) => {
      if (ev.data?.type === "thryvexa-google-connected") {
        toast.success(`Google account connected: ${ev.data.label || ev.data.email || ""}`);
        void loadConnectors();
      } else if (ev.data?.type === "thryvexa-google-error") {
        toast.error(`Google connection cancelled: ${ev.data.error || "Unknown"}`);
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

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
      } else {
        payload.token = tokenInput.trim() || undefined;
        payload.apiKey = tokenInput.trim() || undefined;
        payload.webhookUrl = webhookInput.trim() || undefined;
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
      await loadConnectors();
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
          ) : (
            <div className="space-y-3">
              <form onSubmit={(e) => void handleConnect(e)} className="flex flex-col gap-2 sm:flex-row">
                {current.id === "custom" || current.id === "slack" || current.id === "discord" ? (
                  <input
                    value={webhookInput}
                    onChange={(e) => setWebhookInput(e.target.value)}
                    placeholder={
                      current.id === "custom"
                        ? "https://hooks.example.com/..."
                        : `Optional ${current.name} Webhook URL (https://...)`
                    }
                    className="h-9 flex-1 rounded-lg border border-line bg-void px-3 font-mono text-xs text-ink outline-none focus:border-accent"
                  />
                ) : null}
                {current.id !== "custom" ? (
                  <input
                    type="password"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder={`${current.name} API Key / Access Token`}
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
                  {current.id === "slack" || current.id === "discord" || current.id === "custom" ? (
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
    </div>
  );
}

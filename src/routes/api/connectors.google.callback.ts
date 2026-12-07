import { createFileRoute } from "@tanstack/react-router";
import { getSql } from "@/lib/db";
import { handleGoogleOAuthCallback } from "@/modules/connectors/connectors.server";

function htmlResponse(body: string, status = 200) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export const Route = createFileRoute("/api/connectors/google/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const errorParam = url.searchParams.get("error");
        if (errorParam) {
          return htmlResponse(
            `<!doctype html><html><body style="font-family:sans-serif;background:#0a0b0d;color:#eee;padding:24px;"><h3>Google Connection Cancelled</h3><p>${escapeHtml(errorParam)}</p><script>try{window.opener&&window.opener.postMessage({type:"thryvexa-google-error",error:${JSON.stringify(errorParam)}},"*");}catch{}</script></body></html>`,
            400,
          );
        }

        const code = url.searchParams.get("code")?.trim() ?? "";
        const state = url.searchParams.get("state")?.trim() ?? "";
        if (!code || !state) {
          return htmlResponse(
            `<!doctype html><html><body style="font-family:sans-serif;background:#0a0b0d;color:#eee;padding:24px;"><h3>Missing Google Authorization Code</h3></body></html>`,
            400,
          );
        }

        try {
          const sql = await getSql();
          const connected = await handleGoogleOAuthCallback(sql, { code, state });
          return htmlResponse(`<!doctype html>
<html>
<head><title>Google Account Connected — THRYVEXA</title></head>
<body style="font-family:system-ui,sans-serif;background:#0a0b0d;color:#f4f4f5;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;">
  <div style="border:1px solid #27272a;background:#111216;border-radius:16px;padding:28px;max-width:420px;text-align:center;">
    <h2 style="margin:0 0 8px;color:#b4ff39;">Google Account Connected</h2>
    <p style="margin:0 0 16px;font-size:14px;color:#d4d4d8;">Connected <strong>${escapeHtml(connected.label)}</strong> to THRYVEXA (Gmail, Calendar, Drive).</p>
    <p style="font-size:12px;color:#a1a1aa;">You can close this window now.</p>
  </div>
  <script>
    try {
      if (window.opener) {
        window.opener.postMessage({ type: "thryvexa-google-connected", email: ${JSON.stringify(connected.email)}, label: ${JSON.stringify(connected.label)} }, "*");
      }
    } catch {}
    setTimeout(() => { try { window.close(); } catch {} }, 1200);
  </script>
</body>
</html>`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Failed to connect Google account.";
          return htmlResponse(
            `<!doctype html><html><body style="font-family:sans-serif;background:#0a0b0d;color:#fca5a5;padding:24px;"><h3>Google Connection Failed</h3><p>${escapeHtml(msg)}</p></body></html>`,
            400,
          );
        }
      },
    },
  },
});

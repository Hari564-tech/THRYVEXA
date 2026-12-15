import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import {
  buildGoogleAccountAuthUrl,
  connectUserConnector,
  disconnectUserConnector,
  executeConnectorAction,
  isConnectorId,
  listUserConnectors,
  sendGmailForUser,
  updateConnectorPreferences,
} from "@/modules/connectors/connectors.server";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { redactSecrets } from "@/modules/security/redact";

export const Route = createFileRoute("/api/connectors")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let user;
        try {
          user = await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          return Response.json({ ok: false, error: "Authentication error." }, { status: 500 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);
        const origin = new URL(request.url).origin;
        const summary = await listUserConnectors(sql, user.id, origin);
        return Response.json({ ok: true, ...summary });
      },

      POST: async ({ request }) => {
        let user;
        try {
          user = await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          return Response.json({ ok: false, error: "Authentication error." }, { status: 500 });
        }

        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        if (!body || typeof body !== "object") {
          return Response.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
        }

        const action = typeof body.action === "string" ? body.action : "";
        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);
        const origin = new URL(request.url).origin;

        try {
          if (action === "google_oauth_url") {
            const auth = await buildGoogleAccountAuthUrl(sql, user.id, origin, {
              clientId: typeof body.clientId === "string" ? body.clientId : undefined,
              clientSecret: typeof body.clientSecret === "string" ? body.clientSecret : undefined,
              includeCalendarAndDrive: body.includeCalendarAndDrive !== false,
            });
            return Response.json({ ok: true, ...auth });
          }

          if (action === "send_gmail") {
            const res = await sendGmailForUser(sql, user.id, {
              to: String(body.to ?? ""),
              subject: String(body.subject ?? ""),
              body: String(body.body ?? ""),
            });
            return Response.json(res);
          }

          const rawId = typeof body.connectorId === "string" ? body.connectorId.trim() : "";
          if (!isConnectorId(rawId)) {
            return Response.json({ ok: false, error: "Unsupported connector ID." }, { status: 400 });
          }

          if (action === "disconnect") {
            await disconnectUserConnector(sql, user.id, rawId);
            return Response.json({ ok: true, connectorId: rawId, status: "disconnected" });
          }

          if (action === "set_prefs") {
            await updateConnectorPreferences(sql, user.id, rawId, Boolean(body.autoSendInChat));
            return Response.json({ ok: true, connectorId: rawId, autoSendInChat: Boolean(body.autoSendInChat) });
          }

          if (action === "connect") {
            const res = await connectUserConnector(sql, user.id, {
              connectorId: rawId,
              authMethod: typeof body.authMethod === "string" ? body.authMethod : undefined,
              accountEmail: typeof body.accountEmail === "string" ? body.accountEmail : undefined,
              apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
              token: typeof body.token === "string" ? body.token : undefined,
              appPassword: typeof body.appPassword === "string" ? body.appPassword : undefined,
              webhookUrl: typeof body.webhookUrl === "string" ? body.webhookUrl : undefined,
              phoneNumberId: typeof body.phoneNumberId === "string" ? body.phoneNumberId : undefined,
              accountSid: typeof body.accountSid === "string" ? body.accountSid : undefined,
              authToken: typeof body.authToken === "string" ? body.authToken : undefined,
              fromNumber: typeof body.fromNumber === "string" ? body.fromNumber : undefined,
              clientId: typeof body.clientId === "string" ? body.clientId : undefined,
              clientSecret: typeof body.clientSecret === "string" ? body.clientSecret : undefined,
              appKey: typeof body.appKey === "string" ? body.appKey : undefined,
              site: typeof body.site === "string" ? body.site : undefined,
              service: typeof body.service === "string" ? body.service : undefined,
              envName: typeof body.envName === "string" ? body.envName : undefined,
              autoSendInChat: typeof body.autoSendInChat === "boolean" ? body.autoSendInChat : undefined,
              smtpHost: typeof body.smtpHost === "string" ? body.smtpHost : undefined,
              smtpPort: typeof body.smtpPort === "number" ? body.smtpPort : undefined,
              smtpSecure:
                body.smtpSecure === "tls" || body.smtpSecure === "starttls" || body.smtpSecure === "plain"
                  ? body.smtpSecure
                  : undefined,
              imapHost: typeof body.imapHost === "string" ? body.imapHost : undefined,
              imapPort: typeof body.imapPort === "number" ? body.imapPort : undefined,
              imapSecure:
                body.imapSecure === "tls" || body.imapSecure === "starttls" || body.imapSecure === "plain"
                  ? body.imapSecure
                  : undefined,
              username: typeof body.username === "string" ? body.username : undefined,
              password: typeof body.password === "string" ? body.password : undefined,
              signingSecret: typeof body.signingSecret === "string" ? body.signingSecret : undefined,
              wabaId: typeof body.wabaId === "string" ? body.wabaId : undefined,
              appSecret: typeof body.appSecret === "string" ? body.appSecret : undefined,
              apiBaseUrl: typeof body.apiBaseUrl === "string" ? body.apiBaseUrl : undefined,
              allowLocalhost: typeof body.allowLocalhost === "boolean" ? body.allowLocalhost : undefined,
              rejectUnauthorized: typeof body.rejectUnauthorized === "boolean" ? body.rejectUnauthorized : undefined,
            });
            return Response.json(res);
          }

          if (action === "execute") {
            const res = await executeConnectorAction(sql, user.id, {
              connectorId: rawId,
              action: typeof body.subAction === "string" ? body.subAction : undefined,
              to: typeof body.to === "string" ? body.to : undefined,
              subject: typeof body.subject === "string" ? body.subject : undefined,
              message: typeof body.message === "string" ? body.message : undefined,
              channel: typeof body.channel === "string" ? body.channel : undefined,
              title: typeof body.title === "string" ? body.title : undefined,
            });
            return Response.json(res);
          }

          return Response.json({ ok: false, error: "Unknown connector action." }, { status: 400 });
        } catch (err) {
          return Response.json(
            { ok: false, error: redactSecrets(err instanceof Error ? err.message : "Connector request failed.") },
            { status: 400 },
          );
        }
      },
    },
  },
});

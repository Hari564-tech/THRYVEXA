import { timingSafeEqual } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { verifyMetaWebhookSignature } from "@/modules/plugins/adapters/whatsapp.server";
import { redactUnknown } from "@/modules/security/redact";

function constantTimeStringMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export const Route = createFileRoute("/api/plugins/whatsapp/webhook")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const mode = url.searchParams.get("hub.mode") ?? "";
        const verifyToken = url.searchParams.get("hub.verify_token") ?? "";
        const challenge = url.searchParams.get("hub.challenge") ?? "";

        const expectedToken = (
          process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN ??
          process.env.META_WEBHOOK_VERIFY_TOKEN ??
          ""
        ).trim();

        if (!expectedToken || mode !== "subscribe" || !constantTimeStringMatch(verifyToken, expectedToken)) {
          return Response.json(
            { ok: false, error: "WhatsApp webhook verification failed." },
            { status: 403 },
          );
        }

        return new Response(challenge, {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      },

      POST: async ({ request }) => {
        const appSecret = (
          process.env.WHATSAPP_APP_SECRET ??
          process.env.META_APP_SECRET ??
          ""
        ).trim();

        if (!appSecret) {
          return Response.json(
            { ok: false, error: "WhatsApp webhook app secret is not configured." },
            { status: 403 },
          );
        }

        const rawBody = await request.text();
        const signature = request.headers.get("x-hub-signature-256");

        if (!verifyMetaWebhookSignature(rawBody, signature, appSecret)) {
          return Response.json(
            { ok: false, error: "Invalid X-Hub-Signature-256 webhook signature." },
            { status: 403 },
          );
        }

        let payload: {
          object?: string;
          entry?: Array<{
            id?: string;
            changes?: Array<{
              field?: string;
              value?: {
                messages?: Array<Record<string, unknown>>;
                statuses?: Array<Record<string, unknown>>;
              };
            }>;
          }>;
        } = {};
        try {
          payload = JSON.parse(rawBody) as typeof payload;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON webhook payload." }, { status: 400 });
        }

        const receivedMessages: Array<Record<string, unknown>> = [];
        const statuses: Array<Record<string, unknown>> = [];

        for (const entry of payload.entry ?? []) {
          for (const change of entry.changes ?? []) {
            if (Array.isArray(change.value?.messages)) {
              for (const msg of change.value.messages) {
                receivedMessages.push(redactUnknown(msg));
              }
            }
            if (Array.isArray(change.value?.statuses)) {
              for (const st of change.value.statuses) {
                statuses.push(redactUnknown(st));
              }
            }
          }
        }

        return Response.json({
          ok: true,
          object: payload.object ?? "whatsapp_business_account",
          receivedMessages,
          statuses,
        });
      },
    },
  },
});

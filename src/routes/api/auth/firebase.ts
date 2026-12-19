import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  buildClearFirebaseSessionCookieHeader,
  buildFirebaseSessionCookieHeader,
  clearFirebaseWebConfig,
  FirebaseWebConfigSchema,
  getFirebaseWebConfig,
  mintFirebaseSessionToken,
  resolveFirebaseSessionFromRequest,
  saveFirebaseWebConfig,
  verifyFirebaseIdToken,
} from "@/lib/auth/firebase.server";
import { getSql } from "@/lib/db";
import { ensureIdeUserProfile, resolveRequestUser } from "@/modules/security/auth-session.server";

const SessionActionSchema = z.object({
  action: z.literal("session"),
  idToken: z.string().trim().min(20),
});

const ConfigureActionSchema = FirebaseWebConfigSchema.extend({
  action: z.literal("configure"),
});

const ClearConfigActionSchema = z.object({
  action: z.literal("clear_config"),
});

const PostBodySchema = z.discriminatedUnion("action", [
  SessionActionSchema,
  ConfigureActionSchema,
  ClearConfigActionSchema,
]);

function isLoopbackHost(request: Request): boolean {
  try {
    const host = new URL(request.url).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export const Route = createFileRoute("/api/auth/firebase")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const [resolution, user] = await Promise.all([
          getFirebaseWebConfig(),
          resolveFirebaseSessionFromRequest(request),
        ]);
        return Response.json({
          ok: true,
          configured: resolution.configured,
          source: resolution.source,
          config: resolution.config,
          user,
        });
      },

      POST: async ({ request }) => {
        const rawBody = await request.json().catch(() => null);
        const parsed = PostBodySchema.safeParse(rawBody);
        if (!parsed.success) {
          return Response.json(
            {
              ok: false,
              error: parsed.error.issues[0]?.message || "Invalid Firebase auth request.",
            },
            { status: 400 },
          );
        }

        const body = parsed.data;

        if (body.action === "session") {
          const resolution = await getFirebaseWebConfig();
          if (!resolution.configured || !resolution.config) {
            return Response.json(
              { ok: false, error: "Firebase Authentication is not configured yet." },
              { status: 400 },
            );
          }

          let verified;
          try {
            verified = await verifyFirebaseIdToken(body.idToken, {
              projectId: resolution.config.projectId,
              emulatorHost: resolution.config.authEmulatorHost,
            });
          } catch (err) {
            return Response.json(
              {
                ok: false,
                error: err instanceof Error ? err.message : "Invalid Firebase ID token.",
              },
              { status: 401 },
            );
          }

          try {
            const sql = await getSql();
            await ensureIdeUserProfile(sql, {
              id: verified.uid,
              email: verified.email,
              name: verified.name,
            });
          } catch {
            /* continue even if profile table is initializing */
          }

          const sessionToken = await mintFirebaseSessionToken({
            uid: verified.uid,
            email: verified.email,
            name: verified.name,
            picture: verified.picture,
          });

          const user = {
            id: verified.uid,
            uid: verified.uid,
            email: verified.email,
            name: verified.name,
            picture: verified.picture,
            provider: "firebase" as const,
          };

          return new Response(JSON.stringify({ ok: true, user }), {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "Set-Cookie": buildFirebaseSessionCookieHeader(sessionToken, request),
            },
          });
        }

        if (body.action === "configure") {
          const existing = await getFirebaseWebConfig();
          const requester = await resolveRequestUser(request).catch(() => null);
          if (existing.configured && !requester && !isLoopbackHost(request)) {
            return Response.json(
              { ok: false, error: "Authentication required to modify Firebase configuration." },
              { status: 401 },
            );
          }
          try {
            const saved = await saveFirebaseWebConfig({
              apiKey: body.apiKey,
              authDomain: body.authDomain,
              projectId: body.projectId,
              storageBucket: body.storageBucket,
              messagingSenderId: body.messagingSenderId,
              appId: body.appId,
              authEmulatorHost: body.authEmulatorHost,
            });
            return Response.json({ ok: true, configured: true, source: "db", config: saved });
          } catch (err) {
            return Response.json(
              {
                ok: false,
                error: err instanceof Error ? err.message : "Failed to save Firebase config.",
              },
              { status: 500 },
            );
          }
        }

        // clear_config
        const requester = await resolveRequestUser(request).catch(() => null);
        if (!requester && !isLoopbackHost(request)) {
          return Response.json(
            { ok: false, error: "Authentication required to clear Firebase configuration." },
            { status: 401 },
          );
        }
        await clearFirebaseWebConfig();
        return Response.json({ ok: true, configured: false, source: "none", config: null });
      },

      DELETE: async ({ request }) => {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Set-Cookie": buildClearFirebaseSessionCookieHeader(request),
          },
        });
      },
    },
  },
});

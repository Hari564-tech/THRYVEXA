import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { extractOpenRouterByokKey } from "@/modules/model-gateway/executor.server";
import { OllamaProvider } from "@/modules/model-gateway/ollama.server";
import {
  deleteUserProviderKey,
  isValidProviderId,
  listUserProviderStatuses,
  saveUserProviderKey,
} from "@/modules/model-gateway/provider-vault.server";
import { ensureProjectUserProfile } from "@/modules/projects/projects.server";
import { requireApiUser } from "@/modules/security/auth-session.server";
import { getUserSettings } from "@/modules/settings/user-settings.server";

export const Route = createFileRoute("/api/providers")({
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
        const settings = await getUserSettings(user).catch(() => null);
        const ollamaBaseUrl = settings?.preferences?.ollamaBaseUrl?.trim() || "http://127.0.0.1:11434";
        const ollamaRes = await new OllamaProvider({ baseUrl: ollamaBaseUrl, timeoutMs: 1200 })
          .testConnection()
          .catch(() => ({ ok: false }));

        const providers = await listUserProviderStatuses(sql, user.id, {
          sessionOpenrouterKey: extractOpenRouterByokKey(request),
          ollamaReachable: ollamaRes.ok,
          ollamaBaseUrl,
          ollamaModel: settings?.preferences?.ollamaDefaultModel?.trim() || "",
        });
        return Response.json({ ok: true, providers });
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

        const body = (await request.json().catch(() => null)) as {
          action?: "save" | "delete";
          providerId?: string;
          apiKey?: string;
          baseUrl?: string;
          customModel?: string;
          verify?: boolean;
        } | null;

        const providerId = body?.providerId?.trim() ?? "";
        if (!isValidProviderId(providerId)) {
          return Response.json({ ok: false, error: "Unsupported model provider ID." }, { status: 400 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        try {
          if (body?.action === "delete") {
            await deleteUserProviderKey(sql, user.id, providerId);
            return Response.json({ ok: true, deleted: providerId });
          }
          const result = await saveUserProviderKey(sql, user.id, {
            providerId,
            apiKey: body?.apiKey,
            baseUrl: body?.baseUrl,
            customModel: body?.customModel,
            verify: body?.verify,
          });
          return Response.json(result);
        } catch (err) {
          return Response.json(
            { ok: false, error: err instanceof Error ? err.message : "Failed to configure model provider." },
            { status: 400 },
          );
        }
      },
    },
  },
});

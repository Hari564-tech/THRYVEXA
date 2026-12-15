import { createFileRoute } from "@tanstack/react-router";
import { UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { extractOpenRouterByokKey } from "@/modules/model-gateway/executor.server";
import { detectOllamaStatus } from "@/modules/model-gateway/ollama.server";
import {
  deleteUserProviderKey,
  getVaultBackendInfo,
  isCustomProviderStorageId,
  isValidProviderId,
  listCustomProviderEndpoints,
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
        const ollamaRes = await detectOllamaStatus(ollamaBaseUrl, { timeoutMs: 1200 }).catch(() => ({
          ok: false,
        }));

        const [providers, customEndpoints] = await Promise.all([
          listUserProviderStatuses(sql, user.id, {
            sessionOpenrouterKey: extractOpenRouterByokKey(request),
            ollamaReachable: ollamaRes.ok,
            ollamaBaseUrl,
            ollamaModel: settings?.preferences?.ollamaDefaultModel?.trim() || "",
          }),
          listCustomProviderEndpoints(sql, user.id),
        ]);

        return Response.json({
          ok: true,
          providers,
          customEndpoints,
          vaultInfo: getVaultBackendInfo(),
        });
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
          customId?: string;
          label?: string;
          apiKey?: string;
          baseUrl?: string;
          customModel?: string;
          verify?: boolean;
        } | null;

        const providerId = body?.providerId?.trim() ?? "";

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);

        try {
          if (body?.action === "delete") {
            const deleteTarget =
              body.customId && body.customId !== "custom"
                ? (body.customId.startsWith("custom:") ? body.customId : `custom:${body.customId}`)
                : providerId;
            if (!isValidProviderId(deleteTarget) && !isCustomProviderStorageId(deleteTarget)) {
              return Response.json({ ok: false, error: "Unsupported model provider ID." }, { status: 400 });
            }
            await deleteUserProviderKey(sql, user.id, deleteTarget);
            return Response.json({ ok: true, deleted: deleteTarget });
          }

          if (!isValidProviderId(providerId)) {
            return Response.json({ ok: false, error: "Unsupported model provider ID." }, { status: 400 });
          }

          const result = await saveUserProviderKey(sql, user.id, {
            providerId,
            customId: body?.customId,
            label: body?.label,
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

      DELETE: async ({ request }) => {
        let user;
        try {
          user = await requireApiUser(request);
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json({ ok: false, error: "Authentication required." }, { status: 401 });
          }
          return Response.json({ ok: false, error: "Authentication error." }, { status: 500 });
        }

        const url = new URL(request.url);
        const body = (await request.json().catch(() => null)) as {
          providerId?: string;
          customId?: string;
        } | null;

        const rawId = (url.searchParams.get("providerId") ?? body?.providerId ?? "").trim();
        const customId = (url.searchParams.get("customId") ?? body?.customId ?? "").trim();
        const deleteTarget =
          customId && customId !== "custom"
            ? (customId.startsWith("custom:") ? customId : `custom:${customId}`)
            : rawId;

        if (!isValidProviderId(deleteTarget) && !isCustomProviderStorageId(deleteTarget)) {
          return Response.json({ ok: false, error: "Unsupported model provider ID." }, { status: 400 });
        }

        const sql = await getSql();
        await ensureProjectUserProfile(sql, user);
        await deleteUserProviderKey(sql, user.id, deleteTarget);
        return Response.json({ ok: true, deleted: deleteTarget });
      },
    },
  },
});

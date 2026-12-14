import { createFileRoute } from "@tanstack/react-router";

const notImplemented = async () =>
  Response.json({ ok: false, error: "Not implemented yet." }, { status: 501 });

export const Route = createFileRoute("/api/deploy/env")({
  server: {
    handlers: {
      GET: notImplemented,
      POST: notImplemented,
      DELETE: notImplemented,
    },
  },
});

import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
// @ts-expect-error JS plugin alongside TS vite config
import { grokPwaPlugin } from "./scripts/grok-pwa-plugin.mjs";
// @ts-expect-error JS plugin alongside TS vite config
import { appEnvPlugin } from "./scripts/app-env-plugin.mjs";

/**
 * Standalone desktop build target producing a pure Node HTTP server + static
 * client bundle in `.desktop-output/` via Nitro's `node-server` preset.
 * `vite.config.ts` remains untouched so web/Vercel deployments continue unchanged.
 */
export default defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [
    appEnvPlugin(),
    grokPwaPlugin(),
    tailwindcss(),
    tanstackStart(),
    nitro({
      preset: "node-server",
      output: {
        dir: ".desktop-output",
      },
      serverDir: "./server",
    }),
    viteReact(),
  ],
});

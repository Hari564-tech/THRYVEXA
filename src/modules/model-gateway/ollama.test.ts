import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  OllamaProvider,
  chatWithToolFallback,
  formatOllamaError,
  normalizeOllamaBaseUrl,
} from "./ollama.server.ts";
import { getUserSettings, updateUserSettings } from "../settings/user-settings.server.ts";

test("OllamaProvider validates base URL, lists models, reads model info, and streams NDJSON chat", async () => {
  assert.equal(normalizeOllamaBaseUrl("http://localhost:11434/"), "http://localhost:11434");
  assert.throws(() => normalizeOllamaBaseUrl("ftp://bad-host"));

  const encoder = new TextEncoder();
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/api/version")) {
      return new Response(JSON.stringify({ version: "0.6.8" }), { status: 200 });
    }
    if (url.endsWith("/api/tags")) {
      return new Response(
        JSON.stringify({
          models: [
            {
              name: "qwen2.5-coder:7b",
              size: 4_700_000_000,
              details: { family: "qwen2", parameter_size: "7B", quantization_level: "Q4_K_M" },
              capabilities: ["completion", "tools"],
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.endsWith("/api/show")) {
      return new Response(
        JSON.stringify({
          capabilities: ["completion", "tools"],
          model_info: { "qwen2.context_length": 32768 },
          details: { family: "qwen2", parameter_size: "7B" },
        }),
        { status: 200 },
      );
    }
    if (url.endsWith("/api/embed")) {
      return new Response(JSON.stringify({ embeddings: [[0.1, 0.2, 0.3]] }), { status: 200 });
    }
    if (url.endsWith("/api/chat")) {
      const ndjson = [
        JSON.stringify({ message: { content: "Hello " } }),
        JSON.stringify({ message: { content: "world!" }, prompt_eval_count: 14, eval_count: 4 }),
      ].join("\n") + "\n";
      return new Response(
        new ReadableStream({
          start(ctrl) {
            ctrl.enqueue(encoder.encode(ndjson));
            ctrl.close();
          },
        }),
        { status: 200 },
      );
    }
    return new Response("Not found", { status: 404 });
  };

  const provider = new OllamaProvider({ baseUrl: "http://127.0.0.1:11434", fetchImpl: mockFetch });
  const conn = await provider.testConnection();
  assert.equal(conn.ok, true);
  assert.equal(conn.version, "0.6.8");
  assert.equal(conn.modelsCount, 1);

  const models = await provider.listModels();
  assert.equal(models[0].name, "qwen2.5-coder:7b");
  assert.equal(models[0].contextLength, 32768);
  assert.equal(models[0].capabilities.tools, true);

  let streamed = "";
  const chatRes = await provider.chat([{ role: "user", content: "Hi" }], {
    model: "qwen2.5-coder:7b",
    stream: true,
    onDelta: (d) => {
      if (d.text) streamed += d.text;
    },
  });
  assert.equal(chatRes.ok, true);
  assert.equal(chatRes.text, "Hello world!");
  assert.equal(streamed, "Hello world!");

  const vecs = await provider.embed(["test chunk"], "nomic-embed-text");
  assert.deepEqual(vecs, [[0.1, 0.2, 0.3]]);
});

test("chatWithToolFallback repairs malformed JSON tool payloads up to 3 attempts", async () => {
  let calls = 0;
  const mockFetch: typeof fetch = async () => {
    calls += 1;
    if (calls === 1) {
      // Invalid tool JSON on first attempt
      return new Response(JSON.stringify({ message: { content: "{not-json" } }), { status: 200 });
    }
    // Valid JSON on second attempt after validator error feedback
    return new Response(
      JSON.stringify({
        message: { content: JSON.stringify({ tool: "read_file", args: { path: "package.json" } }) },
      }),
      { status: 200 },
    );
  };

  const provider = new OllamaProvider({ fetchImpl: mockFetch });
  const res = await chatWithToolFallback(provider, {
    model: "llama3.2:3b",
    supportsNativeTools: false,
    messages: [{ role: "user", content: "Read package.json" }],
    tools: [
      {
        name: "read_file",
        description: "Read workspace file",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
    ],
  });

  assert.equal(calls, 2);
  assert.equal(res.ok, true);
  assert.equal(res.usedStructuredFallback, true);
  assert.equal(res.toolCalls.length, 1);
  assert.equal(res.toolCalls[0].name, "read_file");
  assert.equal(res.toolCalls[0].arguments.path, "package.json");
});

test("Ollama error formatter translates common errors and settings persist Ollama configuration in PGLite", async (t) => {
  assert.match(formatOllamaError(new Error("connect ECONNREFUSED 127.0.0.1:11434")), /Ollama not running/);
  assert.match(formatOllamaError(new Error("HTTP 404 model not found"), "foo:7b"), /Model not found: foo:7b/);
  assert.match(formatOllamaError(new Error("CUDA out of memory")), /reduce num_ctx/);

  const pg = new PGlite();
  await pg.waitReady;
  t.after(async () => {
    await pg.close();
  });

  const root = process.cwd();
  await pg.exec(readFileSync(join(root, "migrations", "0001_auth.sql"), "utf8"));
  await pg.exec(readFileSync(join(root, "migrations", "0002_workspace.sql"), "utf8"));
  await pg.exec(readFileSync(join(root, "migrations", "0003_nexus_ide.sql"), "utf8"));

  const sql = {
    query: async <T = Record<string, unknown>>(text: string, params?: unknown[]) => {
      const res = await pg.query<T>(text, params);
      return res.rows;
    },
  };

  const user = { id: "usr_ollama_1", email: "ollama@nexus.local", name: "Ollama Tester" };
  const saved = await updateUserSettings(
    user,
    {
      preferences: {
        ollamaBaseUrl: "http://localhost:11434",
        ollamaDefaultModel: "ollama:nemotron-3-super:cloud",
        ollamaFallbackModel: "groq-gpt-120b",
        ollamaNumCtx: 16384,
        ollamaTemperature: 0.15,
        ollamaNumPredict: 4096,
        ollamaKeepAlive: "10m",
        ollamaTimeoutMs: 90000,
        maxConcurrentAgents: 2,
        roleModels: { architect: "ollama:nemotron-3-super:cloud", debugger: "groq-gpt-120b" },
      },
    },
    sql,
  );
  const reloaded = await getUserSettings(user, sql);
  assert.equal(saved.preferences.ollamaBaseUrl, "http://localhost:11434");
  assert.equal(reloaded.preferences.ollamaDefaultModel, "ollama:nemotron-3-super:cloud");
  assert.equal(reloaded.preferences.ollamaNumCtx, 16384);
  assert.equal(reloaded.preferences.maxConcurrentAgents, 2);
  assert.equal(reloaded.preferences.roleModels.architect, "ollama:nemotron-3-super:cloud");
});

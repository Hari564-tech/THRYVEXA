import assert from "node:assert/strict";
import test from "node:test";
import { FallbackPolicySchema } from "../../modules/shared/contracts.ts";
import { createAcceptancePglite, loadSrcModule, withEnv } from "./helpers/pglite-harness.ts";
import {
  startAnthropicSseServer,
  startGeminiSseServer,
  startOllamaServer,
  startOpenAISseServer,
} from "./helpers/protocol-servers.ts";

interface GatewayStreamChunk {
  type: "delta" | "reasoning" | "usage" | "meta";
  text?: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  source?: "provider" | "estimated";
  provider?: string;
  model?: string;
  fallbackFrom?: string;
}

test("M3-01: Model registry & schemas remove tyc-local/local stubs and support all 14+ providers & FallbackPolicy", async () => {
  assert.deepEqual(FallbackPolicySchema.options, ["auto", "hybrid", "local_only", "cloud_only"]);

  const typesMod = await loadSrcModule<{
    ModelProviderIdSchema?: { options?: string[] };
  }>("modules/model-gateway/types.ts");
  const registryMod = await loadSrcModule<{
    DEFAULT_MODEL_CATALOG: Array<{ id: string; provider: string }>;
  }>("modules/model-gateway/registry.ts");

  if (typesMod.ModelProviderIdSchema?.options) {
    const opts = new Set(typesMod.ModelProviderIdSchema.options);
    assert.ok(!opts.has("tyc-local"), "tyc-local must be removed");
    assert.ok(!opts.has("local"), "local mock stub must be removed");
    for (const expected of [
      "openai",
      "anthropic",
      "gemini",
      "xai",
      "deepseek",
      "groq",
      "mistral",
      "together",
      "fireworks",
      "perplexity",
      "cohere",
      "openrouter",
      "custom",
      "ollama",
    ]) {
      assert.ok(opts.has(expected), `Expected provider '${expected}' in ModelProviderIdSchema`);
    }
  }

  for (const entry of registryMod.DEFAULT_MODEL_CATALOG) {
    assert.notEqual(entry.id, "tyc-local");
    assert.notEqual(entry.provider, "tyc-local");
    assert.notEqual(entry.provider, "local");
  }
});

test("M3-02: streamGatewayCompletion parses OpenAI SSE, Anthropic SSE, Gemini SSE, and Ollama NDJSON", async (t) => {
  const { pg, sql } = await createAcceptancePglite();
  const openaiServer = await startOpenAISseServer({
    chunks: ["OpenAI ", "delta!"],
    reasoningChunks: ["step-1 "],
  });
  const anthropicServer = await startAnthropicSseServer({
    chunks: ["Claude ", "delta!"],
    thinking: "thinking-step",
  });
  const geminiServer = await startGeminiSseServer({
    chunks: ["Gemini ", "delta!"],
  });
  const ollamaServer = await startOllamaServer({
    models: ["llama3.2:latest"],
    chatChunks: ["Ollama ", "NDJSON!"],
  });

  t.after(async () => {
    await openaiServer.close();
    await anthropicServer.close();
    await geminiServer.close();
    await ollamaServer.close();
    await pg.close();
  });

  const streamMod = await loadSrcModule<{
    streamGatewayCompletion: (
      input: Record<string, unknown>,
      options?: { signal?: AbortSignal; sql?: unknown },
    ) => AsyncGenerator<GatewayStreamChunk>;
  }>("modules/model-gateway/stream.server.ts");

  assert.equal(typeof streamMod.streamGatewayCompletion, "function");

  // Route cloud provider hosts to local node:http protocol test servers via fetchImpl
  const localRoutingFetch: typeof fetch = (input, init) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(urlStr);
    if (parsed.hostname === "api.openai.com") {
      return fetch(`${openaiServer.url}${parsed.pathname}${parsed.search}`, init);
    }
    if (parsed.hostname === "api.anthropic.com") {
      return fetch(`${anthropicServer.url}${parsed.pathname}${parsed.search}`, init);
    }
    if (parsed.hostname === "generativelanguage.googleapis.com") {
      return fetch(`${geminiServer.url}${parsed.pathname}${parsed.search}`, init);
    }
    return fetch(input, init);
  };

  async function collectChunks(input: Record<string, unknown>): Promise<GatewayStreamChunk[]> {
    const out: GatewayStreamChunk[] = [];
    for await (const chunk of streamMod.streamGatewayCompletion(
      { fetchImpl: localRoutingFetch, retryBaseDelayMs: 1, ...input },
      { sql },
    )) {
      out.push(chunk);
    }
    return out;
  }

  await withEnv(
    {
      OPENAI_API_KEY: undefined,
      ANTHROPIC_API_KEY: undefined,
      GEMINI_API_KEY: undefined,
      OPENROUTER_API_KEY: undefined,
      OLLAMA_BASE_URL: undefined,
    },
    async () => {
      // 1. OpenAI SSE
      const oaiChunks = await collectChunks({
        preferredModelId: "gpt-4.1",
        keys: { openaiKey: "sk-test-openai-0123456789abcdef" },
        messages: [{ role: "user", content: "hi" }],
      });
      const oaiText = oaiChunks
        .filter((c) => c.type === "delta")
        .map((c) => c.text ?? "")
        .join("");
      assert.equal(oaiText, "OpenAI delta!");
      const oaiUsage = oaiChunks.find((c) => c.type === "usage");
      assert.ok(oaiUsage && (oaiUsage.totalTokens ?? 0) >= 20);

      // 2. Custom OpenAI-compatible baseUrl (direct real fetch without host rewrite)
      const customChunks = await collectChunks({
        fetchImpl: fetch,
        preferredModelId: "custom-model",
        keys: {
          customBaseUrl: `${openaiServer.url}/v1`,
          customApiKey: "custom-key-123",
          customModel: "my-custom-model",
        },
        messages: [{ role: "user", content: "hi" }],
      });
      assert.equal(
        customChunks
          .filter((c) => c.type === "delta")
          .map((c) => c.text ?? "")
          .join(""),
        "OpenAI delta!",
      );

      // 3. Anthropic SSE
      const antChunks = await collectChunks({
        preferredModelId: "claude-sonnet-4-20250514",
        keys: { anthropicKey: "sk-ant-test-0123456789abcdef" },
        messages: [{ role: "user", content: "hi" }],
      });
      assert.equal(
        antChunks
          .filter((c) => c.type === "delta")
          .map((c) => c.text ?? "")
          .join(""),
        "Claude delta!",
      );
      assert.ok(antChunks.some((c) => c.type === "usage" && (c.totalTokens ?? 0) > 0));
      assert.ok(antChunks.some((c) => c.type === "reasoning" && c.text === "thinking-step"));

      // 4. Gemini SSE
      const gemChunks = await collectChunks({
        preferredModelId: "gemini-flash",
        keys: { geminiKey: "AIzaTestGeminiKey0123456789abcdef" },
        messages: [{ role: "user", content: "hi" }],
      });
      assert.equal(
        gemChunks
          .filter((c) => c.type === "delta")
          .map((c) => c.text ?? "")
          .join(""),
        "Gemini delta!",
      );
      assert.ok(gemChunks.some((c) => c.type === "usage" && (c.totalTokens ?? 0) === 18));

      // 5. Ollama NDJSON (direct real fetch)
      const ollChunks = await collectChunks({
        fetchImpl: fetch,
        preferredModelId: "ollama:llama3.2:latest",
        keys: { ollamaBaseUrl: ollamaServer.url },
        messages: [{ role: "user", content: "hi" }],
      });
      assert.equal(
        ollChunks
          .filter((c) => c.type === "delta")
          .map((c) => c.text ?? "")
          .join(""),
        "Ollama NDJSON!",
      );
      assert.ok(ollChunks.some((c) => c.type === "usage" && (c.totalTokens ?? 0) === 15));
    },
  );
});

test("M3-03: FallbackPolicy (local_only, cloud_only, hybrid) and resolveExecutionModel per-task/per-agent priority", async (t) => {
  const { pg, sql } = await createAcceptancePglite();
  const failingCloud = await startOpenAISseServer({ failWithStatus: 503 });
  const ollamaServer = await startOllamaServer({
    models: ["llama3.2:latest"],
    chatChunks: ["Hybrid ", "fallback ", "ok"],
  });

  t.after(async () => {
    await failingCloud.close();
    await ollamaServer.close();
    await pg.close();
  });

  const streamMod = await loadSrcModule<{
    streamGatewayCompletion: (
      input: Record<string, unknown>,
      options?: { signal?: AbortSignal; sql?: unknown },
    ) => AsyncGenerator<GatewayStreamChunk>;
    resolveExecutionModel?: (input: Record<string, unknown>, sql?: unknown) => Promise<any> | any;
  }>("modules/model-gateway/stream.server.ts");

  const executorMod = await loadSrcModule<{
    resolveExecutionModel?: (input: Record<string, unknown>, sql?: unknown) => Promise<any> | any;
  }>("modules/model-gateway/executor.server.ts");

  const resolveModelFn = streamMod.resolveExecutionModel ?? executorMod.resolveExecutionModel;
  assert.equal(typeof resolveModelFn, "function", "Expected resolveExecutionModel export");
  if (!resolveModelFn) {
    throw new Error("Expected resolveExecutionModel export");
  }

  // Verify priority: taskModelId > customAgentModelId > roleModels[roleId] > defaultModelId
  const taskWins = await resolveModelFn(
    {
      taskModelId: "anthropic/claude-sonnet-4",
      customAgentModelId: "gpt-4.1",
      roleId: "coder",
      userSettings: {
        defaultModelId: "gemini-flash",
        preferences: { roleModels: { coder: "deepseek-chat" } },
      },
    },
    sql,
  );
  assert.ok(String(taskWins.modelId ?? taskWins.model ?? taskWins).includes("claude-sonnet-4"));
  assert.equal(taskWins.source, "task");

  const agentWins = await resolveModelFn(
    {
      taskModelId: null,
      customAgentModelId: "gpt-4.1",
      roleId: "coder",
      userSettings: {
        defaultModelId: "gemini-flash",
        preferences: { roleModels: { coder: "deepseek-chat" } },
      },
    },
    sql,
  );
  assert.ok(String(agentWins.modelId ?? agentWins.model ?? agentWins).includes("gpt-4.1"));
  assert.equal(agentWins.source, "custom_agent");

  const roleWins = await resolveModelFn(
    {
      taskModelId: null,
      customAgentModelId: null,
      roleId: "coder",
      userSettings: {
        defaultModelId: "gemini-flash",
        preferences: { roleModels: { coder: "deepseek-chat" } },
      },
    },
    sql,
  );
  assert.ok(String(roleWins.modelId ?? roleWins.model ?? roleWins).includes("deepseek-chat"));
  assert.equal(roleWins.source, "role");

  const defaultWins = await resolveModelFn(
    {
      taskModelId: null,
      customAgentModelId: null,
      roleId: "planner",
      userSettings: {
        defaultModelId: "gemini-flash",
        preferences: { roleModels: { coder: "deepseek-chat" } },
      },
    },
    sql,
  );
  assert.ok(String(defaultWins.modelId ?? defaultWins.model ?? defaultWins).includes("gemini-flash"));
  assert.equal(defaultWins.source, "user_default");

  const failingOpenAiFetch: typeof fetch = (input, init) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(urlStr);
    if (parsed.hostname === "api.openai.com") {
      return fetch(`${failingCloud.url}${parsed.pathname}${parsed.search}`, init);
    }
    return fetch(input, init);
  };

  await withEnv(
    {
      OPENAI_API_KEY: undefined,
      ANTHROPIC_API_KEY: undefined,
      GEMINI_API_KEY: undefined,
      OPENROUTER_API_KEY: undefined,
      OLLAMA_BASE_URL: undefined,
    },
    async () => {
      // 1. local_only enforces Ollama even if cloud provider was requested
      const localChunks: GatewayStreamChunk[] = [];
      for await (const chunk of streamMod.streamGatewayCompletion(
        {
          fetchImpl: failingOpenAiFetch,
          retryBaseDelayMs: 1,
          maxRetriesPerEndpoint: 0,
          preferredModelId: "gpt-4.1",
          fallbackPolicy: "local_only",
          keys: {
            openaiKey: "sk-test-failing-0123456789abcdef",
            ollamaBaseUrl: ollamaServer.url,
          },
          messages: [{ role: "user", content: "hi" }],
        },
        { sql },
      )) {
        localChunks.push(chunk);
      }
      assert.equal(
        localChunks
          .filter((c) => c.type === "delta")
          .map((c) => c.text ?? "")
          .join(""),
        "Hybrid fallback ok",
      );

      // 2. hybrid falls back to healthy Ollama on cloud 503 and emits meta.fallbackFrom
      const hybridChunks: GatewayStreamChunk[] = [];
      for await (const chunk of streamMod.streamGatewayCompletion(
        {
          fetchImpl: failingOpenAiFetch,
          retryBaseDelayMs: 1,
          maxRetriesPerEndpoint: 0,
          preferredModelId: "gpt-4.1",
          fallbackPolicy: "hybrid",
          keys: {
            openaiKey: "sk-test-failing-0123456789abcdef",
            ollamaBaseUrl: ollamaServer.url,
          },
          messages: [{ role: "user", content: "hi" }],
        },
        { sql },
      )) {
        hybridChunks.push(chunk);
      }
      assert.equal(
        hybridChunks
          .filter((c) => c.type === "delta")
          .map((c) => c.text ?? "")
          .join(""),
        "Hybrid fallback ok",
      );
      assert.ok(
        hybridChunks.some((c) => c.type === "meta" && Boolean(c.fallbackFrom)),
        "Expected meta chunk with fallbackFrom on hybrid fallback",
      );

      // 3. cloud_only rejects instead of falling back to Ollama
      await assert.rejects(async () => {
        for await (const _chunk of streamMod.streamGatewayCompletion(
          {
            fetchImpl: failingOpenAiFetch,
            retryBaseDelayMs: 1,
            maxRetriesPerEndpoint: 0,
            preferredModelId: "gpt-4.1",
            fallbackPolicy: "cloud_only",
            keys: {
              openaiKey: "sk-test-failing-0123456789abcdef",
              ollamaBaseUrl: ollamaServer.url,
            },
            messages: [{ role: "user", content: "hi" }],
          },
          { sql },
        )) {
          /* consume */
        }
      });
    },
  );
});

test("M3-04: Ollama lifecycle probes /api/version, /api/tags, /api/ps, streams /api/pull, and deletes via DELETE /api/delete", async (t) => {
  const ollamaServer = await startOllamaServer({
    models: ["llama3.2:latest"],
    runningModels: ["llama3.2:latest"],
  });
  t.after(async () => {
    await ollamaServer.close();
  });

  const ollamaMod = await loadSrcModule<Record<string, (...args: any[]) => Promise<any>>>(
    "modules/model-gateway/ollama.server.ts",
  );

  assert.equal(typeof ollamaMod.detectOllamaStatus, "function");
  assert.equal(typeof ollamaMod.pullOllamaModel, "function");
  assert.equal(typeof ollamaMod.deleteOllamaModel, "function");

  const status = await ollamaMod.detectOllamaStatus(ollamaServer.url);
  assert.equal(status.running ?? status.available ?? status.ok, true);
  assert.equal(status.version, "0.6.2");
  const installedList = status.tags ?? status.models;
  assert.ok(Array.isArray(installedList) && installedList.length >= 1);
  assert.ok(
    Array.isArray(status.runningModels ?? status.activeModels) &&
      (status.runningModels ?? status.activeModels).length >= 1,
    "Expected /api/ps running models in Ollama status",
  );

  // Pull a new model
  const pullEvents: unknown[] = [];
  await ollamaMod.pullOllamaModel(ollamaServer.url, "qwen2.5-coder:7b", (evt: unknown) => {
    pullEvents.push(evt);
  });
  assert.ok(ollamaServer.getModels().includes("qwen2.5-coder:7b"));
  assert.ok(pullEvents.length >= 1 || ollamaServer.requests.some((r) => r.url === "/api/pull"));

  // Delete the pulled model
  await ollamaMod.deleteOllamaModel(ollamaServer.url, "qwen2.5-coder:7b");
  assert.ok(!ollamaServer.getModels().includes("qwen2.5-coder:7b"));
  assert.ok(ollamaServer.requests.some((r) => r.method === "DELETE" && r.url === "/api/delete"));
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  configuredProvidersFromKeys,
  executeGatewayCompletion,
  resolveGatewayChain,
} from "./executor.server.ts";
import { mergeModelCatalogs, normalizeOpenRouterModel, testOpenRouterKey } from "./openrouter.server.ts";
import { selectModelRoute, DEFAULT_MODEL_CATALOG } from "./registry.ts";

test("normalizeOpenRouterModel parses OpenRouter pricing, modalities, and tools cleanly", () => {
  const normalized = normalizeOpenRouterModel({
    id: "qwen/qwen-2.5-coder-32b:free",
    name: "Qwen Coder 32B Free",
    context_length: 32768,
    pricing: { prompt: "0", completion: "0" },
    architecture: { input_modalities: ["text"] },
    supported_parameters: ["tools", "structured_outputs"],
  });
  assert.ok(normalized);
  assert.equal(normalized.provider, "openrouter");
  assert.equal(normalized.pricing.isFreeTier, true);
  assert.equal(normalized.capabilities.toolCalling, true);
  assert.equal(normalized.capabilities.structuredOutput, true);

  const paid = normalizeOpenRouterModel({
    id: "anthropic/claude-sonnet-4",
    pricing: { prompt: "0.000003", completion: "0.000015" },
    supported_parameters: ["tools", "reasoning"],
  });
  assert.ok(paid);
  assert.equal(paid.pricing.promptPer1MUsd, 3);
  assert.equal(paid.pricing.completionPer1MUsd, 15);
  assert.equal(paid.tier, "flagship");

  const merged = mergeModelCatalogs([paid]);
  assert.ok(merged.some((m) => m.id === "anthropic/claude-sonnet-4" && m.source === "openrouter_live"));
  assert.ok(merged.some((m) => m.id === "groq-gpt-120b"));
});

test("testOpenRouterKey masks secrets and detects invalid vs valid keys without leaking secrets", async () => {
  const secret = "sk-or-v1-secretkeymaterial9876543210";

  const badRes = await testOpenRouterKey(secret, (async () =>
    new Response("Unauthorized token sk-or-v1-secretkeymaterial9876543210", { status: 401 })) as typeof fetch);
  assert.equal(badRes.ok, false);
  assert.ok(!badRes.maskedKey.includes("secretkeymaterial"));
  assert.ok(!(badRes.error || "").includes("secretkeymaterial"));

  const okRes = await testOpenRouterKey(secret, (async () =>
    Response.json({
      data: { label: "Nexus BYOK", is_free_tier: false, limit_remaining: 4.75, usage: 0.25 },
    })) as typeof fetch);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.label, "Nexus BYOK");
  assert.equal(okRes.limitRemainingUsd, 4.75);
});

test("executeGatewayCompletion retries transient 503 and falls back across providers with cost accounting", async () => {
  let callCount = 0;
  const mockFetch = (async (url: string) => {
    callCount += 1;
    if (String(url).includes("openrouter")) {
      return new Response("upstream busy", { status: 503 });
    }
    return Response.json({
      choices: [{ message: { content: "Verified fallback answer", reasoning: "step check" } }],
      usage: { prompt_tokens: 1000, completion_tokens: 500 },
    });
  }) as typeof fetch;

  const chain = resolveGatewayChain({
    mode: "quality",
    preferredModelId: "anthropic/claude-sonnet-4",
    keys: { openrouterKey: "sk-or-v1-test1234567890", groqKey: "gsk_test123456789012345" },
  });
  assert.ok(chain.length >= 2);
  assert.equal(chain[0].provider, "openrouter");

  const result = await executeGatewayCompletion({
    messages: [{ role: "user", content: "Explain workspace architecture" }],
    mode: "quality",
    keys: { openrouterKey: "sk-or-v1-test1234567890", groqKey: "gsk_test123456789012345" },
    maxRetriesPerEndpoint: 1,
    fetchImpl: mockFetch,
  });

  assert.equal(result.ok, true);
  assert.equal(result.provider, "groq");
  assert.equal(result.text, "Verified fallback answer");
  assert.equal(result.attempts, 3); // 2 attempts on OpenRouter (503 + retry) -> 1 success on Groq
  assert.ok(result.estimatedCostUsd > 0);
  assert.equal(callCount, 3);
});

test("gateway honors explicit smart model selection, excludes local stub, and avoids OpenRouter on ollama slugs", async () => {
  const configured = configuredProvidersFromKeys({});
  assert.equal((configured as Set<string>).has("local"), false);
  assert.equal(configured.has("ollama"), false);
  assert.equal(configured.size, 0);

  const budgetNoKeys = selectModelRoute({
    mode: "budget",
    taskComplexity: "low",
    configuredProviders: configured,
    catalog: DEFAULT_MODEL_CATALOG,
  });
  assert.equal(budgetNoKeys.primary, null);

  const smartSelected = selectModelRoute({
    mode: "smart",
    preferredModelId: "gemini-flash",
    taskComplexity: "medium",
    configuredProviders: new Set(["groq", "gemini"]),
    catalog: DEFAULT_MODEL_CATALOG,
  });
  assert.equal(smartSelected.primary?.id, "gemini-flash");

  const ollamaChain = resolveGatewayChain({
    mode: "smart",
    preferredModelId: "ollama/qwen2.5-coder:7b",
    keys: { openrouterKey: "sk-or-v1-test1234567890" },
  });
  assert.equal(ollamaChain.some((ep) => ep.model.startsWith("ollama/")), false);

  const missingCreds = await executeGatewayCompletion({
    messages: [{ role: "user", content: "Hello" }],
    mode: "smart",
    keys: {},
  });
  assert.equal(missingCreds.ok, false);
  assert.equal(missingCreds.attempts, 0);
  assert.match(missingCreds.error || "", /No configured model provider/i);

  // Anthropic direct native /v1/messages execution & OpenAI-compatible new providers
  const multiProviderFetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes("api.anthropic.com/v1/messages")) {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { system?: string; model?: string };
      assert.equal(parsed.model, "claude-sonnet-4-20250514");
      assert.ok(parsed.system?.includes("Helpful"));
      return Response.json({
        content: [{ type: "text", text: "Anthropic native response" }],
        usage: { input_tokens: 120, output_tokens: 45 },
      });
    }
    return Response.json({
      choices: [{ message: { content: "OpenAI-compatible response" } }],
      usage: { prompt_tokens: 50, completion_tokens: 20 },
    });
  }) as typeof fetch;

  const anthropicRes = await executeGatewayCompletion({
    messages: [
      { role: "system", content: "Helpful" },
      { role: "user", content: "Ping" },
    ],
    preferredModelId: "claude-sonnet-4-20250514",
    keys: { anthropicKey: "sk-ant-test1234567890" },
    fetchImpl: multiProviderFetch,
  });
  assert.equal(anthropicRes.ok, true);
  assert.equal(anthropicRes.provider, "anthropic");
  assert.equal(anthropicRes.text, "Anthropic native response");

  const customRes = await executeGatewayCompletion({
    messages: [{ role: "user", content: "Ping" }],
    preferredModelId: "custom:my-local-qwen",
    keys: { customBaseUrl: "http://127.0.0.1:1234/v1", customApiKey: "none" },
    fetchImpl: multiProviderFetch,
  });
  assert.equal(customRes.ok, true);
  assert.equal(customRes.provider, "custom");
});

import type { SqlClient } from "../projects/projects.server.ts";
import { redactSecrets } from "../security/redact.ts";
import { DEFAULT_MODEL_CATALOG, estimateCostUsd } from "./registry.ts";
import {
  buildProviderRequestPayload,
  configuredProvidersFromKeys,
  extractOpenRouterByokKey,
  resolveEndpointForDescriptor,
  resolveExecutionModel,
  resolveGatewayChain,
  streamGatewayCompletion,
  type CloudProviderName,
  type GatewayCompletionMessage,
  type GatewayCompletionResult,
  type GatewayExecuteInput,
  type GatewayKeys,
  type GatewayStreamChunk,
  type GatewayUserSettingsLike,
  type ResolvedExecutionModel,
  type ResolvedProviderEndpoint,
} from "./stream.server.ts";

export {
  buildProviderRequestPayload,
  configuredProvidersFromKeys,
  extractOpenRouterByokKey,
  resolveEndpointForDescriptor,
  resolveExecutionModel,
  resolveGatewayChain,
  streamGatewayCompletion,
  type CloudProviderName,
  type GatewayCompletionMessage,
  type GatewayCompletionResult,
  type GatewayExecuteInput,
  type GatewayKeys,
  type GatewayStreamChunk,
  type GatewayUserSettingsLike,
  type ResolvedExecutionModel,
  type ResolvedProviderEndpoint,
};

export interface ExecuteGatewayCompletionOptions extends GatewayExecuteInput {
  stream?: boolean;
  sql?: SqlClient;
  onDelta?: (text: string) => void;
  onReasoning?: (text: string) => void;
  onMeta?: (meta: { provider: string; model: string; fallbackFrom?: string }) => void;
}

export async function executeGatewayCompletion(
  options: ExecuteGatewayCompletionOptions,
): Promise<GatewayCompletionResult> {
  const resolved = resolveExecutionModel({
    taskModelId: options.taskModelId,
    customAgentModelId: options.customAgentModelId,
    roleId: options.roleId,
    preferredModelId: options.preferredModelId,
    mode: options.mode,
    fallbackPolicy: options.fallbackPolicy,
    userSettings: options.userSettings,
  });

  let attempts = 0;
  let text = "";
  let reasoning = "";
  let provider = "none";
  let model = resolved.modelId ?? "none";
  let fallbackFrom: string | undefined;
  let promptTokens = 0;
  let completionTokens = 0;
  let usageSource: "provider" | "estimated" = "estimated";

  const catalog = options.catalog?.length ? options.catalog : DEFAULT_MODEL_CATALOG;

  try {
    for await (const chunk of streamGatewayCompletion(
      {
        ...options,
        onAttempt: () => {
          attempts += 1;
          options.onAttempt?.();
        },
      },
      { signal: options.signal, sql: options.sql },
    )) {
      if (chunk.type === "meta") {
        provider = chunk.provider;
        model = chunk.model;
        fallbackFrom = chunk.fallbackFrom;
        options.onMeta?.({
          provider: chunk.provider,
          model: chunk.model,
          fallbackFrom: chunk.fallbackFrom,
        });
      } else if (chunk.type === "delta") {
        text += chunk.text;
        options.onDelta?.(chunk.text);
      } else if (chunk.type === "reasoning") {
        reasoning += chunk.text;
        options.onReasoning?.(chunk.text);
      } else if (chunk.type === "usage") {
        promptTokens = chunk.promptTokens;
        completionTokens = chunk.completionTokens;
        usageSource = chunk.source;
      }
    }

    const descriptor = catalog.find((d) => d.id === model);
    const estimatedCostUsd =
      provider === "ollama" || !descriptor
        ? 0
        : estimateCostUsd(descriptor.pricing, promptTokens, completionTokens);

    return {
      ok: true,
      text,
      reasoning: reasoning || undefined,
      provider,
      model,
      ...(fallbackFrom ? { fallbackFrom } : {}),
      promptTokens,
      completionTokens,
      usageSource,
      estimatedCostUsd,
      attempts,
    };
  } catch (err) {
    return {
      ok: false,
      text: "",
      provider,
      model,
      promptTokens: 0,
      completionTokens: 0,
      usageSource: "estimated",
      estimatedCostUsd: 0,
      attempts,
      error: redactSecrets(err instanceof Error ? err.message : "Model execution failed."),
    };
  }
}

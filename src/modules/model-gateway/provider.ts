export type ProviderMessageRole = "system" | "user" | "assistant" | "tool";

export interface ProviderToolCall {
  id?: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ProviderMessage {
  role: ProviderMessageRole;
  content: string;
  name?: string;
  tool_calls?: ProviderToolCall[];
}

export interface ProviderToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ProviderModelInfo {
  name: string;
  provider: "ollama" | "openrouter" | "groq" | "gemini" | "openai" | "anthropic" | "local";
  sizeBytes?: number;
  digest?: string;
  modifiedAt?: string;
  family?: string;
  parameterSize?: string;
  quantization?: string;
  contextLength?: number;
  capabilities: {
    completion: boolean;
    tools: boolean;
    thinking: boolean;
    embedding: boolean;
  };
}

export interface ProviderModelDetail extends ProviderModelInfo {
  template?: string;
  rawDetails?: Record<string, unknown>;
}

export interface ProviderRuntimeOptions {
  num_ctx?: number;
  temperature?: number;
  top_p?: number;
  num_predict?: number;
  seed?: number;
  keep_alive?: string;
  timeoutMs?: number;
}

export interface ProviderChatOptions {
  model: string;
  tools?: ProviderToolDefinition[];
  format?: "json" | Record<string, unknown>;
  options?: ProviderRuntimeOptions;
  stream?: boolean;
  onDelta?: (delta: { text?: string; thinking?: string }) => void;
  signal?: AbortSignal;
}

export interface ProviderChatResult {
  ok: boolean;
  provider: string;
  model: string;
  text: string;
  thinking?: string;
  toolCalls: ProviderToolCall[];
  usedStructuredFallback: boolean;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  error?: string;
}

export interface PullProgressEvent {
  status: string;
  digest?: string;
  total?: number;
  completed?: number;
  percent?: number;
}

export interface LLMProvider {
  readonly id: string;
  listModels(): Promise<ProviderModelInfo[]>;
  getModelInfo(name: string): Promise<ProviderModelDetail>;
  chat(messages: ProviderMessage[], opts: ProviderChatOptions): Promise<ProviderChatResult>;
  embed(texts: string[], model?: string): Promise<number[][]>;
  pullModel(
    name: string,
    onProgress?: (ev: PullProgressEvent) => void,
    signal?: AbortSignal,
  ): Promise<void>;
}

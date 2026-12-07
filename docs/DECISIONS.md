# Architecture & Engineering Decisions (`docs/DECISIONS.md`)

Records autonomous engineering decisions made across Milestones **M1–M8** without blocking user progress unnecessarily.

## M1 Decisions
1. **Extend Existing Codebase Cleanly**: Retain existing TanStack Start (`React 19`, `Vite 8`, `Nitro`), Better Auth, PGLite/Neon Postgres adapter, and all 15 existing agent IDs (`src/modules/agents/catalog.ts`) while mapping/refactoring them cleanly into the Conductor + 14 specialist roles.
2. **Backend Ollama Proxy Only**: All Ollama requests (`/api/tags`, `/api/show`, `/api/chat`, `/api/embed`, `/api/pull`) execute server-side in `OllamaProvider` via TanStack Start API routes (`/api/ollama/*`) to eliminate browser CORS failures and protect URL/header validation against SSRF.
3. **Host Ollama Discovery & Validation**: `http://127.0.0.1:11434` is validated against loopback / configured hosts cleanly; default settings expose `baseUrl`, `defaultModel`, per-agent overrides, `fallbackModel`, `num_ctx`, `temperature`, `num_predict`, `keep_alive`, `requestTimeoutMs`, and `maxParallelAgents` (default `3`), persisted in `ide_user_settings.layout_preferences` (`user-settings.server.ts`).
4. **Unified `LLMProvider` Contract**: Designed around `listModels()`, `getModelInfo()`, `chat(messages, opts)`, `embed(texts, model?)`, and `pullModel(name, onProgress)` so `OllamaProvider` works identically alongside OpenRouter, Groq, and Gemini adapters, plus a schema-guided JSON tool-calling fallback (`{"tool":"...","args":{...}}`, up to 3 validation-repair retries) for models that lack native tool calling.

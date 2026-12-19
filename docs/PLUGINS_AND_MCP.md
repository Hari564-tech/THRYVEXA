# Plugins & MCP Configuration Guide

THRYVEXA v2 provides native, zero-external-SDK implementations for both the **Model Context Protocol (MCP)** and the **Sandboxed Plugin SDK**. All credentials, headers, and environment variables are encrypted at rest with AES-256-GCM via `src/modules/security/vault.server.ts` (backed by Electron `safeStorage` OS keychain on desktop).

---

## 1. Model Context Protocol (MCP) Client

Implementation: `src/modules/integrations/mcp-client.server.ts`  
Persistence: `ide_mcp_servers` table (`migrations/0007_thryvexa_v2.sql`) via `src/modules/integrations/mcp-store.server.ts`  
API routes: `/api/mcp/servers`, `/api/mcp/tools`  
UI Manager: **MCP** view (`src/components/ide/McpManagementView.tsx`)

### Supported Transports

| Transport | Runtime Support | Description |
| --- | --- | --- |
| `stdio` | Desktop & Node.js server | Spawns a child process (`shell: false`, no shell metacharacters), scrubs `LD_PRELOAD` / `DYLD_INSERT_LIBRARIES` / `NODE_OPTIONS`, injects vault-decrypted `encrypted_env`, communicates via newline-delimited JSON-RPC 2.0 on `stdin`/`stdout`, and ring-buffers up to 200 lines of `stderr` logs. Pooled via `McpStdioPool` with a 10-minute idle TTL reaper. Fails fast on serverless runtimes (`VERCEL=1`). |
| `sse` | All runtimes | Persistent `GET` stream (`Accept: text/event-stream`) parsing `event: endpoint` + `event: message`, correlated with JSON-RPC `POST` calls. |
| `streamable_http` | All runtimes | `POST` with `Accept: application/json, text/event-stream` and `Mcp-Session-Id` session tracking supporting both JSON and chunked SSE frames. |

### Supported MCP Capabilities
- `initialize` & `notifications/initialized`
- `tools/list` & `tools/call` (exposed to agents as `mcp__<serverSlug>__<toolName>`)
- `resources/list` & `resources/read`
- `prompts/list` & `prompts/get`

### Security & SSRF Rules
- **Loopback gating (`allow_localhost`)**: `localhost`, `127.0.0.1`, and `::1` are blocked by default unless the server entry explicitly sets `allow_localhost = true`.
- **Metadata always blocked**: Link-local and cloud metadata addresses (`169.254.0.0/16`, `fe80::/10`) are **always blocked**, even when `allow_localhost = true`.
- **Approval policy (`approval_policy`)**:
  - `always` — every tool invocation requires HITL approval
  - `mutating` *(default)* — mutating tools pause behind `ide_approval_requests` (`source: "mcp"`)
  - `never` — no approval prompt (use only for trusted read-only servers)

### Example Configuration (via `/api/mcp/servers` POST)

```json
{
  "name": "Local Docs MCP",
  "transport": "stdio",
  "command": "node",
  "args": ["./scripts/docs-mcp-server.mjs"],
  "env": { "DOCS_MODE": "readonly" },
  "allowedTools": ["*"],
  "approvalPolicy": "mutating"
}
```

```json
{
  "name": "Internal Streamable HTTP MCP",
  "transport": "streamable_http",
  "url": "https://mcp.example.com/mcp",
  "allowLocalhost": false,
  "headers": { "Authorization": "Bearer <stored-encrypted>" },
  "approvalPolicy": "mutating"
}
```

---

## 2. Sandboxed Plugin SDK

Implementation: `src/modules/plugins/sdk.ts`, `src/modules/plugins/sandbox.server.ts`, `src/modules/plugins/registry.server.ts`  
Adapters: `src/modules/plugins/adapters/{whatsapp,email,slack,github,webhook}.server.ts`  
API routes: `/api/plugins`, `/api/plugins/whatsapp/webhook`  
UI Hub: **Settings → Integrations** (`src/components/settings/ConnectorsHubPanel.tsx`)

### Built-In Connectors

| Plugin ID | Protocol / API | Key Tools | HITL Approval Required |
| --- | --- | --- | --- |
| `whatsapp` | Meta Business Cloud API + webhook | `send_message`, `list_templates` (+ inbound `GET`/`POST /api/plugins/whatsapp/webhook` verifying `hub.verify_token` & `X-Hub-Signature-256`) | `send_message` |
| `email` | Native TLS/STARTTLS SMTP + IMAP4rev1 + Gmail OAuth2 | `send_email`, `list_folders`, `search_messages`, `read_message` | `send_email` |
| `slack` | Slack Web API & incoming webhooks | `list_channels`, `read_channel_history`, `post_message`, `post_webhook` | `post_message`, `post_webhook` |
| `github` | GitHub REST API v3 | `list_repos`, `get_file`, `list_issues`, `create_issue`, `create_pull_request`, `trigger_workflow` | `create_issue`, `create_pull_request`, `trigger_workflow` |
| `webhook` | Extensible REST / webhook caller | `send_request` (HMAC-SHA256 `X-Thryvexa-Signature` header) | `send_request` |

### Sandbox Guarantees
- Every plugin tool input is validated with `zod` before execution.
- Outbound/mutating tools **fail closed** behind `ide_approval_requests` (`source: "plugin"`), surfaced in both `ConnectorsHubPanel` (`ApprovalInlineBanner`) and the global `ApprovalGateModal`.
- Per-call execution timeouts prevent runaway connectors.
- All returned errors, logs, and approval previews are scrubbed through `redactSecrets()`.
- Each HTTP-based adapter accepts an optional `apiBaseUrl` override for deterministic testing against local protocol test servers without live third-party credentials.

### Inbound WhatsApp Webhook Setup
- Verification endpoint: `GET /api/plugins/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...`
- Event receiver: `POST /api/plugins/whatsapp/webhook` (validates `X-Hub-Signature-256` HMAC-SHA256 against the configured app secret using constant-time comparison).

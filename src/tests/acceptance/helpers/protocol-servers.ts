import { createHmac } from "node:crypto";
import http from "node:http";
import net from "node:net";

export interface RecordedHttpRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export interface HttpTestServer {
  url: string;
  port: number;
  requests: RecordedHttpRequest[];
  close: () => Promise<void>;
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function listenHttp(server: http.Server): Promise<{ url: string; port: number }> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind HTTP test server"));
        return;
      }
      resolve({ url: `http://127.0.0.1:${addr.port}`, port: addr.port });
    });
  });
}

function closeHttp(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

// ── 1. OpenAI-Compatible SSE / JSON Server ──────────────────────────────────

export async function startOpenAISseServer(options?: {
  chunks?: string[];
  reasoningChunks?: string[];
  failWithStatus?: number;
}): Promise<HttpTestServer & { setFailWithStatus: (status: number | undefined) => void }> {
  const requests: RecordedHttpRequest[] = [];
  let failStatus = options?.failWithStatus;

  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    requests.push({ method: req.method ?? "GET", url: req.url ?? "/", headers: req.headers, body });

    if (failStatus) {
      res.writeHead(failStatus, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `Injected HTTP ${failStatus}` } }));
      return;
    }

    let parsed: { stream?: boolean; model?: string } = {};
    try {
      parsed = JSON.parse(body || "{}");
    } catch {
      /* ignore */
    }

    const deltas = options?.chunks ?? ["Hello ", "from ", "OpenAI!"];
    const reasonings = options?.reasoningChunks ?? [];

    if (parsed.stream) {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });

      for (const r of reasonings) {
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl_1",
            model: parsed.model ?? "gpt-4.1",
            choices: [{ index: 0, delta: { reasoning_content: r }, finish_reason: null }],
          })}\n\n`,
        );
      }

      for (const text of deltas) {
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl_1",
            model: parsed.model ?? "gpt-4.1",
            choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
          })}\n\n`,
        );
      }

      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl_1",
          model: parsed.model ?? "gpt-4.1",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 14, completion_tokens: 6, total_tokens: 20 },
        })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "chatcmpl_1",
        model: parsed.model ?? "gpt-4.1",
        choices: [{ index: 0, message: { role: "assistant", content: deltas.join("") }, finish_reason: "stop" }],
        usage: { prompt_tokens: 14, completion_tokens: 6, total_tokens: 20 },
      }),
    );
  });

  const { url, port } = await listenHttp(server);
  return {
    url,
    port,
    requests,
    setFailWithStatus: (s) => {
      failStatus = s;
    },
    close: () => closeHttp(server),
  };
}

// ── 2. Anthropic Messages SSE Server ────────────────────────────────────────

export async function startAnthropicSseServer(options?: {
  chunks?: string[];
  thinking?: string;
}): Promise<HttpTestServer> {
  const requests: RecordedHttpRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    requests.push({ method: req.method ?? "GET", url: req.url ?? "/", headers: req.headers, body });

    let parsed: { stream?: boolean; model?: string } = {};
    try {
      parsed = JSON.parse(body || "{}");
    } catch {
      /* ignore */
    }

    const deltas = options?.chunks ?? ["Anthropic ", "stream!"];

    if (parsed.stream) {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
      res.write(
        `event: message_start\ndata: ${JSON.stringify({
          type: "message_start",
          message: { id: "msg_1", model: parsed.model ?? "claude-sonnet-4-20250514", usage: { input_tokens: 18, output_tokens: 0 } },
        })}\n\n`,
      );
      if (options?.thinking) {
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: options.thinking },
          })}\n\n`,
        );
      }
      for (const text of deltas) {
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: 1,
            delta: { type: "text_delta", text },
          })}\n\n`,
        );
      }
      res.write(
        `event: message_delta\ndata: ${JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 9 },
        })}\n\n`,
      );
      res.write(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
      res.end();
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "msg_1",
        content: [{ type: "text", text: deltas.join("") }],
        usage: { input_tokens: 18, output_tokens: 9 },
      }),
    );
  });

  const { url, port } = await listenHttp(server);
  return { url, port, requests, close: () => closeHttp(server) };
}

// ── 3. Google Gemini SSE Server ─────────────────────────────────────────────

export async function startGeminiSseServer(options?: { chunks?: string[] }): Promise<HttpTestServer> {
  const requests: RecordedHttpRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    requests.push({ method: req.method ?? "GET", url: req.url ?? "/", headers: req.headers, body });

    const deltas = options?.chunks ?? ["Gemini ", "stream!"];
    const isSse = (req.url ?? "").includes("streamGenerateContent") || (req.url ?? "").includes("alt=sse");

    if (isSse) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      for (let i = 0; i < deltas.length; i += 1) {
        const isLast = i === deltas.length - 1;
        res.write(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: { role: "model", parts: [{ text: deltas[i] }] },
                ...(isLast ? { finishReason: "STOP" } : {}),
              },
            ],
            ...(isLast
              ? { usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 7, totalTokenCount: 18 } }
              : {}),
          })}\n\n`,
        );
      }
      res.end();
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        candidates: [{ content: { role: "model", parts: [{ text: deltas.join("") }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 7, totalTokenCount: 18 },
      }),
    );
  });

  const { url, port } = await listenHttp(server);
  return { url, port, requests, close: () => closeHttp(server) };
}

// ── 4. Ollama NDJSON Lifecycle & Chat Server ────────────────────────────────

export async function startOllamaServer(options?: {
  models?: string[];
  runningModels?: string[];
  chatChunks?: string[];
}): Promise<HttpTestServer & { getModels: () => string[] }> {
  const requests: RecordedHttpRequest[] = [];
  const models = new Set(options?.models ?? ["llama3.2:latest", "qwen2.5-coder:7b"]);
  const runningModels = new Set(options?.runningModels ?? ["llama3.2:latest"]);
  const chatChunks = options?.chatChunks ?? ["Ollama ", "local ", "reply"];

  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const reqUrl = (req.url ?? "/").replace(/\/+/g, "/");
    const method = req.method ?? "GET";
    requests.push({ method, url: reqUrl, headers: req.headers, body });

    if (method === "GET" && reqUrl === "/api/version") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ version: "0.6.2" }));
      return;
    }

    if (method === "GET" && reqUrl === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          models: [...models].map((name) => ({
            name,
            model: name,
            modified_at: "2026-12-01T00:00:00Z",
            size: 2_000_000_000,
            digest: `sha256:${name.replace(/[^a-z0-9]/gi, "")}`,
          })),
        }),
      );
      return;
    }

    if (method === "GET" && reqUrl === "/api/ps") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          models: [...runningModels].map((name) => ({
            name,
            model: name,
            size: 2_000_000_000,
            size_vram: 2_000_000_000,
            expires_at: "2026-12-31T00:00:00Z",
          })),
        }),
      );
      return;
    }

    if (method === "POST" && reqUrl === "/api/pull") {
      const parsed = JSON.parse(body || "{}") as { name?: string; model?: string };
      const targetModel = parsed.model ?? parsed.name ?? "llama3.2:latest";
      models.add(targetModel);
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.write(`${JSON.stringify({ status: "pulling manifest" })}\n`);
      res.write(`${JSON.stringify({ status: "downloading", completed: 512, total: 1024 })}\n`);
      res.write(`${JSON.stringify({ status: "success" })}\n`);
      res.end();
      return;
    }

    if (method === "DELETE" && reqUrl === "/api/delete") {
      const parsed = JSON.parse(body || "{}") as { name?: string; model?: string };
      const targetModel = parsed.model ?? parsed.name ?? "";
      if (!models.has(targetModel)) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: `model '${targetModel}' not found` }));
        return;
      }
      models.delete(targetModel);
      runningModels.delete(targetModel);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "deleted" }));
      return;
    }

    if (method === "POST" && reqUrl === "/api/chat") {
      const parsed = JSON.parse(body || "{}") as { model?: string; stream?: boolean };
      const modelName = parsed.model ?? "llama3.2:latest";
      if (parsed.stream === false) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            model: modelName,
            message: { role: "assistant", content: chatChunks.join("") },
            done: true,
            prompt_eval_count: 10,
            eval_count: 5,
          }),
        );
        return;
      }

      res.writeHead(200, { "content-type": "application/x-ndjson" });
      for (const chunk of chatChunks) {
        res.write(
          `${JSON.stringify({
            model: modelName,
            message: { role: "assistant", content: chunk },
            done: false,
          })}\n`,
        );
      }
      res.write(
        `${JSON.stringify({
          model: modelName,
          message: { role: "assistant", content: "" },
          done: true,
          prompt_eval_count: 10,
          eval_count: 5,
        })}\n`,
      );
      res.end();
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  const { url, port } = await listenHttp(server);
  return {
    url,
    port,
    requests,
    getModels: () => [...models],
    close: () => closeHttp(server),
  };
}

// ── 5. MCP SSE & Streamable HTTP Servers ────────────────────────────────────

function buildMcpJsonRpcResult(method: string, params: Record<string, unknown> | undefined) {
  if (method === "initialize") {
    return {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {}, resources: {}, prompts: {} },
      serverInfo: { name: "thryvexa-http-mcp-fixture", version: "1.0.0" },
    };
  }
  if (method === "tools/list") {
    return {
      tools: [
        {
          name: "ping_remote",
          description: "Remote fixture ping tool",
          inputSchema: {
            type: "object",
            properties: { label: { type: "string" } },
            required: ["label"],
          },
        },
        {
          name: "mutate_remote",
          description: "Mutating remote fixture tool",
          inputSchema: {
            type: "object",
            properties: { item: { type: "string" } },
            required: ["item"],
          },
        },
      ],
    };
  }
  if (method === "tools/call") {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ ok: true, tool: params?.name, arguments: params?.arguments ?? {} }),
        },
      ],
    };
  }
  if (method === "resources/list") {
    return {
      resources: [
        { uri: "http-fixture://doc/1", name: "Doc 1", mimeType: "text/plain" },
      ],
    };
  }
  if (method === "resources/read") {
    return {
      contents: [
        { uri: String(params?.uri ?? "http-fixture://doc/1"), mimeType: "text/plain", text: "HTTP MCP Resource Body" },
      ],
    };
  }
  if (method === "prompts/list") {
    return {
      prompts: [
        { name: "summarize_doc", description: "Summarize document", arguments: [{ name: "title", required: true }] },
      ],
    };
  }
  if (method === "prompts/get") {
    const args = (params?.arguments ?? {}) as Record<string, unknown>;
    return {
      description: "Summarize prompt",
      messages: [
        { role: "user", content: { type: "text", text: `Summarize ${String(args.title ?? "doc")}` } },
      ],
    };
  }
  return null;
}

export async function startMcpSseServer(): Promise<HttpTestServer> {
  const requests: RecordedHttpRequest[] = [];
  const sessions = new Map<string, http.ServerResponse>();
  let sessionSeq = 0;

  const server = http.createServer(async (req, res) => {
    const reqUrl = req.url ?? "/";
    const method = req.method ?? "GET";

    if (method === "GET" && reqUrl.startsWith("/sse")) {
      const sessionId = `sse_session_${++sessionSeq}`;
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      sessions.set(sessionId, res);
      req.on("close", () => {
        if (sessions.get(sessionId) === res) {
          sessions.delete(sessionId);
        }
      });
      res.write(`event: endpoint\ndata: /messages?sessionId=${sessionId}\n\n`);
      return;
    }

    const body = await readBody(req);
    requests.push({ method, url: reqUrl, headers: req.headers, body });

    if (method === "POST" && reqUrl.startsWith("/messages")) {
      const parsedUrl = new URL(reqUrl, "http://127.0.0.1");
      const sessionId = parsedUrl.searchParams.get("sessionId") ?? "sse_session_1";
      const sseRes = sessions.get(sessionId);
      const rpc = JSON.parse(body || "{}") as {
        id?: string | number;
        method?: string;
        params?: Record<string, unknown>;
      };

      res.writeHead(202, { "content-type": "application/json" });
      res.end(JSON.stringify({ accepted: true }));

      if (sseRes && rpc.id !== undefined && rpc.method) {
        const result = buildMcpJsonRpcResult(rpc.method, rpc.params);
        const payload = result
          ? { jsonrpc: "2.0", id: rpc.id, result }
          : { jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: `Unknown method ${rpc.method}` } };
        sseRes.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
      }
      return;
    }

    res.writeHead(404).end();
  });

  const { url, port } = await listenHttp(server);
  return {
    url,
    port,
    requests,
    close: async () => {
      for (const s of sessions.values()) {
        s.end();
      }
      sessions.clear();
      await closeHttp(server);
    },
  };
}

export async function startMcpStreamableHttpServer(options?: {
  sseResponseMode?: boolean;
}): Promise<HttpTestServer> {
  const requests: RecordedHttpRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const reqUrl = (req.url ?? "/").replace(/\/+/g, "/");
    const method = req.method ?? "GET";
    requests.push({ method, url: reqUrl, headers: req.headers, body });

    if (method !== "POST") {
      res.writeHead(405).end();
      return;
    }

    const rpc = JSON.parse(body || "{}") as {
      id?: string | number;
      method?: string;
      params?: Record<string, unknown>;
    };

    const sessionHeader = "mcp-session-42";
    if (rpc.id === undefined || rpc.method === "notifications/initialized") {
      res.writeHead(202, { "mcp-session-id": sessionHeader }).end();
      return;
    }

    const result = rpc.method ? buildMcpJsonRpcResult(rpc.method, rpc.params) : null;
    const payload = result
      ? { jsonrpc: "2.0", id: rpc.id, result }
      : { jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: `Unknown method ${String(rpc.method)}` } };

    if (options?.sseResponseMode) {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "mcp-session-id": sessionHeader,
      });
      res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
      res.end();
      return;
    }

    res.writeHead(200, {
      "content-type": "application/json",
      "mcp-session-id": sessionHeader,
    });
    res.end(JSON.stringify(payload));
  });

  const { url, port } = await listenHttp(server);
  return { url, port, requests, close: () => closeHttp(server) };
}

// ── 6. Plugin Protocol Mock Servers (WhatsApp, SMTP, IMAP, Slack, GitHub, Webhook) ──

export function signWhatsAppPayload(rawBody: string, appSecret: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex")}`;
}

export async function startWhatsAppMockServer(): Promise<HttpTestServer> {
  const requests: RecordedHttpRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const reqUrl = (req.url ?? "/").replace(/\/+/g, "/");
    const method = req.method ?? "GET";
    requests.push({ method, url: reqUrl, headers: req.headers, body });

    if (method === "POST" && reqUrl.includes("/messages")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.mock_1" }] }));
      return;
    }

    if (method === "GET" && reqUrl.includes("/message_templates")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: [{ id: "tpl_1", name: "hello_world", status: "APPROVED", language: "en_US" }],
        }),
      );
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Unknown WhatsApp endpoint" } }));
  });

  const { url, port } = await listenHttp(server);
  return { url, port, requests, close: () => closeHttp(server) };
}

export interface CapturedSmtpMessage {
  mailFrom: string;
  rcptTo: string[];
  data: string;
}

export async function startSmtpTestServer(): Promise<{
  host: string;
  port: number;
  messages: CapturedSmtpMessage[];
  close: () => Promise<void>;
}> {
  const messages: CapturedSmtpMessage[] = [];

  const server = net.createServer((socket) => {
    let buffer = "";
    let inData = false;
    let dataBuffer = "";
    let currentMailFrom = "";
    let currentRcptTo: string[] = [];

    socket.write("220 localhost ESMTP ThryvexaTest\r\n");

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");

      while (true) {
        if (inData) {
          const endIdx = buffer.indexOf("\r\n.\r\n");
          if (endIdx === -1) {
            // Check if message starts immediately with .\r\n
            if (buffer === ".\r\n" || buffer.startsWith(".\r\n")) {
              const cut = buffer.startsWith(".\r\n") ? 3 : 0;
              messages.push({ mailFrom: currentMailFrom, rcptTo: [...currentRcptTo], data: dataBuffer });
              dataBuffer = "";
              inData = false;
              buffer = buffer.slice(cut);
              socket.write("250 2.0.0 Ok: queued as smtp_msg_1\r\n");
              continue;
            }
            break;
          }
          dataBuffer += buffer.slice(0, endIdx);
          buffer = buffer.slice(endIdx + 5);
          messages.push({ mailFrom: currentMailFrom, rcptTo: [...currentRcptTo], data: dataBuffer });
          dataBuffer = "";
          inData = false;
          socket.write("250 2.0.0 Ok: queued as smtp_msg_1\r\n");
          continue;
        }

        const lineEnd = buffer.indexOf("\r\n");
        if (lineEnd === -1) break;
        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 2);
        const upper = line.toUpperCase();

        if (upper.startsWith("EHLO")) {
          socket.write("250-localhost\r\n250 AUTH PLAIN LOGIN\r\n");
        } else if (upper.startsWith("HELO")) {
          socket.write("250 localhost\r\n");
        } else if (upper.startsWith("AUTH PLAIN")) {
          socket.write("235 2.7.0 Authentication successful\r\n");
        } else if (upper.startsWith("AUTH LOGIN")) {
          socket.write("334 VXNlcm5hbWU6\r\n");
        } else if (upper.startsWith("MAIL FROM:")) {
          currentMailFrom = line.slice(10).trim();
          currentRcptTo = [];
          socket.write("250 2.1.0 Ok\r\n");
        } else if (upper.startsWith("RCPT TO:")) {
          currentRcptTo.push(line.slice(8).trim());
          socket.write("250 2.1.5 Ok\r\n");
        } else if (upper === "DATA") {
          inData = true;
          dataBuffer = "";
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (upper === "NOOP") {
          socket.write("250 Ok\r\n");
        } else if (upper === "QUIT") {
          socket.write("221 2.0.0 Bye\r\n");
          socket.end();
        } else {
          // Handle AUTH LOGIN base64 username/password continuation or generic OK
          socket.write("235 2.7.0 Ok\r\n");
        }
      }
    });
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind SMTP test server"));
        return;
      }
      resolve(addr.port);
    });
  });

  return {
    host: "127.0.0.1",
    port,
    messages,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export interface ImapFixtureMessage {
  uid: number;
  subject: string;
  from: string;
  to: string;
  body: string;
}

export async function startImapTestServer(options?: {
  messages?: ImapFixtureMessage[];
}): Promise<{
  host: string;
  port: number;
  close: () => Promise<void>;
}> {
  const fixtureMessages: ImapFixtureMessage[] = options?.messages ?? [
    {
      uid: 1,
      subject: "Build Alert: All Checks Green",
      from: "ci@thryvexa.test",
      to: "dev@thryvexa.test",
      body: "Verification pipeline completed cleanly.",
    },
  ];

  const server = net.createServer((socket) => {
    let buffer = "";
    socket.write("* OK IMAP4rev1 ThryvexaTest Service Ready\r\n");

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      while (true) {
        const lineEnd = buffer.indexOf("\r\n");
        if (lineEnd === -1) break;
        const line = buffer.slice(0, lineEnd).trim();
        buffer = buffer.slice(lineEnd + 2);
        if (!line) continue;

        const spaceIdx = line.indexOf(" ");
        if (spaceIdx === -1) continue;
        const tag = line.slice(0, spaceIdx);
        const rest = line.slice(spaceIdx + 1).trim();
        const upper = rest.toUpperCase();

        if (upper.startsWith("CAPABILITY")) {
          socket.write("* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n");
          socket.write(`${tag} OK CAPABILITY completed\r\n`);
        } else if (upper.startsWith("LOGIN")) {
          socket.write(`${tag} OK LOGIN completed\r\n`);
        } else if (upper.startsWith("LIST")) {
          socket.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
          socket.write('* LIST (\\HasNoChildren) "/" "Sent"\r\n');
          socket.write(`${tag} OK LIST completed\r\n`);
        } else if (upper.startsWith("SELECT") || upper.startsWith("EXAMINE")) {
          socket.write(`* ${fixtureMessages.length} EXISTS\r\n`);
          socket.write("* 0 RECENT\r\n");
          socket.write("* FLAGS (\\Seen \\Answered \\Flagged)\r\n");
          socket.write(`${tag} OK [READ-WRITE] SELECT completed\r\n`);
        } else if (upper.startsWith("SEARCH") || upper.startsWith("UID SEARCH")) {
          const ids = fixtureMessages.map((m) => m.uid).join(" ");
          socket.write(`* SEARCH ${ids}\r\n`);
          socket.write(`${tag} OK SEARCH completed\r\n`);
        } else if (upper.startsWith("FETCH") || upper.startsWith("UID FETCH")) {
          for (let i = 0; i < fixtureMessages.length; i += 1) {
            const msg = fixtureMessages[i];
            const rawRfc822 = [
              `From: ${msg.from}`,
              `To: ${msg.to}`,
              `Subject: ${msg.subject}`,
              "Date: Mon, 14 Dec 2026 12:00:00 +0000",
              "",
              msg.body,
            ].join("\r\n");
            socket.write(
              `* ${i + 1} FETCH (FLAGS (\\Seen) UID ${msg.uid} BODY[] {${Buffer.byteLength(rawRfc822)}}\r\n${rawRfc822})\r\n`,
            );
          }
          socket.write(`${tag} OK FETCH completed\r\n`);
        } else if (upper.startsWith("LOGOUT")) {
          socket.write("* BYE IMAP4rev1 Server logging out\r\n");
          socket.write(`${tag} OK LOGOUT completed\r\n`);
          socket.end();
        } else {
          socket.write(`${tag} OK completed\r\n`);
        }
      }
    });
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind IMAP test server"));
        return;
      }
      resolve(addr.port);
    });
  });

  return {
    host: "127.0.0.1",
    port,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export async function startSlackMockServer(): Promise<HttpTestServer> {
  const requests: RecordedHttpRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const reqUrl = (req.url ?? "/").replace(/\/+/g, "/");
    const method = req.method ?? "GET";
    requests.push({ method, url: reqUrl, headers: req.headers, body });

    if (reqUrl.includes("conversations.list")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          channels: [{ id: "C12345", name: "engineering", is_private: false }],
        }),
      );
      return;
    }

    if (reqUrl.includes("conversations.history")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          messages: [{ ts: "1700000000.000100", user: "U1", text: "Deploy ready" }],
        }),
      );
      return;
    }

    if (reqUrl.includes("chat.postMessage")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, channel: "C12345", ts: "1700000001.000200" }));
      return;
    }

    if (reqUrl.includes("/webhook")) {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "unknown_method" }));
  });

  const { url, port } = await listenHttp(server);
  return { url, port, requests, close: () => closeHttp(server) };
}

export async function startGitHubMockServer(): Promise<HttpTestServer> {
  const requests: RecordedHttpRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const reqUrl = (req.url ?? "/").replace(/\/+/g, "/");
    const method = req.method ?? "GET";
    requests.push({ method, url: reqUrl, headers: req.headers, body });

    if (method === "GET" && reqUrl.startsWith("/user/repos")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ id: 1, full_name: "acme/thryvexa-app", private: false, default_branch: "main" }]));
      return;
    }

    if (method === "GET" && reqUrl.includes("/contents/")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          name: "README.md",
          path: "README.md",
          encoding: "base64",
          content: Buffer.from("# Test Repo\n", "utf8").toString("base64"),
        }),
      );
      return;
    }

    if (method === "GET" && reqUrl.includes("/issues")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ number: 7, title: "Existing Issue", state: "open" }]));
      return;
    }

    if (method === "POST" && reqUrl.includes("/issues")) {
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ number: 8, title: "Created Issue", html_url: "https://github.com/acme/app/issues/8" }));
      return;
    }

    if (method === "POST" && reqUrl.includes("/pulls")) {
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ number: 9, title: "Created PR", html_url: "https://github.com/acme/app/pull/9" }));
      return;
    }

    if (method === "POST" && reqUrl.includes("/dispatches")) {
      res.writeHead(204).end();
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: "Not Found" }));
  });

  const { url, port } = await listenHttp(server);
  return { url, port, requests, close: () => closeHttp(server) };
}

export async function startWebhookMockServer(): Promise<HttpTestServer> {
  const requests: RecordedHttpRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    requests.push({ method: req.method ?? "POST", url: req.url ?? "/", headers: req.headers, body });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ received: true, bytes: Buffer.byteLength(body) }));
  });

  const { url, port } = await listenHttp(server);
  return { url, port, requests, close: () => closeHttp(server) };
}

// ── 7. Programmable LLM Sequence Server (for M5 Planner Repair Tests) ─────────

export async function startProgrammableOpenAIServer(
  responses: Array<{ content: string; status?: number }>,
): Promise<HttpTestServer> {
  const requests: RecordedHttpRequest[] = [];
  let idx = 0;

  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    requests.push({ method: req.method ?? "POST", url: req.url ?? "/", headers: req.headers, body });

    const entry = responses[Math.min(idx, Math.max(0, responses.length - 1))] ?? {
      content: "invalid",
      status: 200,
    };
    idx += 1;

    if (entry.status && entry.status >= 400) {
      res.writeHead(entry.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: entry.content } }));
      return;
    }

    let parsed: { stream?: boolean; model?: string } = {};
    try {
      parsed = JSON.parse(body || "{}");
    } catch {
      /* ignore */
    }

    if (parsed.stream) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(
        `data: ${JSON.stringify({
          id: `chatcmpl_${idx}`,
          model: parsed.model ?? "gpt-4.1",
          choices: [{ index: 0, delta: { content: entry.content }, finish_reason: null }],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          id: `chatcmpl_${idx}`,
          model: parsed.model ?? "gpt-4.1",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 },
        })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: `chatcmpl_${idx}`,
        model: parsed.model ?? "gpt-4.1",
        choices: [{ index: 0, message: { role: "assistant", content: entry.content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 },
      }),
    );
  });

  const { url, port } = await listenHttp(server);
  return { url, port, requests, close: () => closeHttp(server) };
}

// ── 8. Deployment Provider Mock HTTP Server (Vercel/Netlify/Cloudflare/GitHub) ──

export async function startDeployMockServer(): Promise<HttpTestServer> {
  const requests: RecordedHttpRequest[] = [];
  let seq = 0;

  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const reqUrl = (req.url ?? "/").replace(/\/+/g, "/");
    const method = req.method ?? "POST";
    requests.push({ method, url: reqUrl, headers: req.headers, body });
    seq += 1;

    if (method === "GET" && reqUrl.includes("/deployments/")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: `dpl_mock_${seq}`,
          readyState: "READY",
          state: "ready",
          url: `preview-${seq}.thryvexa.test`,
          ssl_url: `https://preview-${seq}.thryvexa.test`,
          success: true,
        }),
      );
      return;
    }

    if (reqUrl.includes("/dispatches")) {
      res.writeHead(204).end();
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: `dpl_mock_${seq}`,
        uid: `dpl_mock_${seq}`,
        readyState: "READY",
        state: "ready",
        url: `https://deploy-${seq}.thryvexa.test`,
        deploy_url: `https://deploy-${seq}.thryvexa.test`,
        ssl_url: `https://deploy-${seq}.thryvexa.test`,
        html_url: `https://github.com/acme/app/deployments/${seq}`,
        success: true,
        result: {
          id: `cf_dpl_${seq}`,
          url: `https://deploy-${seq}.pages.dev`,
          latest_deployment: { url: `https://deploy-${seq}.pages.dev` },
        },
      }),
    );
  });

  const { url, port } = await listenHttp(server);
  return { url, port, requests, close: () => closeHttp(server) };
}


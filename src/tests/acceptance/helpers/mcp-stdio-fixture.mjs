#!/usr/bin/env node
import { createInterface } from "node:readline";

process.stderr.write("[mcp-stdio-fixture] ready\n");

const rl = createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

/** @param {unknown} msg */
function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  const { id, method, params } = req;

  if (method === "notifications/initialized" || id === undefined) {
    return;
  }

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: {
          tools: {},
          resources: {},
          prompts: {},
        },
        serverInfo: {
          name: "thryvexa-stdio-fixture",
          version: "1.0.0",
        },
      },
    });
    return;
  }

  if (method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        tools: [
          {
            name: "echo_env",
            description: "Echoes input message and safe env inspection",
            inputSchema: {
              type: "object",
              properties: {
                message: { type: "string" },
              },
              required: ["message"],
            },
          },
          {
            name: "write_item",
            description: "Mutating fixture tool for HITL testing",
            inputSchema: {
              type: "object",
              properties: {
                key: { type: "string" },
                value: { type: "string" },
              },
              required: ["key", "value"],
            },
          },
        ],
      },
    });
    return;
  }

  if (method === "tools/call") {
    const toolName = params?.name ?? "";
    const args = params?.arguments ?? {};
    process.stderr.write(`[mcp-stdio-fixture] tools/call ${toolName}\n`);
    send({
      jsonrpc: "2.0",
      id,
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              tool: toolName,
              args,
              hasLdPreload: Boolean(process.env.LD_PRELOAD),
              hasDyldInsert: Boolean(process.env.DYLD_INSERT_LIBRARIES),
              hasNodeOptions: Boolean(process.env.NODE_OPTIONS),
              injectedEnv: process.env.TEST_MCP_SECRET ?? null,
            }),
          },
        ],
      },
    });
    return;
  }

  if (method === "resources/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        resources: [
          {
            uri: "mem://fixture/readme",
            name: "Fixture Readme",
            description: "Local fixture resource",
            mimeType: "text/plain",
          },
        ],
      },
    });
    return;
  }

  if (method === "resources/read") {
    const uri = params?.uri ?? "";
    send({
      jsonrpc: "2.0",
      id,
      result: {
        contents: [
          {
            uri,
            mimeType: "text/plain",
            text: "Hello from stdio MCP resource",
          },
        ],
      },
    });
    return;
  }

  if (method === "prompts/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        prompts: [
          {
            name: "review_topic",
            description: "Generate a review prompt",
            arguments: [{ name: "topic", description: "Topic to review", required: true }],
          },
        ],
      },
    });
    return;
  }

  if (method === "prompts/get") {
    const topic = params?.arguments?.topic ?? "general";
    send({
      jsonrpc: "2.0",
      id,
      result: {
        description: "Generated review prompt",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Review topic: ${topic}`,
            },
          },
        ],
      },
    });
    return;
  }

  send({
    jsonrpc: "2.0",
    id,
    error: {
      code: -32601,
      message: `Method not found: ${String(method)}`,
    },
  });
});

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { decideApprovalRequest } from "../../modules/security/approvals.server.ts";
import { encryptSecret } from "../../modules/security/vault.server.ts";
import { createAcceptancePglite, loadSrcModule, withEnv } from "./helpers/pglite-harness.ts";
import {
  signWhatsAppPayload,
  startGitHubMockServer,
  startImapTestServer,
  startMcpSseServer,
  startMcpStreamableHttpServer,
  startSlackMockServer,
  startSmtpTestServer,
  startWebhookMockServer,
  startWhatsAppMockServer,
} from "./helpers/protocol-servers.ts";

const STDIO_FIXTURE_PATH = join(
  process.cwd(),
  "src",
  "tests",
  "acceptance",
  "helpers",
  "mcp-stdio-fixture.mjs",
);

test("M4-01: MCP stdio transport executes initialize, tools, resources, prompts, stderr capture, env scrubbing, and Vercel fast-fail", async (t) => {
  const mcpMod = await loadSrcModule<Record<string, any>>(
    "modules/integrations/mcp-client.server.ts",
  );

  t.after(async () => {
    if (typeof mcpMod.shutdownAllMcpProcesses === "function") {
      await mcpMod.shutdownAllMcpProcesses();
    }
  });

  const serverConfig = {
    id: "mcp_stdio_fixture",
    userId: "user_mcp_1",
    name: "Stdio Fixture",
    transport: "stdio" as const,
    command: process.execPath,
    args: [STDIO_FIXTURE_PATH],
    url: null,
    allowLocalhost: false,
    enabled: true,
    allowedTools: ["*"],
    approvalPolicy: "never" as const,
    env: { TEST_MCP_SECRET: "vault_injected_secret_42" },
  };

  await withEnv(
    {
      LD_PRELOAD: "/tmp/evil.so",
      DYLD_INSERT_LIBRARIES: "/tmp/evil.dylib",
      NODE_OPTIONS: "--require /tmp/evil.js",
    },
    async () => {
      const inspectFn =
        mcpMod.inspectMcpServer ?? mcpMod.connectAndInspectMcpServer ?? mcpMod.probeMcpServer;
      const executeToolFn = mcpMod.executeMcpTargetTool;
      const callToolFn = mcpMod.callMcpTool;
      const readResourceFn = mcpMod.readMcpResource;
      const getPromptFn = mcpMod.getMcpPrompt;
      const getLogsFn = mcpMod.getMcpServerLogs ?? mcpMod.getMcpStderrLogs;

      assert.equal(typeof inspectFn, "function", "Expected inspectMcpServer export");
      assert.equal(typeof callToolFn, "function", "Expected callMcpTool export");

      const inspection = await inspectFn(serverConfig);
      assert.ok(
        Array.isArray(inspection.tools) && inspection.tools.some((tool: any) => tool.name === "echo_env"),
        "Expected tools/list to return echo_env",
      );
      assert.ok(
        Array.isArray(inspection.resources) &&
          inspection.resources.some((res: any) => res.uri === "mem://fixture/readme"),
        "Expected resources/list to return mem://fixture/readme",
      );
      assert.ok(
        Array.isArray(inspection.prompts) &&
          inspection.prompts.some((pr: any) => pr.name === "review_topic"),
        "Expected prompts/list to return review_topic",
      );

      const toolResult =
        typeof executeToolFn === "function"
          ? await executeToolFn({
              target: serverConfig,
              toolName: "echo_env",
              args: { message: "hello-stdio" },
              approved: true,
            })
          : await callToolFn({
              transport: "stdio",
              command: serverConfig.command,
              argsList: serverConfig.args,
              env: serverConfig.env,
              toolName: "echo_env",
              args: { message: "hello-stdio" },
              approvalPolicy: "never",
              approved: true,
            });
      const rawOutText =
        typeof toolResult?.output?.content?.[0]?.text === "string"
          ? toolResult.output.content[0].text
          : JSON.stringify(toolResult);
      assert.ok(rawOutText.includes("hello-stdio"));
      assert.ok(rawOutText.includes("vault_injected_secret_42"));
      assert.ok(rawOutText.includes('"hasLdPreload":false'));
      assert.ok(rawOutText.includes('"hasDyldInsert":false'));
      assert.ok(rawOutText.includes('"hasNodeOptions":false'));

      if (typeof readResourceFn === "function") {
        const resContent = await readResourceFn(serverConfig, "mem://fixture/readme");
        assert.ok(JSON.stringify(resContent).includes("Hello from stdio MCP resource"));
      }
      if (typeof getPromptFn === "function") {
        const promptContent = await getPromptFn(serverConfig, "review_topic", { topic: "auth" });
        assert.ok(JSON.stringify(promptContent).includes("Review topic: auth"));
      }
      if (typeof getLogsFn === "function") {
        const logs = await getLogsFn(serverConfig.userId, serverConfig.id);
        assert.ok(JSON.stringify(logs).includes("mcp-stdio-fixture"));
      }

      // Serverless Vercel fast-fail for stdio
      await withEnv({ VERCEL: "1" }, async () => {
        let result: any = null;
        let thrown: unknown = null;
        try {
          result = await inspectFn({ ...serverConfig, id: "mcp_stdio_vercel_test" });
        } catch (err) {
          thrown = err;
        }
        if (thrown) {
          assert.match(
            thrown instanceof Error ? thrown.message : String(thrown),
            /serverless|Desktop|SSE|Streamable HTTP/i,
          );
        } else {
          assert.equal(result?.ok, false);
          assert.match(String(result?.error ?? ""), /serverless|Desktop|SSE|Streamable HTTP/i);
        }
      });
    },
  );
});

test("M4-02: MCP SSE and Streamable HTTP transports, SSRF guard (169.254.169.254 + allow_localhost), and encrypted store", async (t) => {
  const { pg, sql } = await createAcceptancePglite();
  const sseServer = await startMcpSseServer();
  const streamableJsonServer = await startMcpStreamableHttpServer({ sseResponseMode: false });
  const streamableSseServer = await startMcpStreamableHttpServer({ sseResponseMode: true });

  t.after(async () => {
    await sseServer.close();
    await streamableJsonServer.close();
    await streamableSseServer.close();
    await pg.close();
  });

  const mcpMod = await loadSrcModule<Record<string, any>>(
    "modules/integrations/mcp-client.server.ts",
  );
  const storeMod = await loadSrcModule<Record<string, any>>(
    "modules/integrations/mcp-store.server.ts",
  );

  const inspectFn = mcpMod.inspectMcpServer ?? mcpMod.connectAndInspectMcpServer ?? mcpMod.probeMcpServer;
  const executeToolFn = mcpMod.executeMcpTargetTool;
  const callToolFn = mcpMod.callMcpTool;
  const readResourceFn = mcpMod.readMcpResource;
  const getPromptFn = mcpMod.getMcpPrompt;

  // SSRF 1: localhost blocked when allowLocalhost=false
  await assert.rejects(
    () =>
      inspectFn({
        id: "mcp_ssrf_local",
        userId: "u1",
        name: "Blocked Local",
        transport: "streamable_http",
        url: `${streamableJsonServer.url}/mcp`,
        allowLocalhost: false,
        enabled: true,
        allowedTools: ["*"],
        approvalPolicy: "never",
      }),
    /localhost|loopback|allow_localhost|SSRF|blocked/i,
  );

  // SSRF 2: cloud metadata IP 169.254.169.254 ALWAYS blocked even when allowLocalhost=true
  await assert.rejects(
    () =>
      inspectFn({
        id: "mcp_ssrf_metadata",
        userId: "u1",
        name: "Blocked Metadata",
        transport: "streamable_http",
        url: "http://169.254.169.254/latest/meta-data/",
        allowLocalhost: true,
        enabled: true,
        allowedTools: ["*"],
        approvalPolicy: "never",
      }),
    /169\.254|link-local|metadata|SSRF|blocked/i,
  );

  // SSE transport with allowLocalhost=true
  const sseConfig = {
    id: "mcp_sse_fixture",
    userId: "u1",
    name: "SSE Fixture",
    transport: "sse" as const,
    url: `${sseServer.url}/sse`,
    allowLocalhost: true,
    enabled: true,
    allowedTools: ["*"],
    approvalPolicy: "never" as const,
  };
  const sseInspection = await inspectFn(sseConfig);
  assert.ok(sseInspection.tools.some((tool: any) => tool.name === "ping_remote"));
  assert.ok(sseInspection.resources.some((r: any) => r.uri === "http-fixture://doc/1"));
  assert.ok(sseInspection.prompts.some((p: any) => p.name === "summarize_doc"));

  const sseCall =
    typeof executeToolFn === "function"
      ? await executeToolFn({
          target: sseConfig,
          toolName: "ping_remote",
          args: { label: "sse-ok" },
          approved: true,
        })
      : await callToolFn({
          transport: "sse",
          url: sseConfig.url,
          allowLocalhost: true,
          toolName: "ping_remote",
          args: { label: "sse-ok" },
          approvalPolicy: "never",
          approved: true,
        });
  assert.ok(JSON.stringify(sseCall).includes("sse-ok"));

  // Streamable HTTP (JSON and SSE response modes)
  for (const [idx, srv] of [streamableJsonServer, streamableSseServer].entries()) {
    const httpConfig = {
      id: `mcp_http_${idx}`,
      userId: "u1",
      name: `Streamable ${idx}`,
      transport: "streamable_http" as const,
      url: `${srv.url}/mcp`,
      allowLocalhost: true,
      enabled: true,
      allowedTools: ["*"],
      approvalPolicy: "never" as const,
    };
    const httpInspection = await inspectFn(httpConfig);
    assert.ok(httpInspection.tools.some((tool: any) => tool.name === "ping_remote"));
    const callRes =
      typeof executeToolFn === "function"
        ? await executeToolFn({
            target: httpConfig,
            toolName: "ping_remote",
            args: { label: `streamable-${idx}` },
            approved: true,
          })
        : await callToolFn({
            transport: "streamable_http",
            url: httpConfig.url,
            allowLocalhost: true,
            toolName: "ping_remote",
            args: { label: `streamable-${idx}` },
            approvalPolicy: "never",
            approved: true,
          });
    assert.ok(JSON.stringify(callRes).includes(`streamable-${idx}`));

    if (typeof readResourceFn === "function") {
      const res = await readResourceFn(httpConfig, "http-fixture://doc/1");
      assert.ok(JSON.stringify(res).includes("HTTP MCP Resource Body"));
    }
    if (typeof getPromptFn === "function") {
      const pr = await getPromptFn(httpConfig, "summarize_doc", { title: "Spec" });
      assert.ok(JSON.stringify(pr).includes("Summarize Spec"));
    }

    assert.ok(
      srv.requests.some((r) => Boolean(r.headers["mcp-session-id"])),
      "Expected subsequent Streamable HTTP calls to forward Mcp-Session-Id",
    );
  }

  // DB Store encrypts headers and env at rest
  if (typeof storeMod.createMcpServer === "function") {
    await withEnv({ THRYVEXA_VAULT_SECRET: "mcp-store-test-secret-0123456789" }, async () => {
      const saved = await storeMod.createMcpServer(
        "u_mcp_store",
        {
          name: "Vaulted MCP",
          transport: "streamable_http",
          url: `${streamableJsonServer.url}/mcp`,
          allowLocalhost: true,
          headers: { Authorization: "Bearer super_secret_mcp_hdr_token" },
          env: { API_TOKEN: "super_secret_mcp_env_token" },
        },
        sql,
      );
      assert.ok(saved.id);
      assert.equal(saved.hasHeaders, true);
      assert.equal(saved.hasEnv, true);

      const rawRows = await sql.query<{ encrypted_headers: string | null; encrypted_env: string | null }>(
        `select encrypted_headers, encrypted_env from ide_mcp_servers where id = $1`,
        [saved.id],
      );
      assert.ok(rawRows[0]?.encrypted_headers && !rawRows[0].encrypted_headers.includes("super_secret_mcp_hdr_token"));
      assert.ok(rawRows[0]?.encrypted_env && !rawRows[0].encrypted_env.includes("super_secret_mcp_env_token"));
    });
  }
});

test("M4-03: Sandboxed Plugin SDK enforces HITL approval gates and verifies WhatsApp, SMTP/IMAP Email, Slack, GitHub, and HMAC Webhooks", async (t) => {
  const { pg, sql } = await createAcceptancePglite();
  const whatsappMock = await startWhatsAppMockServer();
  const smtpServer = await startSmtpTestServer();
  const imapServer = await startImapTestServer();
  const slackMock = await startSlackMockServer();
  const githubMock = await startGitHubMockServer();
  const webhookMock = await startWebhookMockServer();

  t.after(async () => {
    await whatsappMock.close();
    await smtpServer.close();
    await imapServer.close();
    await slackMock.close();
    await githubMock.close();
    await webhookMock.close();
    await pg.close();
  });

  const sandboxMod = await loadSrcModule<Record<string, any>>("modules/plugins/sandbox.server.ts");
  const registryMod = await loadSrcModule<Record<string, any>>("modules/plugins/registry.server.ts");

  const executePluginFn =
    sandboxMod.executePluginTool ?? sandboxMod.runPluginTool ?? registryMod.executePluginTool;
  assert.equal(typeof executePluginFn, "function", "Expected executePluginTool export");

  const userId = "user_plugin_1";
  await withEnv({ THRYVEXA_VAULT_SECRET: "plugin-vault-test-key-0123456789" }, async () => {
    // Helper to verify HITL blocking then approved execution
    async function runWithHitlGate(params: {
      pluginId: string;
      toolName: string;
      args: Record<string, unknown>;
      credentials: Record<string, unknown>;
      config?: Record<string, unknown>;
    }) {
      // 1. Unapproved invocation MUST fail closed (never dispatch outbound network/SMTP)
      const blocked = await executePluginFn({
        userId,
        pluginId: params.pluginId,
        toolName: params.toolName,
        args: params.args,
        credentialsOverride: params.credentials,
        configOverride: params.config,
        sql,
      });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.requiresApproval, true);
      assert.ok(blocked.approvalId);

      // 2. Approve HITL artifact (or use returned approvalId)
      const approvalId = String(blocked.approvalId);
      await decideApprovalRequest({ id: approvalId, userId, decision: "approved" }, sql);

      // 3. Approved invocation succeeds
      const res = await executePluginFn({
        userId,
        pluginId: params.pluginId,
        toolName: params.toolName,
        args: params.args,
        credentialsOverride: params.credentials,
        configOverride: params.config,
        approvalId,
        sql,
      });
      assert.equal(res.ok, true, `Expected ${params.pluginId}.${params.toolName} to succeed after approval: ${String(res.error)}`);
      return res;
    }

    // 1. WhatsApp outbound + inbound HMAC webhook signature verification
    const waCreds = {
      accessToken: "EAA1234567890abcdefghijklmnop",
      phoneNumberId: "100200300",
      wabaId: "900800700",
      appSecret: "wa_app_secret_123",
      verifyToken: "wa_verify_token_123",
    };
    const waConfig = {
      apiBaseUrl: `${whatsappMock.url}/v21.0`,
      allowLocalhost: true,
    };

    const waTpl = await executePluginFn({
      userId,
      pluginId: "whatsapp",
      toolName: "list_templates",
      args: { wabaId: "900800700", apiBaseUrl: `${whatsappMock.url}/v21.0`, allowLocalhost: true },
      credentialsOverride: waCreds,
      configOverride: waConfig,
      sql,
    });
    assert.ok(JSON.stringify(waTpl).includes("hello_world"));
    assert.equal(whatsappMock.requests.filter((r) => r.method === "POST").length, 0);

    const waSend = await runWithHitlGate({
      pluginId: "whatsapp",
      toolName: "send_message",
      args: {
        to: "+15550199",
        message: "Hello from THRYVEXA",
        apiBaseUrl: `${whatsappMock.url}/v21.0`,
        allowLocalhost: true,
      },
      credentials: waCreds,
      config: waConfig,
    });
    assert.ok(JSON.stringify(waSend).includes("wamid.mock_1"));
    assert.equal(whatsappMock.requests.filter((r) => r.method === "POST").length, 1);

    const waMod = await loadSrcModule<Record<string, any>>(
      "modules/plugins/adapters/whatsapp.server.ts",
    );
    const verifySigFn = waMod.verifyMetaWebhookSignature ?? waMod.verifyWhatsAppWebhookSignature ?? waMod.verifyWebhookSignature;
    assert.equal(typeof verifySigFn, "function", "Expected verifyMetaWebhookSignature export");
    {
      const rawBody = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
      const validSig = signWhatsAppPayload(rawBody, "wa_app_secret_123");
      assert.equal(verifySigFn(rawBody, validSig, "wa_app_secret_123"), true);
      assert.equal(verifySigFn(rawBody, "sha256=deadbeef", "wa_app_secret_123"), false);
    }

    // 2. Email (SMTP send_email + IMAP list_folders, search_messages, read_message)
    const emailCreds = {
      username: "dev@thryvexa.test",
      password: "smtp-secret-pass",
    };
    const emailConfig = {
      smtpHost: smtpServer.host,
      smtpPort: smtpServer.port,
      smtpSecure: "plain",
      imapHost: imapServer.host,
      imapPort: imapServer.port,
      imapSecure: "plain",
      from: "dev@thryvexa.test",
      allowLocalhost: true,
    };

    const foldersRes = await executePluginFn({
      userId,
      pluginId: "email",
      toolName: "list_folders",
      args: { host: imapServer.host, port: imapServer.port, secure: "plain", allowLocalhost: true },
      credentialsOverride: emailCreds,
      configOverride: emailConfig,
      sql,
    });
    assert.ok(JSON.stringify(foldersRes).includes("INBOX"));

    const searchRes = await executePluginFn({
      userId,
      pluginId: "email",
      toolName: "search_messages",
      args: {
        mailbox: "INBOX",
        query: "ALL",
        host: imapServer.host,
        port: imapServer.port,
        secure: "plain",
        allowLocalhost: true,
      },
      credentialsOverride: emailCreds,
      configOverride: emailConfig,
      sql,
    });
    assert.ok(JSON.stringify(searchRes).includes("1"));

    const readRes = await executePluginFn({
      userId,
      pluginId: "email",
      toolName: "read_message",
      args: {
        mailbox: "INBOX",
        messageId: 1,
        host: imapServer.host,
        port: imapServer.port,
        secure: "plain",
        allowLocalhost: true,
      },
      credentialsOverride: emailCreds,
      configOverride: emailConfig,
      sql,
    });
    assert.ok(JSON.stringify(readRes).includes("Verification pipeline completed cleanly."));

    // Unapproved send_email did not send SMTP yet
    assert.equal(smtpServer.messages.length, 0);
    await runWithHitlGate({
      pluginId: "email",
      toolName: "send_email",
      args: {
        to: "recipient@thryvexa.test",
        subject: "Acceptance Email",
        body: "Sent over local SMTP server",
        host: smtpServer.host,
        port: smtpServer.port,
        secure: "plain",
        allowLocalhost: true,
      },
      credentials: emailCreds,
      config: emailConfig,
    });
    assert.equal(smtpServer.messages.length, 1);
    assert.ok(smtpServer.messages[0].data.includes("Acceptance Email"));

    // 3. Slack
    const slackCreds = {
      token: "xoxb-1234567890-1234567890-secret123",
      webhookUrl: `${slackMock.url}/webhook`,
    };
    const slackConfig = {
      apiBaseUrl: slackMock.url,
      allowLocalhost: true,
    };
    const channels = await executePluginFn({
      userId,
      pluginId: "slack",
      toolName: "list_channels",
      args: { apiBaseUrl: slackMock.url, allowLocalhost: true },
      credentialsOverride: slackCreds,
      configOverride: slackConfig,
      sql,
    });
    assert.ok(JSON.stringify(channels).includes("engineering"));

    await runWithHitlGate({
      pluginId: "slack",
      toolName: "post_message",
      args: { channel: "C12345", text: "Deploy succeeded", apiBaseUrl: slackMock.url, allowLocalhost: true },
      credentials: slackCreds,
      config: slackConfig,
    });
    assert.ok(slackMock.requests.some((r) => r.url.includes("chat.postMessage")));

    // 4. GitHub
    const ghCreds = {
      token: "ghp_abcdefghijklmnopqrstuvwxyz1234567890",
    };
    const ghConfig = {
      apiBaseUrl: githubMock.url,
      allowLocalhost: true,
    };
    const repos = await executePluginFn({
      userId,
      pluginId: "github",
      toolName: "list_repos",
      args: { apiBaseUrl: githubMock.url, allowLocalhost: true },
      credentialsOverride: ghCreds,
      configOverride: ghConfig,
      sql,
    });
    assert.equal(repos.ok, true, `github.list_repos failed: ${String(repos.error)} | data=${JSON.stringify(repos.data)}`);
    assert.ok(JSON.stringify(repos).includes("acme/thryvexa-app"));

    const createdIssue = await runWithHitlGate({
      pluginId: "github",
      toolName: "create_issue",
      args: {
        owner: "acme",
        repo: "thryvexa-app",
        title: "Acceptance Bug",
        body: "Details",
        apiBaseUrl: githubMock.url,
        allowLocalhost: true,
      },
      credentials: ghCreds,
      config: ghConfig,
    });
    assert.ok(JSON.stringify(createdIssue).includes("Created Issue"));

    // 5. Custom HMAC-signed Webhook
    const webhookSecret = "thryvexa_webhook_hmac_secret_99";
    const webhookCreds = {
      webhookUrl: `${webhookMock.url}/hook`,
      signingSecret: webhookSecret,
    };
    const webhookConfig = {
      webhookUrl: `${webhookMock.url}/hook`,
      allowLocalhost: true,
    };
    await runWithHitlGate({
      pluginId: "webhook",
      toolName: "send_request",
      args: {
        url: `${webhookMock.url}/hook`,
        method: "POST",
        body: { event: "build.completed", ok: true },
        allowLocalhost: true,
      },
      credentials: webhookCreds,
      config: webhookConfig,
    });
    assert.equal(webhookMock.requests.length, 1);
    const sigHeader = String(webhookMock.requests[0].headers["x-thryvexa-signature"] ?? "");
    const expectedHmac = createHmac("sha256", webhookSecret)
      .update(webhookMock.requests[0].body, "utf8")
      .digest("hex");
    assert.ok(
      sigHeader === expectedHmac || sigHeader === `sha256=${expectedHmac}`,
      `Expected valid X-Thryvexa-Signature, got ${sigHeader}`,
    );

    // Ensure vault encryption works for plugin credential storage contract
    const encryptedTest = encryptSecret(waCreds.accessToken);
    assert.ok(encryptedTest.startsWith("v2:"));
  });
});

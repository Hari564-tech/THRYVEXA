import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildInitialWorkspaceContext,
  parseToolCalls,
  runWorkspaceAgentTurn,
  stripToolCalls,
} from "./workspace-agent.server.ts";

test("parseToolCalls extracts structured tool JSON cleanly and stripToolCalls removes tags", () => {
  const sample = [
    "Checking header component first.",
    '<tool_call name="read_file">{"path":"src/Header.tsx","startLine":1}</tool_call>',
    '<tool_call name="edit_file">{"path":"src/Header.tsx","target":"old","replacement":"new"}</tool_call>',
    "Done.",
  ].join("\n");

  const calls = parseToolCalls(sample);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].name, "read_file");
  assert.equal(calls[0].args.path, "src/Header.tsx");
  assert.equal(calls[1].name, "edit_file");
  assert.equal(stripToolCalls(sample), "Checking header component first.\n\nDone.");
});

test("buildInitialWorkspaceContext indexes whole workspace folder and skips node_modules", () => {
  const root = mkdtempSync(join(tmpdir(), "thryvexa-ws-ctx-"));
  try {
    mkdirSync(join(root, "src", "components"), { recursive: true });
    mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(root, "package.json"), '{"name":"demo-app","version":"1.0.0"}', "utf8");
    writeFileSync(
      join(root, "src", "components", "Navbar.tsx"),
      'export function Navbar() { return <nav className="brandBanner">Demo</nav>; }\n',
      "utf8",
    );
    writeFileSync(join(root, "node_modules", "pkg", "secret.js"), "should be ignored", "utf8");

    const ctx = buildInitialWorkspaceContext(root, "Change the Navbar brandBanner styling");
    assert.ok(ctx.totalFiles >= 2);
    assert.ok(ctx.treeSummary.includes("package.json"));
    assert.ok(ctx.treeSummary.includes("src/components/Navbar.tsx"));
    assert.equal(ctx.treeSummary.includes("node_modules"), false);
    assert.ok(ctx.preloadedFiles.some((f) => f.path === "package.json"));
    assert.ok(ctx.preloadedFiles.some((f) => f.path === "src/components/Navbar.tsx"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runWorkspaceAgentTurn searches, reads, edits existing files, creates new files on disk, and blocks writes in ask mode", async () => {
  const root = mkdtempSync(join(tmpdir(), "thryvexa-ws-agent-"));
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "package.json"), '{"name":"acme-web"}', "utf8");
    writeFileSync(
      join(root, "src", "Header.tsx"),
      'export function Header() {\n  return <header className="bg-blue-500">Acme</header>;\n}\n',
      "utf8",
    );

    let turn = 0;
    const steps: Array<{ tool: string; status: string; path?: string }> = [];
    const mockFetch = (async (_url: string, _init?: RequestInit) => {
      turn += 1;
      if (turn === 1) {
        return Response.json({
          choices: [
            {
              message: {
                content:
                  '<tool_call name="search_code">{"query":"bg-blue-500"}</tool_call>\n<tool_call name="read_file">{"path":"src/Header.tsx"}</tool_call>',
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 30 },
        });
      }
      if (turn === 2) {
        return Response.json({
          choices: [
            {
              message: {
                content:
                  '<tool_call name="edit_file">{"path":"src/Header.tsx","target":"bg-blue-500","replacement":"bg-lime-400"}</tool_call>\n<tool_call name="write_file">{"path":"src/Footer.tsx","content":"export function Footer() { return <footer>THRYVEXA</footer>; }"}</tool_call>',
              },
            },
          ],
          usage: { prompt_tokens: 140, completion_tokens: 45 },
        });
      }
      return Response.json({
        choices: [
          {
            message: {
              content: "Updated `src/Header.tsx` (`bg-blue-500` -> `bg-lime-400`) and created `src/Footer.tsx`.",
            },
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 25 },
      });
    }) as typeof fetch;

    const result = await runWorkspaceAgentTurn({
      workspaceRoot: root,
      chatMode: "agent",
      routingMode: "smart",
      keys: { openaiKey: "sk-test-1234567890" },
      preferredModelId: "gpt-4.1",
      messages: [{ role: "user", content: "Change header color to bg-lime-400 and add a Footer component" }],
      userPrompt: "Change header color to bg-lime-400 and add a Footer component",
      onStep: (s) => steps.push({ tool: s.tool, status: s.status, path: s.path }),
      fetchImpl: mockFetch,
    });

    assert.equal(result.ok, true);
    assert.equal(result.changedFiles.length, 2);
    assert.ok(readFileSync(join(root, "src", "Header.tsx"), "utf8").includes("bg-lime-400"));
    assert.equal(existsSync(join(root, "src", "Footer.tsx")), true);
    assert.ok(steps.some((s) => s.tool === "edit_file" && s.status === "done" && s.path === "src/Header.tsx"));

    // Read-only ASK mode must refuse edit_file without mutating disk
    let askTurn = 0;
    const askSteps: Array<{ tool: string; status: string }> = [];
    const readOnlyFetch = (async () => {
      askTurn += 1;
      if (askTurn === 1) {
        return Response.json({
          choices: [
            {
              message: {
                content:
                  '<tool_call name="edit_file">{"path":"src/Header.tsx","target":"bg-lime-400","replacement":"bg-red-500"}</tool_call>',
              },
            },
          ],
        });
      }
      return Response.json({
        choices: [{ message: { content: "Read-only Ask mode cannot modify files." } }],
      });
    }) as typeof fetch;

    const askRes = await runWorkspaceAgentTurn({
      workspaceRoot: root,
      chatMode: "ask",
      routingMode: "smart",
      keys: { openaiKey: "sk-test-1234567890" },
      preferredModelId: "gpt-4.1",
      messages: [{ role: "user", content: "Make it red" }],
      userPrompt: "Make it red",
      onStep: (s) => askSteps.push({ tool: s.tool, status: s.status }),
      fetchImpl: readOnlyFetch,
    });

    assert.equal(askRes.changedFiles.length, 0);
    assert.ok(readFileSync(join(root, "src", "Header.tsx"), "utf8").includes("bg-lime-400"));
    assert.ok(askSteps.some((s) => s.tool === "edit_file" && s.status === "error"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

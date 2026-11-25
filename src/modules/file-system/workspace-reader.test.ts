import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  listWorkspaceTree,
  readWorkspaceFile,
  searchWorkspaceText,
} from "./workspace-reader.server.ts";

test("workspace reader lists files, blocks .env, and supports path-safe search", () => {
  const root = mkdtempSync(join(tmpdir(), "nexus-reader-"));
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(root, ".env"), "GROQ_API_KEY=gsk_secretvalue123456789012345");
    writeFileSync(join(root, "node_modules", "pkg", "index.js"), "ignored");
    writeFileSync(join(root, "src", "hello.ts"), "export const greeting = 'Nexus IDE';\n");

    const tree = listWorkspaceTree(root, 4);
    const topNames = tree.nodes.map((n) => n.name);
    assert.equal(topNames.includes("src"), true);
    assert.equal(topNames.includes(".env"), false);
    assert.equal(topNames.includes("node_modules"), false);

    const file = readWorkspaceFile(root, "src/hello.ts");
    assert.equal(file.language, "typescript");
    assert.match(file.content, /Nexus IDE/);

    assert.throws(() => readWorkspaceFile(root, ".env"));
    assert.throws(() => readWorkspaceFile(root, "../outside.txt"));

    const matches = searchWorkspaceText(root, "Nexus");
    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.path, "src/hello.ts");
    assert.equal(matches[0]?.line, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

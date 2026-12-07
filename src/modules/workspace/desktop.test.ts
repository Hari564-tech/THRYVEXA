import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  WorkspaceRootError,
  ensureStarterWorkspace,
  getActiveWorkspaceDisplayName,
  resolveActiveWorkspaceRoot,
  setActiveDesktopWorkspaceRoot,
  validateWorkspaceDirectory,
} from "./workspace-root.server.ts";

describe("Desktop Workspace Root Resolver", () => {
  const scratchRoot = mkdtempSync(join(tmpdir(), "nexus-desktop-test-"));

  after(() => {
    delete process.env.NEXUS_DESKTOP;
    delete process.env.NEXUS_USER_DATA_DIR;
    delete process.env.NEXUS_WORKSPACE_STATE_FILE;
    delete process.env.NEXUS_DEFAULT_WORKSPACE_DIR;
    delete process.env.NEXUS_ACTIVE_WORKSPACE_DIR;
    rmSync(scratchRoot, { recursive: true, force: true });
  });

  it("preserves repository cwd in non-desktop mode", () => {
    delete process.env.NEXUS_DESKTOP;
    assert.equal(resolveActiveWorkspaceRoot(), process.cwd());
  });

  it("creates starter workspace under userData when desktop mode has no selected folder", () => {
    const userDataDir = join(scratchRoot, "userdata");
    process.env.NEXUS_DESKTOP = "1";
    process.env.NEXUS_USER_DATA_DIR = userDataDir;
    process.env.NEXUS_WORKSPACE_STATE_FILE = join(userDataDir, "desktop-state.json");
    delete process.env.NEXUS_DEFAULT_WORKSPACE_DIR;
    delete process.env.NEXUS_ACTIVE_WORKSPACE_DIR;

    const resolved = ensureStarterWorkspace();
    assert.equal(existsSync(join(resolved, "README.md")), true);
    assert.equal(resolveActiveWorkspaceRoot(), resolved);
  });

  it("persists and switches active desktop folders safely", () => {
    const userDataDir = join(scratchRoot, "userdata");
    const projectA = join(scratchRoot, "project-alpha");
    mkdirSync(projectA, { recursive: true });
    process.env.NEXUS_DESKTOP = "1";
    process.env.NEXUS_USER_DATA_DIR = userDataDir;
    process.env.NEXUS_WORKSPACE_STATE_FILE = join(userDataDir, "desktop-state.json");

    const switched = setActiveDesktopWorkspaceRoot(projectA);
    assert.equal(switched.activeWorkspacePath, projectA);
    assert.equal(switched.rootName, "project-alpha");
    assert.equal(resolveActiveWorkspaceRoot(), projectA);
    assert.equal(getActiveWorkspaceDisplayName(projectA), "project-alpha");
    assert.equal(switched.recentWorkspaces[0]?.path, projectA);
  });

  it("rejects relative, non-existent, and OS system directories", () => {
    assert.throws(() => validateWorkspaceDirectory("relative/folder"), WorkspaceRootError);
    assert.throws(() => validateWorkspaceDirectory(join(scratchRoot, "does-not-exist")), WorkspaceRootError);
    const systemDir = process.platform === "win32" ? process.env.WINDIR || "C:\\Windows" : "/etc";
    assert.throws(() => validateWorkspaceDirectory(systemDir), WorkspaceRootError);
  });
});

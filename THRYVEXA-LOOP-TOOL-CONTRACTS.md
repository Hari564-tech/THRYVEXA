# THRYVEXA LOOP ENGINE — Agent-Computer Interface (ACI) Tool Contracts

All repository inspection, disk mutation, test/build execution, Git operations, and verification run exclusively through `src/modules/loop-engine/tool-gateway.server.ts`. Every tool validates inputs with Zod, enforces Authority Levels 1–5 + agent permissions, scrubs secrets, and emits a persisted `ide_loop_observations` row.

## Tool Catalog

| Tool Name | Category | Authority Level | Required Agent Permission | Input Summary | Output Summary |
|---|---|---|---|---|---|
| `list_directory` | Repository | Level 1 (Read) | `workspace_read` | `{ path?, maxDepth? }` | `{ tree, count }` |
| `search_files` | Repository | Level 1 (Read) | `workspace_search` | `{ globOrSubstr, maxResults? }` | `{ files[] }` |
| `search_text` | Repository | Level 1 (Read) | `workspace_search` | `{ query, maxMatches? }` | `{ matches[] }` |
| `inspect_file` | Repository | Level 1 (Read) | `workspace_read` | `{ path, startLine?, endLine? }` | `{ path, content, sha256, totalLines }` |
| `inspect_dependencies` | Repository | Level 1 (Read) | `workspace_read` | `{}` | `{ name, scripts, dependencies, framework }` |
| `inspect_git_status` | Repository | Level 1 (Read) | `git_read` | `{}` | `{ branch, headSha, dirtyFiles[] }` |
| `inspect_git_diff` | Repository | Level 1 (Read) | `git_read` | `{ path? }` | `{ diff }` |
| `create_file` | Editing | Level 2 (Write) | `workspace_write` | `{ path, content }` | `{ path, sha256, changeSetId }` |
| `apply_patch` | Editing | Level 2 (Write) | `workspace_write` | `{ path, search, replace }` | `{ path, sha256, unifiedDiff, changeSetId }` |
| `replace_range` | Editing | Level 2 (Write) | `workspace_write` | `{ path, startLine, endLine, replacement }` | `{ path, sha256, changeSetId }` |
| `delete_file` | Editing | Level 5 (Destructive) | `workspace_write` | `{ path }` | `{ deletedPath, changeSetId }` |
| `run_allowed_command` | Execution | Level 3 (Local Exec) | `terminal_build_test` | `{ command, approved? }` | `{ exitCode, ok, stdout, stderr, diagnostics }` |
| `run_tests` | Verification | Level 3 (Local Exec) | `terminal_build_test` | `{ command? }` | `{ exitCode, ok, stdout, stderr }` |
| `run_typecheck` | Verification | Level 3 (Local Exec) | `terminal_build_test` | `{ command? }` | `{ exitCode, ok, diagnostics }` |
| `run_linter` | Verification | Level 3 (Local Exec) | `terminal_build_test` | `{ command? }` | `{ exitCode, ok, stdout, stderr }` |
| `run_build` | Verification | Level 3 (Local Exec) | `terminal_build_test` | `{ command? }` | `{ exitCode, ok, stdout, stderr }` |
| `verify_file_exists` | Verification | Level 1 (Read) | `workspace_read` | `{ path }` | `{ exists, sha256, sizeBytes }` |
| `verify_file_hash` | Verification | Level 1 (Read) | `workspace_read` | `{ path, expectedSha256 }` | `{ matches, actualSha256 }` |
| `commit_changes` | Git | Level 3 (Local Exec) | `git_commit` | `{ message }` | `{ ok, output }` |
| `push_changes` | Git | Level 4/5 (External) | `git_push_approval` | `{ remote?, branch?, approved }` | Requires explicit Level 4+ approval |

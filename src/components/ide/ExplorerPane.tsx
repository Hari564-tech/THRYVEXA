import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useIdeStore } from "@/lib/ide-store";
import { switchDesktopWorkspaceFolder, useNexusDesktop } from "@/lib/desktop-bridge";
import type { WorkspaceTreeNode } from "@/modules/file-system/workspace-reader.server";
import { cn } from "@/lib/utils";

function TreeItem({
  node,
  depth,
  activePath,
  onOpen,
  onRequestRename,
  onRequestDelete,
  changedSet,
  filterText,
}: {
  node: WorkspaceTreeNode;
  depth: number;
  activePath: string | null;
  onOpen: (path: string) => void;
  onRequestRename: (path: string) => void;
  onRequestDelete: (path: string) => void;
  changedSet: Set<string>;
  filterText: string;
}) {
  const [expanded, setExpanded] = useState(depth < 1);
  const normalizedFilter = filterText.trim().toLowerCase();

  const matchesSelf = node.path.toLowerCase().includes(normalizedFilter);
  const childMatches = useMemo(() => {
    if (!node.children || !normalizedFilter) return node.children ?? [];
    const filterTree = (items: WorkspaceTreeNode[]): WorkspaceTreeNode[] =>
      items
        .map((item) => {
          if (item.kind === "file") {
            return item.path.toLowerCase().includes(normalizedFilter) ? item : null;
          }
          const sub = filterTree(item.children ?? []);
          if (sub.length || item.name.toLowerCase().includes(normalizedFilter)) {
            return { ...item, children: sub };
          }
          return null;
        })
        .filter((x): x is WorkspaceTreeNode => Boolean(x));
    return filterTree(node.children);
  }, [node.children, normalizedFilter]);

  if (normalizedFilter && node.kind === "file" && !matchesSelf) return null;
  if (normalizedFilter && node.kind === "directory" && childMatches.length === 0 && !matchesSelf) return null;

  const isOpen = Boolean(normalizedFilter) || expanded;

  if (node.kind === "directory") {
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
          className="flex h-7 w-full items-center gap-1.5 rounded pr-2 text-left text-xs text-mist hover:bg-raised hover:text-ink"
        >
          {isOpen ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
          {isOpen ? (
            <FolderOpen className="size-3.5 shrink-0 text-accent" />
          ) : (
            <Folder className="size-3.5 shrink-0 text-mist" />
          )}
          <span className="truncate font-medium">{node.name}</span>
        </button>
        {isOpen && (node.children ?? []).length > 0 && (
          <div>
            {(normalizedFilter ? childMatches : (node.children ?? [])).map((child) => (
              <TreeItem
                key={child.path}
                node={child}
                depth={depth + 1}
                activePath={activePath}
                onOpen={onOpen}
                onRequestRename={onRequestRename}
                onRequestDelete={onRequestDelete}
                changedSet={changedSet}
                filterText={filterText}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  const selected = activePath === node.path;
  const isDirty = changedSet.has(node.path) || changedSet.has(node.path.replaceAll("/", "\\"));
  return (
    <div
      className={cn(
        "group flex h-7 w-full items-center gap-1 rounded pr-1 transition-colors",
        selected ? "bg-raised font-medium text-ink" : "text-mist hover:bg-raised/70 hover:text-ink",
      )}
      style={{ paddingLeft: `${depth * 12 + 24}px` }}
    >
      <button
        type="button"
        onClick={() => onOpen(node.path)}
        title={node.path}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs"
      >
        <FileCode2 className="size-3.5 shrink-0 text-dim" />
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
      </button>
      {isDirty ? (
        <span
          className="shrink-0 font-mono text-[10px] font-semibold text-amber"
          title="Modified in Git working tree"
        >
          M
        </span>
      ) : null}
      <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex">
        <button
          type="button"
          onClick={() => onRequestRename(node.path)}
          aria-label={`Rename ${node.name}`}
          title="Rename file"
          className="grid size-5 place-items-center rounded text-dim hover:bg-hover hover:text-ink"
        >
          <Pencil className="size-3" />
        </button>
        <button
          type="button"
          onClick={() => onRequestDelete(node.path)}
          aria-label={`Delete ${node.name}`}
          title="Delete file (requires confirmation)"
          className="grid size-5 place-items-center rounded text-dim hover:bg-danger/15 hover:text-danger"
        >
          <Trash2 className="size-3" />
        </button>
      </div>
      {node.language && node.language !== "plaintext" ? (
        <span className="shrink-0 font-mono text-[9px] text-dim uppercase group-hover:hidden">
          {node.language === "typescript" ? "ts" : node.language === "javascript" ? "js" : node.language.slice(0, 4)}
        </span>
      ) : null}
    </div>
  );
}

export function ExplorerPane() {
  const explorerTab = useIdeStore((s) => s.explorerTab);
  const setExplorerTab = useIdeStore((s) => s.setExplorerTab);
  const tree = useIdeStore((s) => s.tree);
  const treeLoading = useIdeStore((s) => s.treeLoading);
  const treeError = useIdeStore((s) => s.treeError);
  const loadTree = useIdeStore((s) => s.loadTree);
  const activeTabPath = useIdeStore((s) => s.activeTabPath);
  const openFile = useIdeStore((s) => s.openFile);
  const searchQuery = useIdeStore((s) => s.searchQuery);
  const searchResults = useIdeStore((s) => s.searchResults);
  const searchLoading = useIdeStore((s) => s.searchLoading);
  const searchFiles = useIdeStore((s) => s.searchFiles);
  const createWorkspaceFile = useIdeStore((s) => s.createWorkspaceFile);
  const createWorkspaceFolder = useIdeStore((s) => s.createWorkspaceFolder);
  const renameWorkspaceFile = useIdeStore((s) => s.renameWorkspaceFile);
  const deleteWorkspaceFile = useIdeStore((s) => s.deleteWorkspaceFile);
  const ideStatus = useIdeStore((s) => s.ideStatus);

  const changedSet = useMemo(
    () =>
      new Set(
        (ideStatus?.changedFiles ?? []).map((entry) => {
          const stripped = entry.length > 3 && /^[ MADRCU?!]{2}\s/.test(entry) ? entry.slice(3).trim() : entry.trim();
          return stripped.replaceAll("\\", "/");
        }),
      ),
    [ideStatus?.changedFiles],
  );

  const [filterText, setFilterText] = useState("");
  const [searchInput, setSearchInput] = useState(searchQuery);
  const [createMode, setCreateMode] = useState<"file" | "folder" | null>(null);
  const [newPathInput, setNewPathInput] = useState("");
  const [renamingFrom, setRenamingFrom] = useState<string | null>(null);
  const [renameToInput, setRenameToInput] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const desktop = useNexusDesktop();

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setExplorerTab("files")}
            className={cn(
              "rounded px-2 py-1 text-xs font-medium",
              explorerTab === "files" ? "bg-raised text-ink" : "text-mist hover:text-ink",
            )}
          >
            Files
          </button>
          <button
            type="button"
            onClick={() => setExplorerTab("search")}
            className={cn(
              "rounded px-2 py-1 text-xs font-medium",
              explorerTab === "search" ? "bg-raised text-ink" : "text-mist hover:text-ink",
            )}
          >
            Search
          </button>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-label="New file"
            onClick={() => setCreateMode((m) => (m === "file" ? null : "file"))}
            className="grid size-7 place-items-center rounded text-mist hover:bg-raised hover:text-ink"
            title="Create new workspace file"
          >
            <FilePlus2 className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="New folder"
            onClick={() => setCreateMode((m) => (m === "folder" ? null : "folder"))}
            className="grid size-7 place-items-center rounded text-mist hover:bg-raised hover:text-ink"
            title="Create new workspace folder"
          >
            <FolderPlus className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="Refresh files"
            onClick={() => void loadTree()}
            className="grid size-7 place-items-center rounded text-mist hover:bg-raised hover:text-ink"
            title="Refresh workspace files"
          >
            <RefreshCw className={cn("size-3.5", treeLoading && "animate-spin")} />
          </button>
          {desktop ? (
            <button
              type="button"
              aria-label="Open local workspace folder"
              onClick={() => {
                void desktop.openFolderDialog().then(async (chosen) => {
                  if (chosen) {
                    const res = await switchDesktopWorkspaceFolder(chosen);
                    if (res.ok) {
                      useIdeStore.setState({ tabs: [], activeTabPath: null });
                      await Promise.all([useIdeStore.getState().loadTree(), useIdeStore.getState().loadStatus()]);
                      toast.success(`Opened workspace: ${res.path}`);
                    }
                  }
                });
              }}
              className="grid size-7 place-items-center rounded text-accent hover:bg-raised"
              title="Open local folder..."
            >
              <FolderOpen className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      {createMode ? (
        <form
          className="flex items-center gap-1 border-b border-line bg-void p-2"
          onSubmit={(e) => {
            e.preventDefault();
            const target = newPathInput.trim();
            if (!target) return;
            const action =
              createMode === "folder" ? createWorkspaceFolder(target) : createWorkspaceFile(target, "");
            void action.then((r) => {
              if (r.ok) {
                setNewPathInput("");
                setCreateMode(null);
                toast.success(`Created ${createMode === "folder" ? "folder" : "file"} ${target}`);
              } else {
                toast.error(r.error || "Sign in to create workspace entries");
              }
            });
          }}
        >
          <input
            value={newPathInput}
            onChange={(e) => setNewPathInput(e.target.value)}
            placeholder={createMode === "folder" ? "src/new-folder" : "path/file.ts"}
            className="h-7 min-w-0 flex-1 rounded border border-line bg-panel px-2 font-mono text-[11px] text-ink outline-none focus:border-accent"
          />
          <button
            type="submit"
            disabled={!newPathInput.trim()}
            className="h-7 rounded bg-accent px-2 text-[11px] font-medium text-accent-fg disabled:opacity-40"
          >
            Add
          </button>
        </form>
      ) : null}

      {renamingFrom ? (
        <form
          className="space-y-1.5 border-b border-line bg-void p-2"
          onSubmit={(e) => {
            e.preventDefault();
            const target = renameToInput.trim();
            if (!target || target === renamingFrom) {
              setRenamingFrom(null);
              return;
            }
            void renameWorkspaceFile(renamingFrom, target).then((r) => {
              if (r.ok) {
                toast.success(`Renamed to ${target}`);
                setRenamingFrom(null);
              } else {
                toast.error(r.error || "Sign in to rename workspace files");
              }
            });
          }}
        >
          <div className="truncate font-mono text-[10px] text-dim">Rename: {renamingFrom}</div>
          <div className="flex items-center gap-1">
            <input
              value={renameToInput}
              onChange={(e) => setRenameToInput(e.target.value)}
              className="h-7 min-w-0 flex-1 rounded border border-line bg-panel px-2 font-mono text-[11px] text-ink outline-none focus:border-accent"
            />
            <button type="submit" className="h-7 rounded bg-accent px-2 text-[11px] font-medium text-accent-fg">
              Save
            </button>
            <button
              type="button"
              onClick={() => setRenamingFrom(null)}
              className="h-7 rounded border border-line px-2 text-[11px] text-mist hover:text-ink"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {deleteTarget ? (
        <div className="space-y-1.5 border-b border-danger/30 bg-danger/10 p-2">
          <div className="truncate text-[11px] font-medium text-ink">
            Confirm delete: <span className="font-mono">{deleteTarget}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const target = deleteTarget;
                void deleteWorkspaceFile(target).then((r) => {
                  if (r.ok) {
                    toast.success(`Deleted ${target}`);
                    setDeleteTarget(null);
                  } else {
                    toast.error(r.error || "Sign in to delete files");
                  }
                });
              }}
              className="h-6 rounded bg-danger px-2 text-[11px] font-medium text-white"
            >
              Delete
            </button>
            <button
              type="button"
              onClick={() => setDeleteTarget(null)}
              className="h-6 rounded border border-line bg-panel px-2 text-[11px] text-mist hover:text-ink"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {explorerTab === "files" ? (
        <>
          <div className="border-b border-line p-2">
            <input
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter files..."
              className="h-8 w-full rounded-md border border-line bg-void px-2.5 text-xs text-ink outline-none placeholder:text-dim focus:border-accent"
            />
          </div>
          <div className="custom-scroll min-h-0 flex-1 overflow-y-auto p-1.5">
            {treeError ? (
              <p className="p-2 text-xs text-danger">{treeError}</p>
            ) : tree.length === 0 && treeLoading ? (
              <p className="p-2 text-xs text-mist">Indexing workspace tree...</p>
            ) : tree.length === 0 ? (
              <p className="p-2 text-xs text-dim">No readable files returned.</p>
            ) : (
              tree.map((node) => (
                <TreeItem
                  key={node.path}
                  node={node}
                  depth={0}
                  activePath={activeTabPath}
                  onOpen={(p) => void openFile(p)}
                  onRequestRename={(p) => {
                    setRenamingFrom(p);
                    setRenameToInput(p);
                    setDeleteTarget(null);
                  }}
                  onRequestDelete={(p) => {
                    setDeleteTarget(p);
                    setRenamingFrom(null);
                  }}
                  changedSet={changedSet}
                  filterText={filterText}
                />
              ))
            )}
          </div>
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <form
            className="flex gap-1 border-b border-line p-2"
            onSubmit={(e) => {
              e.preventDefault();
              void searchFiles(searchInput);
            }}
          >
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search code (min 2 chars)..."
              className="h-8 min-w-0 flex-1 rounded-md border border-line bg-void px-2.5 text-xs text-ink outline-none placeholder:text-dim focus:border-accent"
            />
            <button
              type="submit"
              aria-label="Run workspace search"
              className="grid size-8 shrink-0 place-items-center rounded-md bg-accent text-accent-fg"
            >
              <Search className="size-3.5" />
            </button>
          </form>
          <div className="custom-scroll min-h-0 flex-1 overflow-y-auto divide-y divide-line">
            {searchLoading ? (
              <p className="p-3 text-xs text-mist">Searching workspace...</p>
            ) : searchResults.length === 0 ? (
              <p className="p-3 text-xs text-dim">
                {searchQuery ? `No matches for "${searchQuery}".` : "Search symbols, functions, or text across files."}
              </p>
            ) : (
              searchResults.map((hit, idx) => (
                <button
                  key={`${hit.path}:${hit.line}:${idx}`}
                  type="button"
                  onClick={() => void openFile(hit.path, hit.line, hit.column)}
                  className="block w-full px-3 py-2 text-left hover:bg-raised"
                >
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-accent">
                    <span className="truncate">{hit.path}</span>
                    <span className="shrink-0 text-dim">:{hit.line}</span>
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[11px] text-mist">{hit.preview}</p>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

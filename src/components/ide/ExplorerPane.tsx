import { ChevronDown, ChevronRight, FileCode2, FilePlus2, Folder, FolderOpen, RefreshCw, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useIdeStore } from "@/lib/ide-store";
import type { WorkspaceTreeNode } from "@/modules/file-system/workspace-reader.server";
import { cn } from "@/lib/utils";

function TreeItem({
  node,
  depth,
  activePath,
  onOpen,
  filterText,
}: {
  node: WorkspaceTreeNode;
  depth: number;
  activePath: string | null;
  onOpen: (path: string) => void;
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
                filterText={filterText}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  const selected = activePath === node.path;
  return (
    <button
      type="button"
      onClick={() => onOpen(node.path)}
      style={{ paddingLeft: `${depth * 12 + 24}px` }}
      title={node.path}
      className={cn(
        "flex h-7 w-full items-center gap-1.5 rounded pr-2 text-left text-xs transition-colors",
        selected ? "bg-raised font-medium text-ink" : "text-mist hover:bg-raised/70 hover:text-ink",
      )}
    >
      <FileCode2 className="size-3.5 shrink-0 text-dim" />
      <span className="min-w-0 flex-1 truncate">{node.name}</span>
      {node.language && node.language !== "plaintext" ? (
        <span className="shrink-0 font-mono text-[9px] text-dim uppercase">
          {node.language === "typescript" ? "ts" : node.language === "javascript" ? "js" : node.language.slice(0, 4)}
        </span>
      ) : null}
    </button>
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

  const [filterText, setFilterText] = useState("");
  const [searchInput, setSearchInput] = useState(searchQuery);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState("");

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
            onClick={() => setNewFileOpen((v) => !v)}
            className="grid size-7 place-items-center rounded text-mist hover:bg-raised hover:text-ink"
            title="Create new workspace file"
          >
            <FilePlus2 className="size-3.5" />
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
        </div>
      </div>

      {newFileOpen ? (
        <form
          className="flex items-center gap-1 border-b border-line bg-void p-2"
          onSubmit={(e) => {
            e.preventDefault();
            const target = newFilePath.trim();
            if (!target) return;
            void createWorkspaceFile(target, "").then((r) => {
              if (r.ok) {
                setNewFilePath("");
                setNewFileOpen(false);
                toast.success(`Created ${target}`);
              } else {
                toast.error(r.error || "Sign in to create workspace files");
              }
            });
          }}
        >
          <input
            value={newFilePath}
            onChange={(e) => setNewFilePath(e.target.value)}
            placeholder="path/file.ts"
            className="h-7 min-w-0 flex-1 rounded border border-line bg-panel px-2 font-mono text-[11px] text-ink outline-none focus:border-accent"
          />
          <button
            type="submit"
            disabled={!newFilePath.trim()}
            className="h-7 rounded bg-accent px-2 text-[11px] font-medium text-accent-fg disabled:opacity-40"
          >
            Add
          </button>
        </form>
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

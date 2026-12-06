import { useEffect, useRef, useState } from "react";
import {
  ChevronRight,
  Columns2,
  Eye,
  FileCode,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Undo2,
  X,
} from "lucide-react";
import type { editor } from "monaco-editor";
import { toast } from "sonner";
import { useIdeStore } from "@/lib/ide-store";
import { usePreferencesStore } from "@/lib/preferences-store";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";

type MonacoComponents = {
  Editor: typeof import("@monaco-editor/react").default;
  DiffEditor: typeof import("@monaco-editor/react").DiffEditor;
};

let monacoLoadPromise: Promise<MonacoComponents> | null = null;

async function ensureLocalMonaco(): Promise<MonacoComponents> {
  if (import.meta.env.SSR || typeof window === "undefined") {
    throw new Error("Monaco Editor only loads in browser runtime.");
  }
  if (monacoLoadPromise) return monacoLoadPromise;
  monacoLoadPromise = (async () => {
    const [
      monaco,
      reactMonaco,
      editorWorker,
      jsonWorker,
      cssWorker,
      htmlWorker,
      tsWorker,
    ] = await Promise.all([
      import("monaco-editor"),
      import("@monaco-editor/react"),
      import("monaco-editor/editor/editor.worker?worker"),
      import("monaco-editor/language/json/json.worker?worker"),
      import("monaco-editor/language/css/css.worker?worker"),
      import("monaco-editor/language/html/html.worker?worker"),
      import("monaco-editor/language/typescript/ts.worker?worker"),
    ]);

    const g = globalThis as typeof globalThis & {
      MonacoEnvironment?: {
        getWorker: (_workerId: string, label: string) => Worker;
      };
    };

    g.MonacoEnvironment = {
      getWorker(_workerId: string, label: string) {
        if (label === "json") return new jsonWorker.default();
        if (label === "css" || label === "scss" || label === "less") return new cssWorker.default();
        if (label === "html" || label === "handlebars" || label === "razor") return new htmlWorker.default();
        if (label === "typescript" || label === "javascript") return new tsWorker.default();
        return new editorWorker.default();
      },
    };

    monaco.editor.defineTheme("nexus-navy", {
      base: "vs-dark",
      inherit: true,
      rules: [
        { token: "comment", foreground: "64748b", fontStyle: "italic" },
        { token: "keyword", foreground: "93c5fd" },
        { token: "string", foreground: "86efac" },
        { token: "type", foreground: "c4b5fd" },
      ],
      colors: {
        "editor.background": "#070a11",
        "editor.foreground": "#eef2f8",
        "editorLineNumber.foreground": "#475569",
        "editorLineNumber.activeForeground": "#94a3b8",
        "editor.lineHighlightBackground": "#0f1625",
        "editor.selectionBackground": "#2563eb44",
        "editorCursor.foreground": "#3b82f6",
        "editorGutter.background": "#070a11",
      },
    });

    reactMonaco.loader.config({ monaco });
    return { Editor: reactMonaco.default, DiffEditor: reactMonaco.DiffEditor };
  })().catch((err) => {
    monacoLoadPromise = null;
    throw err;
  });
  return monacoLoadPromise;
}

const QUICK_OPEN_FILES = [
  { path: "README.md", label: "README.md", desc: "Project overview & current milestone status" },
  { path: "ARCHITECTURE.md", label: "ARCHITECTURE.md", desc: "Modular NEXUS IDE architecture" },
  { path: "src/modules/agents/catalog.ts", label: "agents/catalog.ts", desc: "15 specialized autonomous agents" },
  { path: "src/modules/security/redact.ts", label: "security/redact.ts", desc: "BYOK secret scrubbing & safety bounds" },
];

export function MonacoPane() {
  const tabs = useIdeStore((s) => s.tabs);
  const activeTabPath = useIdeStore((s) => s.activeTabPath);
  const editorMode = useIdeStore((s) => s.editorMode);
  const setEditorMode = useIdeStore((s) => s.setEditorMode);
  const openFile = useIdeStore((s) => s.openFile);
  const closeTab = useIdeStore((s) => s.closeTab);
  const updateTabContent = useIdeStore((s) => s.updateTabContent);
  const revertTab = useIdeStore((s) => s.revertTab);
  const saveFileToDisk = useIdeStore((s) => s.saveFileToDisk);
  const savingFile = useIdeStore((s) => s.savingFile);
  const changeSets = useIdeStore((s) => s.changeSets);
  const rollbackChange = useIdeStore((s) => s.rollbackChange);
  const cursor = useIdeStore((s) => s.cursor);
  const setCursor = useIdeStore((s) => s.setCursor);
  const revealTarget = useIdeStore((s) => s.revealTarget);
  const setRightTab = useIdeStore((s) => s.setRightTab);
  const prefs = usePreferencesStore((s) => s.preferences);
  const resolvedEditorTheme =
    prefs.theme === "light" ? "vs" : "nexus-navy";

  const [monacoUi, setMonacoUi] = useState<MonacoComponents | null>(null);
  const [monacoError, setMonacoError] = useState<string | null>(null);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);

  const activeTab = tabs.find((t) => t.path === activeTabPath) ?? null;

  useEffect(() => {
    if (tabs.length === 0 || monacoUi || monacoError) return;
    let cancel = false;
    void ensureLocalMonaco()
      .then((mods) => {
        if (!cancel) setMonacoUi(mods);
      })
      .catch((err) => {
        if (!cancel) setMonacoError(err instanceof Error ? err.message : "Failed to initialize Monaco Editor.");
      });
    return () => {
      cancel = true;
    };
  }, [tabs.length, monacoUi, monacoError]);

  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !revealTarget || revealTarget.path !== activeTabPath) return;
    ed.revealLineInCenter(revealTarget.line);
    ed.setPosition({ lineNumber: revealTarget.line, column: revealTarget.column });
    ed.focus();
  }, [revealTarget, activeTabPath]);

  const formatActive = () => {
    void editorRef.current?.getAction("editor.action.formatDocument")?.run();
  };

  const findReplaceActive = () => {
    void editorRef.current?.getAction("editor.action.startFindReplaceAction")?.run();
  };

  const undoActive = () => {
    editorRef.current?.trigger("toolbar", "undo", null);
  };

  const redoActive = () => {
    editorRef.current?.trigger("toolbar", "redo", null);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-void">
      {/* Open Tabs Bar */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line bg-panel">
        <div className="custom-scroll flex h-full min-w-0 flex-1 items-center overflow-x-auto">
          {tabs.length === 0 ? (
            <div className="px-3 text-xs text-dim">No open buffers</div>
          ) : (
            tabs.map((tab) => {
              const selected = tab.path === activeTabPath;
              return (
                <div
                  key={tab.path}
                  className={cn(
                    "group flex h-full shrink-0 items-center border-r border-line",
                    selected ? "bg-void text-ink border-t-2 border-t-accent" : "bg-panel text-mist hover:bg-raised/60",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => void openFile(tab.path)}
                    title={tab.path}
                    className="flex h-full items-center gap-1.5 px-3 text-xs"
                  >
                    <FileCode className="size-3.5 shrink-0 text-dim" />
                    <span className="max-w-36 truncate font-mono">{tab.name}</span>
                    {tab.dirty ? <span className="size-1.5 rounded-full bg-amber" title="Unsaved local buffer edit" /> : null}
                  </button>
                  <button
                    type="button"
                    aria-label={`Close ${tab.name}`}
                    onClick={() => closeTab(tab.path)}
                    className="mr-1 grid size-5 place-items-center rounded text-dim hover:bg-raised hover:text-ink"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {activeTab ? (
          <div className="flex shrink-0 items-center gap-1 border-l border-line px-2">
            <button
              type="button"
              disabled={!activeTab.dirty || savingFile}
              onClick={() => {
                void saveFileToDisk(activeTab.path).then((r) => {
                  if (r.ok) toast.success(`Saved ${activeTab.name}`);
                  else toast.error(r.error || "Sign in to commit file edits to disk");
                });
              }}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded px-2 text-[11px]",
                activeTab.dirty
                  ? "bg-accent text-accent-fg hover:opacity-90"
                  : "text-dim opacity-50",
              )}
              title="Atomic save to disk with SHA-256 verification (Ctrl/Cmd+S)"
            >
              <Save className="size-3" />
              {savingFile ? "Saving..." : "Save"}
            </button>
            <button
              type="button"
              onClick={() => setEditorMode(editorMode === "code" ? "diff" : "code")}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded px-2 text-[11px]",
                editorMode === "diff" ? "bg-accent text-accent-fg" : "text-mist hover:bg-raised hover:text-ink",
              )}
              title="Toggle inline diff vs baseline"
            >
              <Columns2 className="size-3" />
              Diff
            </button>
            {activeTab.dirty ? (
              <button
                type="button"
                onClick={() => revertTab(activeTab.path)}
                className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] text-amber hover:bg-raised"
                title="Revert local edits back to disk snapshot"
              >
                <RotateCcw className="size-3" />
                Revert
              </button>
            ) : null}
            {(() => {
              const latestApplied = changeSets.find(
                (c) => c.status === "applied" && c.diffs.some((d) => d.path === activeTab.path),
              );
              return latestApplied ? (
                <button
                  type="button"
                  onClick={() => {
                    void rollbackChange(latestApplied.id).then((r) => {
                      if (r.ok) toast.success(`Rolled back ${activeTab.name}`);
                      else toast.error(r.error || "Rollback failed");
                    });
                  }}
                  className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] text-mist hover:bg-raised hover:text-ink"
                  title="Rollback last persisted disk commit for this file"
                >
                  <Undo2 className="size-3" />
                  Rollback
                </button>
              ) : null;
            })()}
            {activeTab.language === "html" ? (
              <button
                type="button"
                onClick={() => {
                  useTYC.getState().setPreview(activeTab.content, activeTab.name);
                  setRightTab("preview");
                }}
                className="inline-flex h-6 items-center gap-1 rounded bg-raised px-2 text-[11px] text-ink hover:bg-hover"
              >
                <Eye className="size-3" />
                Preview HTML
              </button>
            ) : null}
            <button
              type="button"
              onClick={undoActive}
              className="hidden h-6 items-center gap-1 rounded px-1.5 text-[11px] text-mist hover:bg-raised hover:text-ink sm:inline-flex"
              title="Undo (Ctrl+Z)"
            >
              <Undo2 className="size-3" />
            </button>
            <button
              type="button"
              onClick={redoActive}
              className="hidden h-6 items-center gap-1 rounded px-1.5 text-[11px] text-mist hover:bg-raised hover:text-ink sm:inline-flex"
              title="Redo (Ctrl+Y)"
            >
              <Redo2 className="size-3" />
            </button>
            <button
              type="button"
              onClick={findReplaceActive}
              className="hidden h-6 items-center gap-1 rounded px-1.5 text-[11px] text-mist hover:bg-raised hover:text-ink sm:inline-flex"
              title="Find & Replace (Ctrl+H)"
            >
              <Search className="size-3" />
            </button>
            <button
              type="button"
              onClick={formatActive}
              className="hidden h-6 items-center gap-1 rounded px-2 text-[11px] text-mist hover:bg-raised hover:text-ink sm:inline-flex"
              title="Format buffer"
            >
              <Sparkles className="size-3" />
              Format
            </button>
          </div>
        ) : null}
      </div>

      {/* File Breadcrumbs Bar */}
      {activeTab ? (
        <div className="flex h-6 shrink-0 items-center gap-1 overflow-x-auto border-b border-line bg-void px-3 font-mono text-[11px] text-dim">
          {activeTab.path.split("/").map((segment, idx, arr) => (
            <span key={`${segment}-${idx}`} className="flex shrink-0 items-center gap-1">
              {idx > 0 ? <ChevronRight className="size-3 text-dim/60" /> : null}
              <span className={cn(idx === arr.length - 1 ? "font-medium text-ink" : "text-mist")}>
                {segment}
              </span>
            </span>
          ))}
        </div>
      ) : null}

      {/* Main Editor Canvas */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {!activeTab ? (
          <div className="custom-scroll flex h-full flex-col justify-center overflow-y-auto px-6 py-8">
            <div className="mx-auto w-full max-w-xl">
              <div className="font-mono text-[11px] tracking-widest text-accent uppercase">NEXUS IDE Workspace</div>
              <h2 className="mt-2 text-xl font-semibold tracking-tight text-ink">
                Inspect, edit, diff, and verify in one environment
              </h2>
              <p className="mt-2 text-sm text-mist">
                Select any file from the workspace explorer or jump straight into core architecture files below.
                Ctrl/Cmd+K opens commands; Ctrl/Cmd+S commits atomic edits with SHA-256 verification and instant rollback.
              </p>
              <div className="mt-5 grid gap-2 sm:grid-cols-2">
                {QUICK_OPEN_FILES.map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => void openFile(item.path)}
                    className="rounded-lg border border-line bg-panel px-3 py-2.5 text-left transition-colors hover:border-accent/40 hover:bg-raised"
                  >
                    <div className="font-mono text-xs font-medium text-ink">{item.label}</div>
                    <div className="mt-0.5 text-xs text-mist">{item.desc}</div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : activeTab.loading ? (
          <div className="grid h-full place-items-center text-xs text-mist">Loading {activeTab.path}...</div>
        ) : activeTab.error ? (
          <div className="grid h-full place-items-center p-6 text-center">
            <div>
              <p className="text-sm font-medium text-danger">{activeTab.error}</p>
              <p className="mt-1 font-mono text-xs text-dim">{activeTab.path}</p>
            </div>
          </div>
        ) : monacoError ? (
          <textarea
            aria-label={`Fallback code editor for ${activeTab.name}`}
            value={activeTab.content}
            onChange={(e) => updateTabContent(activeTab.path, e.target.value)}
            className="custom-scroll h-full w-full resize-none bg-void p-4 font-mono text-xs leading-relaxed text-ink outline-none"
          />
        ) : !monacoUi ? (
          <div className="grid h-full place-items-center text-xs text-mist">Loading Monaco Editor...</div>
        ) : editorMode === "diff" ? (
          <monacoUi.DiffEditor
            height="100%"
            theme={resolvedEditorTheme}
            language={activeTab.language}
            original={activeTab.originalContent}
            modified={activeTab.content}
            options={{
              readOnly: true,
              renderSideBySide: true,
              minimap: { enabled: false },
              fontFamily: `${prefs.editorFontFamily}, ui-monospace, monospace`,
              fontSize: prefs.editorFontSize,
              scrollBeyondLastLine: false,
            }}
          />
        ) : (
          <monacoUi.Editor
            height="100%"
            theme={resolvedEditorTheme}
            path={activeTab.path}
            language={activeTab.language}
            value={activeTab.content}
            onChange={(val) => updateTabContent(activeTab.path, val ?? "")}
            onMount={(ed, m) => {
              editorRef.current = ed;
              ed.onDidChangeCursorPosition((ev) => {
                setCursor(ev.position.lineNumber, ev.position.column);
              });
              ed.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyS, () => {
                void useIdeStore
                  .getState()
                  .saveFileToDisk(activeTab.path)
                  .then((r) => {
                    if (r.ok) {
                      const current = useIdeStore.getState().tabs.find((t) => t.path === activeTab.path);
                      if (current?.language === "html") {
                        useTYC.getState().setPreview(current.content, current.name);
                      }
                      toast.success(`Saved ${activeTab.name} atomically`);
                    } else {
                      toast.error(r.error || "Sign in required to save edits to disk");
                    }
                  });
              });
            }}
            options={{
              minimap: { enabled: false },
              fontFamily: `${prefs.editorFontFamily}, ui-monospace, monospace`,
              fontSize: prefs.editorFontSize,
              lineHeight: Math.round(prefs.editorFontSize * 1.55),
              tabSize: 2,
              wordWrap: prefs.editorWordWrap ? "on" : "off",
              automaticLayout: true,
              scrollBeyondLastLine: false,
              padding: { top: 10 },
            }}
          />
        )}
      </div>

      {/* Editor Status Bar */}
      <div className="flex h-6 shrink-0 items-center justify-between border-t border-line bg-panel px-3 font-mono text-[11px] text-dim">
        <span className="truncate">{activeTab ? activeTab.path : "workspace ready"}</span>
        <div className="flex shrink-0 items-center gap-3">
          {activeTab ? (
            <>
              <span>
                Ln {cursor.line}, Col {cursor.column}
              </span>
              <span className="uppercase">{activeTab.language}</span>
              <span>{activeTab.dirty ? "Modified buffer" : "Clean snapshot"}</span>
            </>
          ) : (
            <span>UTF-8</span>
          )}
        </div>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Globe,
  Monitor,
  Network,
  RefreshCw,
  Smartphone,
  Tablet,
  Terminal as TerminalIcon,
  Trash2,
} from "lucide-react";
import {
  useThryvexaDesktop,
  type DesktopPreviewConsoleEntry,
  type DesktopPreviewNetworkEntry,
} from "@/lib/desktop-bridge";
import { useIdeStore } from "@/lib/ide-store";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";

type InspectorView = "viewport" | "console" | "network";

const DEVICE_WIDTHS: Record<"desktop" | "tablet" | "mobile", number> = {
  desktop: 1440,
  tablet: 768,
  mobile: 390,
};

function injectPreviewBridgeScript(rawHtml: string): string {
  const bridgeScript = `<script>
(function(){
  if (window.__thryvexaPreviewBridgeInstalled) return;
  window.__thryvexaPreviewBridgeInstalled = true;
  function post(type, payload) {
    try { window.parent.postMessage({ source: "thryvexa-preview", type: type, payload: payload }, "*"); } catch (e) {}
  }
  ["log","info","warn","error"].forEach(function(lvl) {
    var orig = console[lvl];
    console[lvl] = function() {
      var msg = Array.prototype.slice.call(arguments).map(function(a) {
        try { return typeof a === "string" ? a : JSON.stringify(a); } catch (e) { return String(a); }
      }).join(" ");
      post("console", { level: lvl === "warn" ? "warning" : lvl === "log" ? "info" : lvl, message: msg, line: 0, sourceId: "srcDoc" });
      if (orig) return orig.apply(console, arguments);
    };
  });
  window.addEventListener("error", function(ev) {
    post("console", { level: "error", message: ev.message || "Script error", line: ev.lineno || 0, sourceId: ev.filename || "srcDoc" });
  });
  window.addEventListener("unhandledrejection", function(ev) {
    post("console", { level: "error", message: "Unhandled rejection: " + String(ev.reason), line: 0, sourceId: "srcDoc" });
  });
  if (typeof window.fetch === "function") {
    var origFetch = window.fetch;
    window.fetch = function(input, init) {
      var url = typeof input === "string" ? input : (input && input.url) || "";
      var method = (init && init.method) || "GET";
      return origFetch.apply(window, arguments).then(function(res) {
        post("network", { url: url, method: method, resourceType: "fetch", statusCode: res.status, ok: res.ok });
        return res;
      }).catch(function(err) {
        post("network", { url: url, method: method, resourceType: "fetch", statusCode: 0, ok: false, error: String(err) });
        throw err;
      });
    };
  }
})();
</script>`;
  if (/<head[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head[^>]*>/i, (m) => `${m}\n${bridgeScript}`);
  }
  return `${bridgeScript}\n${rawHtml}`;
}

export function PreviewBrowserPanel({ active = true }: { active?: boolean }) {
  const desktop = useThryvexaDesktop();
  const previewDevice = useIdeStore((s) => s.previewDevice);
  const setPreviewDevice = useIdeStore((s) => s.setPreviewDevice);
  const previewUrl = useIdeStore((s) => s.previewUrl);
  const setPreviewUrl = useIdeStore((s) => s.setPreviewUrl);
  const browserQaReport = useIdeStore((s) => s.browserQaReport);
  const browserQaRunning = useIdeStore((s) => s.browserQaRunning);
  const browserQaError = useIdeStore((s) => s.browserQaError);
  const runBrowserQaCheck = useIdeStore((s) => s.runBrowserQaCheck);

  const previewHtml = useTYC((s) => s.previewHtml);
  const previewTitle = useTYC((s) => s.previewTitle);
  const settingsOpen = useTYC((s) => s.settingsOpen);
  const commandOpen = useTYC((s) => s.commandOpen);
  const view = useTYC((s) => s.view);

  const [urlInput, setUrlInput] = useState(previewUrl);
  const [frameKey, setFrameKey] = useState(0);
  const [inspectorTab, setInspectorTab] = useState<InspectorView>("viewport");
  const [consoleEntries, setConsoleEntries] = useState<DesktopPreviewConsoleEntry[]>([]);
  const [networkEntries, setNetworkEntries] = useState<DesktopPreviewNetworkEntry[]>([]);
  const [overlayBlocking, setOverlayBlocking] = useState(false);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const isElectronPreviewActive = Boolean(desktop?.previewNavigate && previewUrl && !previewHtml);

  useEffect(() => {
    setUrlInput(previewUrl);
  }, [previewUrl]);

  // Detect modal/dialog overlays in DOM for native WebContentsView z-order safety
  useEffect(() => {
    if (typeof document === "undefined") return;
    const checkOverlay = () => {
      const hasDialog = Boolean(
        document.querySelector('[role="dialog"], [aria-modal="true"], [data-preview-occlude="true"]'),
      );
      setOverlayBlocking(hasDialog);
    };
    checkOverlay();
    const obs = new MutationObserver(checkOverlay);
    obs.observe(document.body, { childList: true, subtree: true, attributes: true });
    return () => obs.disconnect();
  }, []);

  // Subscribe to Electron isolated WebContentsView console/network events
  useEffect(() => {
    if (!desktop) return;
    const offConsole = desktop.onPreviewConsole?.((entry) => {
      setConsoleEntries((prev) => [...prev.slice(-199), entry]);
    });
    const offNetwork = desktop.onPreviewNetwork?.((entry) => {
      setNetworkEntries((prev) => [...prev.slice(-199), entry]);
    });
    const offNav = desktop.onPreviewNavigated?.((info) => {
      if (info.url && info.url !== "about:blank") {
        setUrlInput(info.url);
      }
    });
    return () => {
      offConsole?.();
      offNetwork?.();
      offNav?.();
    };
  }, [desktop]);

  // Subscribe to Web iframe postMessage console/network bridge
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onMsg = (ev: MessageEvent) => {
      const msg = ev.data as {
        source?: string;
        type?: "console" | "network";
        payload?: Record<string, unknown>;
      } | null;
      if (!msg || msg.source !== "thryvexa-preview" || !msg.payload) return;
      if (msg.type === "console") {
        setConsoleEntries((prev) => [
          ...prev.slice(-199),
          {
            id: `wcon_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            level: (msg.payload?.level as DesktopPreviewConsoleEntry["level"]) ?? "info",
            message: String(msg.payload?.message ?? ""),
            line: Number(msg.payload?.line ?? 0),
            sourceId: String(msg.payload?.sourceId ?? "iframe"),
            timestamp: Date.now(),
          },
        ]);
      } else if (msg.type === "network") {
        setNetworkEntries((prev) => [
          ...prev.slice(-199),
          {
            id: `wnet_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            url: String(msg.payload?.url ?? ""),
            method: String(msg.payload?.method ?? "GET"),
            resourceType: String(msg.payload?.resourceType ?? "fetch"),
            statusCode: Number(msg.payload?.statusCode ?? 0),
            ok: Boolean(msg.payload?.ok),
            error: msg.payload?.error ? String(msg.payload.error) : undefined,
            timestamp: Date.now(),
          },
        ]);
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  const computeNativeBounds = useCallback(() => {
    const el = hostRef.current;
    if (!el) return { x: 0, y: 0, width: 0, height: 0 };
    const rect = el.getBoundingClientRect();
    const targetPresetWidth = DEVICE_WIDTHS[previewDevice];
    const width = Math.min(Math.round(rect.width), targetPresetWidth);
    const x = Math.round(rect.left + Math.max(0, (rect.width - width) / 2));
    return {
      x,
      y: Math.round(rect.top),
      width: Math.max(0, width),
      height: Math.max(0, Math.round(rect.height)),
    };
  }, [previewDevice]);

  const shouldNativeViewBeVisible =
    isElectronPreviewActive &&
    active &&
    view === "ide" &&
    inspectorTab === "viewport" &&
    !settingsOpen &&
    !commandOpen &&
    !overlayBlocking;

  // Coordinate WebContentsView bounds and visibility (z-order safety)
  useEffect(() => {
    if (!desktop?.previewSetVisible || !desktop?.previewSetBounds) return;
    if (!isElectronPreviewActive) {
      void desktop.previewSetVisible(false);
      return;
    }
    void desktop.previewSetVisible(shouldNativeViewBeVisible);
    if (shouldNativeViewBeVisible) {
      void desktop.previewSetBounds(computeNativeBounds());
    }
  }, [desktop, isElectronPreviewActive, shouldNativeViewBeVisible, computeNativeBounds]);

  useEffect(() => {
    if (!desktop?.previewSetBounds || !shouldNativeViewBeVisible) return;
    const el = hostRef.current;
    if (!el) return;
    const sync = () => {
      void desktop.previewSetBounds?.(computeNativeBounds());
    };
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    window.addEventListener("resize", sync);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, [desktop, shouldNativeViewBeVisible, computeNativeBounds]);

  useEffect(() => {
    return () => {
      void desktop?.previewSetVisible?.(false);
    };
  }, [desktop]);

  const navigateToUrl = async (rawTarget: string) => {
    const clean = rawTarget.trim();
    setPreviewUrl(clean);
    setFrameKey((k) => k + 1);
    if (clean && desktop?.previewNavigate && !previewHtml) {
      await desktop.previewNavigate({
        url: clean,
        bounds: computeNativeBounds(),
        visible: shouldNativeViewBeVisible,
      });
    }
  };

  const bridgedSrcDoc = useMemo(
    () => (previewHtml ? injectPreviewBridgeScript(previewHtml) : null),
    [previewHtml],
  );

  const errorCount = consoleEntries.filter((c) => c.level === "error").length;
  const failedNetCount = networkEntries.filter((n) => !n.ok).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* URL Bar + Device Presets + QA Trigger */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line p-2">
        <form
          className="flex min-w-0 flex-1 items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            void navigateToUrl(urlInput);
          }}
        >
          <input
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder={previewHtml ? `srcDoc: ${previewTitle}` : "Preview URL (e.g. http://127.0.0.1:8080)"}
            className="h-7 min-w-0 flex-1 rounded border border-line bg-void px-2 font-mono text-[11px] text-ink outline-none placeholder:text-dim focus:border-accent"
          />
        </form>
        <button
          type="button"
          disabled={browserQaRunning}
          onClick={() => {
            const targetUrl = urlInput.trim() || previewUrl || (previewHtml ? "" : `${window.location.origin}/`);
            void runBrowserQaCheck({
              url: targetUrl || undefined,
              srcDoc: !targetUrl ? previewHtml || undefined : undefined,
            });
          }}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-accent/40 bg-accent/15 px-2 font-mono text-[10px] font-medium text-ink transition-colors hover:bg-accent/25 disabled:opacity-50"
        >
          <CheckCircle2 className="size-3 text-accent" />
          {browserQaRunning ? "Auditing..." : "Run QA"}
        </button>
        <button
          type="button"
          aria-label="Refresh preview"
          onClick={() => {
            if (isElectronPreviewActive && desktop?.previewReload) {
              void desktop.previewReload();
            } else {
              setFrameKey((k) => k + 1);
            }
          }}
          className="grid size-7 shrink-0 place-items-center rounded border border-line bg-void text-mist hover:text-ink"
        >
          <RefreshCw className="size-3.5" />
        </button>
        <div className="flex shrink-0 items-center rounded border border-line bg-void p-0.5">
          <button
            type="button"
            title="Desktop 1440px"
            aria-label="Desktop viewport (1440px)"
            onClick={() => setPreviewDevice("desktop")}
            className={cn("grid size-6 place-items-center rounded", previewDevice === "desktop" ? "bg-raised text-ink" : "text-dim")}
          >
            <Monitor className="size-3.5" />
          </button>
          <button
            type="button"
            title="Tablet 768px"
            aria-label="Tablet viewport (768px)"
            onClick={() => setPreviewDevice("tablet")}
            className={cn("grid size-6 place-items-center rounded", previewDevice === "tablet" ? "bg-raised text-ink" : "text-dim")}
          >
            <Tablet className="size-3.5" />
          </button>
          <button
            type="button"
            title="Mobile 390px"
            aria-label="Mobile viewport (390px)"
            onClick={() => setPreviewDevice("mobile")}
            className={cn("grid size-6 place-items-center rounded", previewDevice === "mobile" ? "bg-raised text-ink" : "text-dim")}
          >
            <Smartphone className="size-3.5" />
          </button>
        </div>
        {previewUrl ? (
          <a
            href={previewUrl}
            target="_blank"
            rel="noreferrer"
            aria-label="Open preview in external browser"
            className="grid size-7 shrink-0 place-items-center rounded border border-line bg-void text-mist hover:text-ink"
          >
            <ExternalLink className="size-3.5" />
          </a>
        ) : null}
      </div>

      {/* Inspector Switcher Bar */}
      <div className="flex shrink-0 items-center justify-between border-b border-line bg-panel px-2 py-1">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setInspectorTab("viewport")}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium",
              inspectorTab === "viewport" ? "bg-raised text-ink" : "text-mist hover:text-ink",
            )}
          >
            <Globe className="size-3 text-accent" />
            Viewport ({DEVICE_WIDTHS[previewDevice]}px)
          </button>
          <button
            type="button"
            onClick={() => setInspectorTab("console")}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium",
              inspectorTab === "console" ? "bg-raised text-ink" : "text-mist hover:text-ink",
            )}
          >
            <TerminalIcon className="size-3" />
            Console ({consoleEntries.length})
            {errorCount > 0 ? <span className="rounded bg-danger/20 px-1 text-[10px] text-danger">{errorCount}</span> : null}
          </button>
          <button
            type="button"
            onClick={() => setInspectorTab("network")}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium",
              inspectorTab === "network" ? "bg-raised text-ink" : "text-mist hover:text-ink",
            )}
          >
            <Network className="size-3" />
            Network ({networkEntries.length})
            {failedNetCount > 0 ? <span className="rounded bg-danger/20 px-1 text-[10px] text-danger">{failedNetCount}</span> : null}
          </button>
        </div>

        <div className="flex items-center gap-1.5 font-mono text-[10px] text-dim">
          {isElectronPreviewActive ? (
            <span className="rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-accent">
              WebContentsView (isolated)
            </span>
          ) : null}
          {inspectorTab !== "viewport" ? (
            <button
              type="button"
              onClick={() => {
                if (inspectorTab === "console") setConsoleEntries([]);
                else setNetworkEntries([]);
              }}
              className="grid size-6 place-items-center rounded text-dim hover:bg-raised hover:text-ink"
              title="Clear inspector logs"
            >
              <Trash2 className="size-3" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Browser QA Report Summary */}
      {browserQaReport || browserQaError ? (
        <div className="shrink-0 space-y-1.5 border-b border-line bg-panel/70 px-2.5 py-2 text-[11px]">
          {browserQaError ? (
            <div className="rounded border border-danger/40 bg-danger/10 px-2 py-1 text-danger">
              {browserQaError}
            </div>
          ) : null}
          {browserQaReport ? (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  className={cn(
                    "rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase",
                    browserQaReport.passed
                      ? "border-ok/40 bg-ok/10 text-ok"
                      : "border-danger/40 bg-danger/10 text-danger",
                  )}
                >
                  QA {browserQaReport.passed ? "PASSED" : "ISSUES"} · {browserQaReport.durationMs}ms
                </span>
                <span className="font-mono text-[10px] text-mist">
                  Console {browserQaReport.consoleErrors.length} · Errors {browserQaReport.pageErrors.length} · Net{" "}
                  {browserQaReport.failedRequests.length}
                </span>
              </div>
              <div className="flex flex-wrap gap-2 font-mono text-[10px] text-dim">
                <span>Desktop overflow: {browserQaReport.desktop.hasHorizontalOverflow ? "YES" : "NO"}</span>
                <span>
                  Mobile overflow:{" "}
                  {browserQaReport.mobile ? (browserQaReport.mobile.hasHorizontalOverflow ? "YES" : "NO") : "N/A"}
                </span>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Main Viewport / Console / Network Inspector Body */}
      {inspectorTab === "console" ? (
        <div className="custom-scroll min-h-0 flex-1 space-y-1 overflow-y-auto bg-void p-2.5 font-mono text-[11px]">
          {consoleEntries.length === 0 ? (
            <p className="text-dim">No console events captured from the preview session yet.</p>
          ) : (
            consoleEntries.map((c) => (
              <div
                key={c.id}
                className={cn(
                  "rounded border px-2 py-1",
                  c.level === "error"
                    ? "border-danger/30 bg-danger/10 text-danger"
                    : c.level === "warning"
                      ? "border-warn/30 bg-warn/10 text-warn"
                      : "border-line bg-panel text-ink",
                )}
              >
                <div className="flex items-center justify-between gap-2 text-[10px] text-dim">
                  <span className="uppercase">{c.level}</span>
                  <span>
                    {c.sourceId}
                    {c.line ? `:${c.line}` : ""}
                  </span>
                </div>
                <div className="mt-0.5 break-all whitespace-pre-wrap">{c.message}</div>
              </div>
            ))
          )}
        </div>
      ) : inspectorTab === "network" ? (
        <div className="custom-scroll min-h-0 flex-1 space-y-1 overflow-y-auto bg-void p-2.5 font-mono text-[11px]">
          {networkEntries.length === 0 ? (
            <p className="text-dim">No network requests captured from the preview session yet.</p>
          ) : (
            networkEntries.map((n) => (
              <div
                key={n.id}
                className={cn(
                  "flex items-center justify-between gap-2 rounded border px-2 py-1",
                  n.ok ? "border-line bg-panel text-ink" : "border-danger/30 bg-danger/10 text-danger",
                )}
              >
                <span className="min-w-0 flex-1 truncate">
                  <span className="mr-1.5 text-accent">{n.method}</span>
                  {n.url}
                </span>
                <span className="shrink-0 text-[10px]">
                  {n.statusCode > 0 ? `HTTP ${n.statusCode}` : n.error || "FAILED"}
                </span>
              </div>
            ))
          )}
        </div>
      ) : (
        <div ref={hostRef} className="flex min-h-0 flex-1 items-stretch justify-center overflow-auto bg-void p-2.5">
          {isElectronPreviewActive ? (
            <div
              className="flex h-full w-full items-center justify-center rounded-lg border border-dashed border-line bg-panel/40 text-center text-xs text-mist"
              style={{ maxWidth: `${DEVICE_WIDTHS[previewDevice]}px` }}
            >
              {shouldNativeViewBeVisible
                ? "Isolated WebContentsView active"
                : "Native preview hidden while overlay or modal is open"}
            </div>
          ) : previewUrl ? (
            <div
              className="h-full w-full overflow-hidden rounded-lg border border-line bg-white transition-all"
              style={{ maxWidth: `${DEVICE_WIDTHS[previewDevice]}px` }}
            >
              <iframe
                key={`${frameKey}-${previewUrl}`}
                src={previewUrl}
                title="THRYVEXA Live Preview"
                sandbox="allow-scripts allow-forms allow-same-origin"
                className="h-full w-full border-0"
              />
            </div>
          ) : bridgedSrcDoc ? (
            <div
              className="h-full w-full overflow-hidden rounded-lg border border-line bg-white transition-all"
              style={{ maxWidth: `${DEVICE_WIDTHS[previewDevice]}px` }}
            >
              <iframe
                key={`srcdoc-${frameKey}`}
                srcDoc={bridgedSrcDoc}
                title={previewTitle}
                sandbox="allow-scripts allow-forms"
                className="h-full w-full border-0"
              />
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center p-6 text-center">
              <Globe className="size-8 text-dim" />
              <p className="mt-2 text-xs font-medium text-ink">Embedded Browser &amp; Live Preview</p>
              <p className="mt-1 max-w-xs text-[11px] text-mist">
                Enter a local or HTTPS URL above (for example <code>http://127.0.0.1:8080</code>) or generate HTML to inspect console logs, network requests, and responsive viewports.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

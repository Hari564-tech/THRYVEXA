import { Check, Code, Copy, Download, Eye, Monitor, Smartphone, X } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useTYC } from "@/lib/store";
import { cn } from "@/lib/utils";

export function WebsitePreview() {
  const open = useTYC((s) => s.previewOpen);
  const html = useTYC((s) => s.previewHtml);
  const title = useTYC((s) => s.previewTitle);
  const setPreview = useTYC((s) => s.setPreview);

  const [tab, setTab] = useState<"preview" | "code">("preview");
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [copied, setCopied] = useState(false);

  const srcDoc = useMemo(() => html ?? "", [html]);

  if (!open || !html) return null;

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(html);
      setCopied(true);
      toast.success("Code copied to clipboard");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Failed to copy code");
    }
  };

  const download = () => {
    const blob = new Blob([html], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/\s+/g, "-").toLowerCase() || "site"}.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <aside className="flex h-full min-h-0 w-full shrink-0 flex-col border-l border-line bg-panel md:w-[44%] xl:w-[min(36vw,440px)] 2xl:w-[500px]">
      <div className="flex h-12 items-center justify-between gap-2 border-b border-line px-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div className="min-w-0 max-w-[140px] truncate text-sm font-semibold">{title}</div>
          <div className="flex items-center rounded-lg bg-void p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setTab("preview")}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors",
                tab === "preview" ? "bg-raised text-ink" : "text-mist hover:text-ink",
              )}
            >
              <Eye className="size-3.5" />
              Preview
            </button>
            <button
              type="button"
              onClick={() => setTab("code")}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors",
                tab === "code" ? "bg-raised text-ink" : "text-mist hover:text-ink",
              )}
            >
              <Code className="size-3.5" />
              Code
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {tab === "preview" ? (
            <>
              <button
                type="button"
                aria-label="Desktop preview"
                onClick={() => setDevice("desktop")}
                className={cn(
                  "grid size-8 place-items-center rounded-md transition-colors",
                  device === "desktop" ? "bg-raised text-ink" : "text-mist hover:bg-raised",
                )}
                title="Desktop view"
              >
                <Monitor className="size-4" />
              </button>
              <button
                type="button"
                aria-label="Mobile preview"
                onClick={() => setDevice("mobile")}
                className={cn(
                  "grid size-8 place-items-center rounded-md transition-colors",
                  device === "mobile" ? "bg-raised text-ink" : "text-mist hover:bg-raised",
                )}
                title="Mobile view"
              >
                <Smartphone className="size-4" />
              </button>
            </>
          ) : (
            <button
              type="button"
              aria-label="Copy code"
              onClick={copyCode}
              className="flex items-center gap-1.5 h-8 rounded-md bg-raised px-2.5 text-xs font-medium text-ink hover:bg-hover transition-colors"
              title="Copy source code"
            >
              {copied ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
              {copied ? "Copied" : "Copy Code"}
            </button>
          )}

          <button
            type="button"
            aria-label="Download HTML"
            onClick={download}
            className="grid size-8 place-items-center rounded-md text-mist hover:bg-raised hover:text-ink transition-colors"
            title="Download HTML file"
          >
            <Download className="size-4" />
          </button>
          <button
            type="button"
            aria-label="Close preview"
            onClick={() => setPreview(null)}
            className="grid size-8 place-items-center rounded-md text-mist hover:bg-raised hover:text-ink transition-colors"
            title="Close"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 items-stretch justify-center bg-void p-3">
        {tab === "preview" ? (
          <div
            className={cn(
              "h-full overflow-hidden rounded-xl border border-line bg-white shadow-lg transition-all duration-200",
              device === "mobile" ? "w-[min(100%,390px)]" : "w-full",
            )}
          >
            <iframe
              key={srcDoc}
              title={title}
              srcDoc={srcDoc}
              sandbox="allow-scripts allow-forms allow-modals allow-popups"
              className="h-full w-full border-0 bg-white"
            />
          </div>
        ) : (
          <div className="h-full w-full overflow-hidden rounded-xl border border-line bg-panel flex flex-col">
            <div className="flex items-center justify-between border-b border-line px-4 py-2 bg-raised/50 text-xs text-mist font-mono">
              <span>index.html ({Math.ceil(html.length / 1024)} KB)</span>
              <span>HTML5 / CSS3</span>
            </div>
            <div className="custom-scroll flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed text-ink select-text">
              <pre className="whitespace-pre-wrap break-all">
                <code>{html}</code>
              </pre>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}


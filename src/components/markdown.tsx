import { useState } from "react";
import { Check, Copy, FileInput } from "lucide-react";
import { toast } from "sonner";
import { useIdeStore } from "@/lib/ide-store";

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  const [applied, setApplied] = useState(false);

  const [rawLang, explicitPath] = lang.includes(":") ? lang.split(":", 2) : [lang, ""];
  const displayLang = rawLang.trim() || "code";

  const applyToEditor = async () => {
    const store = useIdeStore.getState();
    const targetPath = explicitPath.trim() || store.activeTabPath;
    if (!targetPath) {
      toast.info("Open a file tab in the editor first to apply this code block.");
      return;
    }
    if (explicitPath.trim() && store.activeTabPath !== targetPath) {
      await store.openFile(targetPath);
    }
    useIdeStore.getState().updateTabContent(targetPath, code);
    setApplied(true);
    toast.success(`Staged changes in ${targetPath} buffer (use Ctrl+S to save cleanly)`);
    setTimeout(() => setApplied(false), 1800);
  };

  return (
    <div className="group relative my-3 overflow-hidden rounded-xl border border-line bg-void">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-1.5">
        <span className="truncate font-mono text-xs text-mist uppercase">
          {displayLang}
          {explicitPath.trim() ? ` · ${explicitPath.trim()}` : ""}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-mist hover:bg-raised hover:text-ink"
            onClick={() => void applyToEditor()}
            title="Apply snippet to Monaco Editor buffer (staged unsaved for review)"
          >
            {applied ? <Check className="size-3 text-ok" /> : <FileInput className="size-3 text-accent" />}
            <span>{applied ? "Staged" : "Apply"}</span>
          </button>
          <button
            type="button"
            className="inline-flex size-7 items-center justify-center rounded-md text-mist hover:bg-raised hover:text-ink"
            onClick={async () => {
              await navigator.clipboard.writeText(code);
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            }}
            aria-label="Copy code"
          >
            {copied ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />}
          </button>
        </div>
      </div>
      <pre className="custom-scroll overflow-x-auto p-3 font-mono text-xs leading-relaxed text-ink">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function inlineFormat(text: string) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\))/g);
  return parts.map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code key={i} className="rounded-md bg-raised px-1.5 py-0.5 font-mono text-xs">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={i} className="font-medium">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("*") && part.endsWith("*")) {
      return <em key={i}>{part.slice(1, -1)}</em>;
    }
    const img = part.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (img) {
      return (
        <img
          key={i}
          src={img[2]}
          alt={img[1]}
          className="my-3 max-h-80 w-full rounded-xl object-cover outline outline-1 -outline-offset-1 outline-white/10"
        />
      );
    }
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link) {
      return (
        <a key={i} href={link[2]} className="underline underline-offset-2" target="_blank" rel="noreferrer">
          {link[1]}
        </a>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

export function Markdown({ content, caret }: { content: string; caret?: boolean }) {
  const blocks = content.split(/```/);
  return (
    <div className={caret ? "stream-caret space-y-2 text-[15px] leading-relaxed" : "space-y-2 text-[15px] leading-relaxed"}>
      {blocks.map((block, i) => {
        if (i % 2 === 1) {
          const nl = block.indexOf("\n");
          const lang = nl === -1 ? "" : block.slice(0, nl).trim();
          const code = nl === -1 ? block : block.slice(nl + 1).replace(/\n$/, "");
          return <CodeBlock key={i} lang={lang} code={code} />;
        }
        return block.split("\n").map((line, j) => {
          const key = `${i}-${j}`;
          if (!line.trim()) return <div key={key} className="h-2" />;
          if (line.startsWith("### "))
            return (
              <h4 key={key} className="pt-2 text-[15px] font-semibold">
                {inlineFormat(line.slice(4))}
              </h4>
            );
          if (line.startsWith("## "))
            return (
              <h3 key={key} className="pt-2 text-base font-semibold">
                {inlineFormat(line.slice(3))}
              </h3>
            );
          if (line.startsWith("# "))
            return (
              <h2 key={key} className="pt-1 text-lg font-semibold">
                {inlineFormat(line.slice(2))}
              </h2>
            );
          if (/^\|.+\|$/.test(line)) {
            const cells = line.split("|").slice(1, -1);
            if (cells.every((c) => /^[\s:-]+$/.test(c))) return null;
            return (
              <div key={key} className="grid grid-cols-[repeat(auto-fit,minmax(0,1fr))] gap-2 text-sm">
                {cells.map((c, ci) => (
                  <div key={ci} className="rounded-md bg-raised px-2 py-1">
                    {inlineFormat(c.trim())}
                  </div>
                ))}
              </div>
            );
          }
          if (/^[-*]\s+/.test(line))
            return (
              <div key={key} className="flex gap-2 pl-1">
                <span className="mt-2 size-1 shrink-0 rounded-full bg-mist" />
                <div>{inlineFormat(line.replace(/^[-*]\s+/, ""))}</div>
              </div>
            );
          if (/^\d+\.\s+/.test(line))
            return (
              <div key={key} className="flex gap-2 pl-1">
                <span className="mt-0.5 font-mono text-xs text-mist">{line.match(/^\d+/)?.[0]}</span>
                <div>{inlineFormat(line.replace(/^\d+\.\s+/, ""))}</div>
              </div>
            );
          return <p key={key}>{inlineFormat(line)}</p>;
        });
      })}
    </div>
  );
}

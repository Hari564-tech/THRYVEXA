const FENCE_RE = /```(?:html|htm|HTML)\s*\r?\n([\s\S]*?)```/;
const DOC_RE = /(<!DOCTYPE html[\s\S]*<\/html>)/i;
const HTML_RE = /(<html[\s\S]*<\/html>)/i;
const FENCE_START_RE = /```(?:html|htm|HTML)\b/;

export function extractHtml(markdown: string): string | null {
  if (!markdown) return null;
  const fence = markdown.match(FENCE_RE);
  if (fence?.[1]) {
    const raw = fence[1].trim();
    if (looksLikeMarkup(raw)) return normalizeHtml(raw);
  }
  const doc = markdown.match(DOC_RE) ?? markdown.match(HTML_RE);
  if (doc?.[1]) return normalizeHtml(doc[1].trim());
  return null;
}

function looksLikeMarkup(raw: string) {
  return (
    /<!DOCTYPE html/i.test(raw) ||
    /<html[\s>]/i.test(raw) ||
    /<(body|div|section|main|header|style)[\s>]/i.test(raw)
  );
}

export function normalizeHtml(html: string): string {
  if (/<html/i.test(html)) {
    if (!/<!DOCTYPE/i.test(html)) return `<!DOCTYPE html>\n${html}`;
    return html;
  }
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>TYC Site</title>
</head>
<body>
${html}
</body>
</html>`;
}

export function siteTitleFrom(html: string, fallback: string) {
  const t = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const name = t?.[1]?.trim();
  if (name && name.toLowerCase() !== "tyc site") return name;
  const h1 = html.match(/<h1[^>]*>([^<]+)<\/h1>/i);
  if (h1?.[1]?.trim()) return h1[1].trim().replace(/<[^>]+>/g, "");
  const clean = fallback.replace(/\s+/g, " ").trim();
  return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean || "Untitled site";
}

export function wantsWebsite(text: string) {
  return (
    /\b(build|make|create|generate|design|code)\b.*\b(web\s?site|landing page|homepage|web page|webpage|microsite)\b/i.test(
      text,
    ) || /\b(website|landing page)\b.*\b(for|about)\b/i.test(text)
  );
}

export function stripSiteFence(markdown: string): {
  text: string;
  building: boolean;
  complete: boolean;
} {
  const start = markdown.search(FENCE_START_RE);
  if (start === -1) {
    const html = extractHtml(markdown);
    return { text: markdown, building: false, complete: Boolean(html) };
  }
  const rest = markdown.slice(start);
  const closed = FENCE_RE.test(rest);
  return {
    text: markdown.slice(0, start).trim(),
    building: !closed,
    complete: closed,
  };
}

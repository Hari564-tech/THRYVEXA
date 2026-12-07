import dns from "node:dns/promises";
import { existsSync, readdirSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { redactSecrets } from "../security/redact.ts";

export class BrowserQaSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserQaSecurityError";
  }
}

export class BrowserQaInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserQaInputError";
  }
}

export class BrowserQaEnvironmentError extends Error {
  readonly code = "BROWSER_MISSING";
  constructor(message: string) {
    super(message);
    this.name = "BrowserQaEnvironmentError";
  }
}

export interface BrowserQaViewportMetrics {
  width: number;
  height: number;
  scrollWidth: number;
  clientWidth: number;
  hasHorizontalOverflow: boolean;
  screenshotDataUrl?: string;
}

export interface BrowserQaAccessibilityMetrics {
  imagesMissingAlt: number;
  unlabeledControls: number;
  hasMainLandmark: boolean;
  headingCount: number;
  interactiveCount: number;
}

export interface BrowserQaFailedRequest {
  url: string;
  method: string;
  status?: number;
  reason: string;
}

export interface BrowserQaReport {
  ok: boolean;
  passed: boolean;
  mode: "url" | "srcdoc";
  target: string;
  title: string;
  durationMs: number;
  visibleTextLength: number;
  visibleTextSample: string;
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: BrowserQaFailedRequest[];
  desktop: BrowserQaViewportMetrics;
  mobile: BrowserQaViewportMetrics | null;
  accessibility: BrowserQaAccessibilityMetrics;
  summary: string;
}

export interface RunBrowserQaOptions {
  url?: string;
  srcDoc?: string;
  originHint?: string;
  timeoutMs?: number;
  captureScreenshots?: boolean;
  checkViewports?: boolean;
}

const MAX_SRCDOC_BYTES = 512_000;
const BLOCKED_PORTS = new Set([21, 22, 23, 25, 110, 143, 445, 3306, 5432, 6379, 9200, 27017]);
const METADATA_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "metadata"]);

function stripBrackets(hostname: string): string {
  return hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
}

export function isLoopbackHostname(hostname: string): boolean {
  const clean = stripBrackets(hostname);
  return clean === "localhost" || clean === "127.0.0.1" || clean === "::1";
}

export function isPrivateOrMetadataIp(rawIp: string): boolean {
  const ip = stripBrackets(rawIp);
  if (!ip) return true;

  const v4Match = ip.match(/^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i);
  if (v4Match) {
    const a = Number(v4Match[1]);
    const b = Number(v4Match[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd")) return true;
  return false;
}

export async function validateBrowserQaTarget(options: {
  url?: string;
  srcDoc?: string;
  originHint?: string;
}): Promise<{ mode: "url"; url: string } | { mode: "srcdoc"; srcDoc: string }> {
  const rawSrcDoc = options.srcDoc;
  if (typeof rawSrcDoc === "string" && rawSrcDoc.trim().length > 0) {
    if (rawSrcDoc.length > MAX_SRCDOC_BYTES) {
      throw new BrowserQaInputError("Preview HTML payload exceeds the 500 KB QA size limit.");
    }
    return { mode: "srcdoc", srcDoc: rawSrcDoc };
  }

  const rawUrl = options.url?.trim() ?? "";
  if (!rawUrl) {
    throw new BrowserQaInputError("Provide a preview URL or active HTML document before running Browser QA.");
  }

  let candidate = rawUrl;
  if (candidate.startsWith("/")) {
    if (!options.originHint) {
      throw new BrowserQaInputError("Relative preview URLs require an active server origin.");
    }
    candidate = new URL(candidate, options.originHint).toString();
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new BrowserQaInputError("Invalid preview URL format.");
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    throw new BrowserQaSecurityError(`Blocked unsupported preview scheme "${protocol}". Only http/https are allowed.`);
  }

  const cleanHost = stripBrackets(parsed.hostname);
  if (!cleanHost || cleanHost === "0.0.0.0" || METADATA_HOSTS.has(cleanHost)) {
    throw new BrowserQaSecurityError(`Blocked restricted host "${parsed.hostname}".`);
  }

  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535 || BLOCKED_PORTS.has(portNum)) {
      throw new BrowserQaSecurityError(`Blocked preview port "${parsed.port}".`);
    }
  }

  const loopback = isLoopbackHostname(cleanHost);
  if (protocol === "http:" && !loopback) {
    throw new BrowserQaSecurityError(
      "Plaintext http:// preview QA is restricted to loopback servers (localhost / 127.0.0.1).",
    );
  }

  if (!loopback) {
    if (net.isIP(cleanHost) && isPrivateOrMetadataIp(cleanHost)) {
      throw new BrowserQaSecurityError(`Blocked private or link-local IP "${cleanHost}".`);
    }
    if (!net.isIP(cleanHost)) {
      try {
        const records = await dns.lookup(cleanHost, { all: true });
        if (records.some((r) => isPrivateOrMetadataIp(r.address))) {
          throw new BrowserQaSecurityError(`Host "${cleanHost}" resolved to a private or metadata IP address.`);
        }
      } catch (err) {
        if (err instanceof BrowserQaSecurityError) throw err;
        // Let navigation fail naturally if DNS cannot resolve offline.
      }
    }
  }

  return { mode: "url", url: parsed.toString() };
}

export function isAllowedSubresourceUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed === "about:blank" || trimmed.startsWith("data:") || trimmed.startsWith("blob:")) {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") return false;

  const cleanHost = stripBrackets(parsed.hostname);
  if (!cleanHost || cleanHost === "0.0.0.0" || METADATA_HOSTS.has(cleanHost)) return false;

  if (isLoopbackHostname(cleanHost)) {
    const portNum = parsed.port ? Number(parsed.port) : protocol === "https:" ? 443 : 80;
    return !BLOCKED_PORTS.has(portNum);
  }

  if (net.isIP(cleanHost) && isPrivateOrMetadataIp(cleanHost)) {
    return false;
  }
  return protocol === "https:";
}

async function captureViewportAudit(
  page: import("playwright").Page,
  width: number,
  height: number,
  captureScreenshots: boolean,
): Promise<{
  metrics: BrowserQaViewportMetrics;
  visibleTextLength: number;
  visibleTextSample: string;
  accessibility: BrowserQaAccessibilityMetrics;
}> {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(160);

  const inspected = await page.evaluate(() => {
    const docEl = document.documentElement;
    const body = document.body;
    const scrollWidth = Math.max(docEl?.scrollWidth ?? 0, body?.scrollWidth ?? 0);
    const clientWidth = docEl?.clientWidth || window.innerWidth;
    const text = (body?.innerText ?? "").replace(/\s+/g, " ").trim();

    const imgs = Array.from(document.querySelectorAll("img"));
    const imagesMissingAlt = imgs.filter((img) => !img.hasAttribute("alt") || !img.getAttribute("alt")?.trim()).length;

    const interactive = Array.from(
      document.querySelectorAll("button, a[href], input, select, textarea, [role='button']"),
    );
    let unlabeledControls = 0;
    for (const el of interactive) {
      const aria = el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.getAttribute("title");
      const content = (el as HTMLElement).innerText?.trim() || (el as HTMLInputElement).placeholder?.trim();
      const value = (el as HTMLInputElement).value?.trim();
      if (!aria && !content && !value) unlabeledControls += 1;
    }

    return {
      scrollWidth,
      clientWidth,
      visibleTextLength: text.length,
      visibleTextSample: text.slice(0, 260),
      imagesMissingAlt,
      unlabeledControls,
      hasMainLandmark: Boolean(document.querySelector("main, [role='main']")),
      headingCount: document.querySelectorAll("h1, h2, h3").length,
      interactiveCount: interactive.length,
    };
  });

  let screenshotDataUrl: string | undefined;
  if (captureScreenshots) {
    const buf = await page.screenshot({ type: "jpeg", quality: 68, fullPage: false });
    screenshotDataUrl = `data:image/jpeg;base64,${buf.toString("base64")}`;
  }

  return {
    metrics: {
      width,
      height,
      scrollWidth: inspected.scrollWidth,
      clientWidth: inspected.clientWidth,
      hasHorizontalOverflow: inspected.scrollWidth > inspected.clientWidth + 2,
      screenshotDataUrl,
    },
    visibleTextLength: inspected.visibleTextLength,
    visibleTextSample: redactSecrets(inspected.visibleTextSample),
    accessibility: {
      imagesMissingAlt: inspected.imagesMissingAlt,
      unlabeledControls: inspected.unlabeledControls,
      hasMainLandmark: inspected.hasMainLandmark,
      headingCount: inspected.headingCount,
      interactiveCount: inspected.interactiveCount,
    },
  };
}

function findPackagedPlaywrightBrowser(): string | null {
  const roots: string[] = [];
  if (process.resourcesPath) {
    roots.push(join(process.resourcesPath, "playwright-browsers"));
  }
  if (process.env.PLAYWRIGHT_BROWSERS_PATH?.trim() && process.env.PLAYWRIGHT_BROWSERS_PATH !== "0") {
    roots.push(process.env.PLAYWRIGHT_BROWSERS_PATH.trim());
  }

  for (const root of roots) {
    if (!existsSync(root)) continue;
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const base = join(root, entry.name);
        const candidates =
          process.platform === "win32"
            ? [
                join(base, "chrome-win64", "chrome.exe"),
                join(base, "chrome-win", "chrome.exe"),
                join(base, "chrome-headless-shell-win64", "chrome-headless-shell.exe"),
              ]
            : process.platform === "darwin"
              ? [
                  join(base, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
                  join(base, "chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"),
                ]
              : [
                  join(base, "chrome-linux", "chrome"),
                  join(base, "chrome-linux64", "chrome"),
                  join(base, "chrome-headless-shell-linux64", "chrome-headless-shell"),
                ];
        for (const c of candidates) {
          if (existsSync(c)) return c;
        }
      }
    } catch {
      /* ignore inaccessible browser folder */
    }
  }
  return null;
}

function findSystemChromiumExecutable(): string | null {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const local = process.env.LOCALAPPDATA || "";
    candidates.push(
      join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      ...(local ? [join(local, "Google", "Chrome", "Application", "chrome.exe"), join(local, "Microsoft", "Edge", "Application", "msedge.exe")] : []),
      join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium",
      "/usr/bin/microsoft-edge",
    );
  }

  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

async function loadPlaywrightChromium() {
  try {
    const pw = await import("playwright");
    return pw.chromium;
  } catch {
    try {
      const pwCore = await import("playwright-core");
      return pwCore.chromium;
    } catch {
      return null;
    }
  }
}

export async function resolveChromiumExecutable(): Promise<{
  executablePath: string | null;
  source: "env" | "packaged" | "playwright" | "system" | "missing";
}> {
  for (const envVar of [
    process.env.THRYVEXA_BROWSER_PATH,
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    process.env.CHROME_PATH,
  ]) {
    const clean = envVar?.trim();
    if (clean && existsSync(clean)) {
      return { executablePath: clean, source: "env" };
    }
  }

  const packaged = findPackagedPlaywrightBrowser();
  if (packaged) {
    return { executablePath: packaged, source: "packaged" };
  }

  try {
    const chromium = await loadPlaywrightChromium();
    const pwPath = chromium?.executablePath();
    if (pwPath && existsSync(pwPath)) {
      return { executablePath: pwPath, source: "playwright" };
    }
  } catch {
    /* ignore missing playwright cache */
  }

  const sysPath = findSystemChromiumExecutable();
  if (sysPath) {
    return { executablePath: sysPath, source: "system" };
  }

  return { executablePath: null, source: "missing" };
}

export async function getBrowserQaCapabilities() {
  const resolved = await resolveChromiumExecutable();
  return {
    available: Boolean(resolved.executablePath),
    source: resolved.source,
    executablePath: resolved.executablePath,
  };
}

export async function runBrowserQa(options: RunBrowserQaOptions): Promise<BrowserQaReport> {
  const startedAt = Date.now();
  const target = await validateBrowserQaTarget(options);
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 20_000, 3_000), 45_000);
  const captureScreenshots = options.captureScreenshots !== false;
  const checkViewports = options.checkViewports !== false;

  const chromium = await loadPlaywrightChromium();
  if (!chromium) {
    throw new BrowserQaEnvironmentError(
      "Playwright runtime library is unavailable in this desktop build. Reinstall THRYVEXA or check playwright-core packaging.",
    );
  }
  const resolvedBrowser = await resolveChromiumExecutable();
  if (!resolvedBrowser.executablePath) {
    throw new BrowserQaEnvironmentError(
      "Playwright Chromium browser binary was not found (and no system Chrome/Edge was detected). Install Chromium with `npx playwright install chromium` or install Microsoft Edge / Google Chrome.",
    );
  }

  let browser: import("playwright").Browser;
  try {
    browser = await chromium.launch({
      executablePath: resolvedBrowser.executablePath,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to launch browser executable.";
    if (/executable doesn't exist|spawn|enoent/i.test(msg)) {
      throw new BrowserQaEnvironmentError(
        `Unable to launch Chromium at ${resolvedBrowser.executablePath}. Run \`npx playwright install chromium\` or set THRYVEXA_BROWSER_PATH.`,
      );
    }
    throw err;
  }

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: BrowserQaFailedRequest[] = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.route("**/*", async (route) => {
      const reqUrl = route.request().url();
      if (!isAllowedSubresourceUrl(reqUrl)) {
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    });

    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);

    page.on("console", (msg) => {
      if (msg.type() === "error" && consoleErrors.length < 40) {
        consoleErrors.push(redactSecrets(msg.text()));
      }
    });
    page.on("pageerror", (err) => {
      if (pageErrors.length < 40) {
        pageErrors.push(redactSecrets(err.message));
      }
    });
    page.on("requestfailed", (req) => {
      if (failedRequests.length < 40) {
        failedRequests.push({
          url: redactSecrets(req.url()),
          method: req.method(),
          reason: req.failure()?.errorText ?? "Request failed",
        });
      }
    });
    page.on("response", (res) => {
      const status = res.status();
      if (status >= 500 && failedRequests.length < 40) {
        failedRequests.push({
          url: redactSecrets(res.url()),
          method: res.request().method(),
          status,
          reason: `HTTP ${status}`,
        });
      }
    });

    if (target.mode === "srcdoc") {
      await page.setContent(target.srcDoc, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    } else {
      await page.goto(target.url, { waitUntil: "load", timeout: timeoutMs });
    }

    await page.waitForTimeout(250);
    const title = redactSecrets((await page.title().catch(() => "")) || "Untitled Preview");

    const desktopAudit = await captureViewportAudit(page, 1280, 800, captureScreenshots);
    const mobileAudit = checkViewports
      ? await captureViewportAudit(page, 390, 844, captureScreenshots)
      : null;

    const passed =
      consoleErrors.length === 0 &&
      pageErrors.length === 0 &&
      failedRequests.length === 0 &&
      desktopAudit.visibleTextLength > 0 &&
      !desktopAudit.metrics.hasHorizontalOverflow &&
      !(mobileAudit?.metrics.hasHorizontalOverflow ?? false);

    const issues: string[] = [];
    if (desktopAudit.visibleTextLength === 0) issues.push("blank DOM");
    if (consoleErrors.length > 0) issues.push(`${consoleErrors.length} console errors`);
    if (pageErrors.length > 0) issues.push(`${pageErrors.length} page exceptions`);
    if (failedRequests.length > 0) issues.push(`${failedRequests.length} failed network requests`);
    if (desktopAudit.metrics.hasHorizontalOverflow) issues.push("desktop horizontal overflow");
    if (mobileAudit?.metrics.hasHorizontalOverflow) issues.push("mobile horizontal overflow");

    const summary = passed
      ? `Playwright QA passed (${desktopAudit.visibleTextLength} visible chars, desktop 1280x800 & mobile 390x844 clean).`
      : `Playwright QA detected issues: ${issues.join(", ")}.`;

    await context.close();

    return {
      ok: true,
      passed,
      mode: target.mode,
      target: target.mode === "url" ? target.url : `srcDoc (${target.srcDoc.length} chars)`,
      title,
      durationMs: Date.now() - startedAt,
      visibleTextLength: desktopAudit.visibleTextLength,
      visibleTextSample: desktopAudit.visibleTextSample,
      consoleErrors,
      pageErrors,
      failedRequests,
      desktop: desktopAudit.metrics,
      mobile: mobileAudit?.metrics ?? null,
      accessibility: desktopAudit.accessibility,
      summary,
    };
  } finally {
    await browser.close();
  }
}

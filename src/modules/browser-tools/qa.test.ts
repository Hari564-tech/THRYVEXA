import assert from "node:assert/strict";
import test from "node:test";
import {
  BrowserQaInputError,
  BrowserQaSecurityError,
  isAllowedSubresourceUrl,
  runBrowserQa,
  validateBrowserQaTarget,
} from "./qa.server.ts";

test("Browser QA target guard rejects SSRF metadata, private LAN IPs, non-HTTP schemes, and blocked ports", async () => {
  await assert.rejects(
    () => validateBrowserQaTarget({ url: "file:///etc/passwd" }),
    BrowserQaSecurityError,
  );
  await assert.rejects(
    () => validateBrowserQaTarget({ url: "http://169.254.169.254/latest/meta-data/" }),
    BrowserQaSecurityError,
  );
  await assert.rejects(
    () => validateBrowserQaTarget({ url: "https://10.0.0.15/internal" }),
    BrowserQaSecurityError,
  );
  await assert.rejects(
    () => validateBrowserQaTarget({ url: "http://example.com" }),
    BrowserQaSecurityError,
  );
  await assert.rejects(
    () => validateBrowserQaTarget({ url: "http://127.0.0.1:5432/" }),
    BrowserQaSecurityError,
  );
  await assert.rejects(
    () => validateBrowserQaTarget({ url: "" }),
    BrowserQaInputError,
  );

  const safeLoopback = await validateBrowserQaTarget({ url: "http://127.0.0.1:8081/login" });
  assert.equal(safeLoopback.mode, "url");
  assert.equal(isAllowedSubresourceUrl("http://169.254.169.254/latest"), false);
  assert.equal(isAllowedSubresourceUrl("file:///C:/Windows/win.ini"), false);
  assert.equal(isAllowedSubresourceUrl("http://127.0.0.1:8081/assets/app.js"), true);
});

test("Playwright Browser QA detects console errors, horizontal overflow, and passes clean responsive HTML", async () => {
  const clean = await runBrowserQa({
    srcDoc: `<!doctype html>
      <html>
        <head><title>NEXUS QA Clean</title><style>body{margin:0;font-family:sans-serif;}</style></head>
        <body>
          <main style="padding:16px;max-width:100%">
            <h1>NEXUS Preview Ready</h1>
            <button type="button">Launch</button>
          </main>
        </body>
      </html>`,
    captureScreenshots: true,
    checkViewports: true,
  });

  assert.equal(clean.ok, true);
  assert.equal(clean.passed, true);
  assert.equal(clean.consoleErrors.length, 0);
  assert.equal(clean.pageErrors.length, 0);
  assert.equal(clean.desktop.hasHorizontalOverflow, false);
  assert.equal(clean.mobile?.hasHorizontalOverflow, false);
  assert.equal(clean.accessibility.hasMainLandmark, true);
  assert.ok(clean.desktop.screenshotDataUrl?.startsWith("data:image/jpeg;base64,"));
  assert.ok(clean.mobile?.screenshotDataUrl?.startsWith("data:image/jpeg;base64,"));

  const broken = await runBrowserQa({
    srcDoc: `<!doctype html>
      <html>
        <head><title>Broken QA</title></head>
        <body>
          <div style="width:900px;height:40px;">Wide overflow container</div>
          <script>console.error("sk-or-v1-secret1234567890abcdef failed"); throw new Error("Boom runtime");</script>
        </body>
      </html>`,
    captureScreenshots: false,
    checkViewports: true,
  });

  assert.equal(broken.passed, false);
  assert.equal(broken.mobile?.hasHorizontalOverflow, true);
  assert.equal(broken.consoleErrors.length, 1);
  assert.ok(broken.consoleErrors[0]?.includes("[REDACTED_OPENROUTER_KEY]"));
  assert.equal(broken.pageErrors.length, 1);
});

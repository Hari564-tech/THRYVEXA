#!/usr/bin/env node
/**
 * Generate desktop icons (build/icon.png + build/icon-256.png + build/icon.ico)
 * featuring the crisp geometric emblem from the uploaded THRYVEXA Traya Yukti Core
 * logo (`public/thryvexa-logo.jpg`), falling back to `public/tyc-mark.png` if absent.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const ROOT = resolve(process.cwd());
const THRYVEXA_LOGO = join(ROOT, "public", "thryvexa-logo.jpg");
const FALLBACK_MARK = join(ROOT, "public", "tyc-mark.png");
const OUT_DIR = join(ROOT, "build");

function buildIcoFromPngs(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);

  const dirEntries = [];
  let offset = 6 + entries.length * 16;

  for (const { size, buffer } of entries) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(buffer.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += buffer.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.buffer)]);
}

async function main() {
  const hasThryvexa = existsSync(THRYVEXA_LOGO);
  const srcPath = hasThryvexa ? THRYVEXA_LOGO : FALLBACK_MARK;
  if (!existsSync(srcPath)) {
    throw new Error(`Missing brand logo asset at ${srcPath}`);
  }
  mkdirSync(OUT_DIR, { recursive: true });

  const mime = hasThryvexa ? "image/jpeg" : "image/png";
  const dataUrl = `data:${mime};base64,${readFileSync(srcPath).toString("base64")}`;

  const browser = await chromium.launch({ headless: true });
  try {
    const sizes = [16, 24, 32, 48, 64, 128, 256, 512];
    const pngs = new Map();

    // Crop cleanly onto ONLY the upper geometric metallic + electric-lime chevron emblem (masking out lower wordmark)
    const imgHtml = hasThryvexa
      ? `<div style="position:relative;width:100%;height:100%;overflow:hidden;border-radius:inherit;background:#000000;">
           <div style="position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;">
             <img src="${dataUrl}" style="position:absolute;left:50%;top:13%;width:210%;max-width:none;transform:translateX(-50%);display:block;clip-path:inset(4% 0 37% 0);" />
           </div>
         </div>`
      : `<img src="${dataUrl}" style="width:100%;height:100%;object-fit:contain;display:block;" />`;

    for (const size of sizes) {
      const page = await browser.newPage({
        viewport: { width: size, height: size },
        deviceScaleFactor: 1,
      });
      const radius = Math.max(2, Math.round(size * 0.2));
      const pad = hasThryvexa ? Math.max(1, Math.round(size * 0.04)) : Math.max(1, Math.round(size * 0.08));
      const borderWidth = size >= 64 ? Math.max(1, Math.round(size * 0.02)) : 0;
      await page.setContent(`
        <!doctype html>
        <html>
          <body style="margin:0;padding:0;background:transparent;width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;">
            <div style="width:${size}px;height:${size}px;border-radius:${radius}px;background:#000000;${borderWidth ? `border:${borderWidth}px solid rgba(184,255,0,0.28);` : ""}display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:${pad}px;overflow:hidden;">
              ${imgHtml}
            </div>
          </body>
        </html>
      `);
      const buf = await page.screenshot({ type: "png", omitBackground: true });
      pngs.set(size, buf);
      await page.close();
    }

    writeFileSync(join(OUT_DIR, "icon.png"), pngs.get(512));
    writeFileSync(join(OUT_DIR, "icon-256.png"), pngs.get(256));

    const icoSizes = [16, 24, 32, 48, 64, 128, 256];
    const icoBuffer = buildIcoFromPngs(
      icoSizes.map((size) => ({ size, buffer: pngs.get(size) })),
    );
    writeFileSync(join(OUT_DIR, "icon.ico"), icoBuffer);

    console.log(
      `[icons] Generated Thryvexa TYC icons: build/icon.png (${pngs.get(512).length} bytes), build/icon-256.png (${pngs.get(256).length} bytes), build/icon.ico (${icoBuffer.length} bytes)`,
    );
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("[icons] failed:", err);
  process.exit(1);
});

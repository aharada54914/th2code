// Run on macOS with Playwright Chromium installed. The packaged app needs no browser or icon tools.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const source = readFileSync("web-port/brand/icon.svg", "base64");
const sizes = [16, 32, 128, 256, 512];
const windows = [256, 128, 64, 48, 40, 32, 24, 20, 16];

function ico(images) {
  const table = Buffer.alloc(6 + 16 * windows.length);
  table.writeUInt16LE(1, 2);
  table.writeUInt16LE(windows.length, 4);
  let offset = table.length;
  const frames = windows.map((size, index) => {
    const frame = images.get(size);
    const entry = 6 + 16 * index;
    table[entry] = table[entry + 1] = size === 256 ? 0 : size;
    table.writeUInt16LE(1, entry + 4);
    table.writeUInt16LE(32, entry + 6);
    table.writeUInt32LE(frame.length, entry + 8);
    table.writeUInt32LE(offset, entry + 12);
    offset += frame.length;
    return frame;
  });
  return Buffer.concat([table, ...frames]);
}

const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
});
const temp = mkdtempSync(join(tmpdir(), "th2code-icon-"));
try {
  const page = await browser.newPage();
  await page.route("**/*", (route) => route.abort());
  const frames = await page.evaluate(
    async ({ source, lengths }) => {
      const img = new Image();
      img.src = "data:image/svg+xml;base64," + source;
      await img.decode();
      if (img.naturalWidth !== 1024 || img.naturalHeight !== 1024)
        throw Error("Expected 1024px SVG");
      return lengths.map((size) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, size, size);
        return [size, canvas.toDataURL("image/png").split(",")[1]];
      });
    },
    { source, lengths: [...new Set([...windows, ...sizes, ...sizes.map((s) => 2 * s)])] },
  );
  const images = new Map(frames.map(([size, png]) => [size, Buffer.from(png, "base64")]));
  const iconset = join(temp, "icon.iconset");
  mkdirSync(iconset);
  mkdirSync("build", { recursive: true });
  for (const size of sizes) {
    const stem = join(iconset, `icon_${size}x${size}`);
    writeFileSync(stem + ".png", images.get(size));
    writeFileSync(stem + "@2x.png", images.get(2 * size));
  }
  execFileSync("iconutil", ["-c", "icns", "-o", "build/icon.icns", iconset]);
  writeFileSync("build/icon.ico", ico(images));
  writeFileSync("build/icon.png", images.get(1024));
  // The default hicolor theme indexes 512x512/apps but not 1024x1024/apps.
  writeFileSync("build/icon-linux.png", images.get(512));
} finally {
  await browser.close();
  rmSync(temp, { recursive: true, force: true });
}

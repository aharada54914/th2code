import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const resource = (name) => readFileSync(new URL("../build/" + name, import.meta.url));

function checkPng(frame, size) {
  assert.equal(frame.toString("hex", 0, 8), "89504e470d0a1a0a");
  assert.equal(frame.readUInt32BE(16), size);
  assert.equal(frame.readUInt32BE(20), size);
  assert.equal(frame[25], 6, "RGBA");
}

test("macOS・Linux のアプリアイコンは実ファイルで、透過 PNG は 1024px", () => {
  const icon = resource("icon.icns");
  assert.equal(icon.toString("ascii", 0, 4), "icns");
  assert.equal(icon.readUInt32BE(4), icon.length);
  checkPng(resource("icon.png"), 1024);
});

test("Linux のランチャーは hicolor 対応の 512px アイコンと共通のデスクトップ ID を使う", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const { executableName, linux } = manifest.build;
  assert.equal(manifest.desktopName, `${executableName}.desktop`);
  assert.equal(linux.syncDesktopName, true);
  checkPng(readFileSync(new URL("../" + linux.icon, import.meta.url)), 512);
});

test("Windows のアイコンに 16〜256px の全解像度の透過画像を収録する", () => {
  const { win, nsis } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ).build;
  assert.equal(win.icon, "build/icon.ico");
  assert.equal(nsis.installerIcon, win.icon);
  assert.equal(nsis.uninstallerIcon, win.icon);
  assert.deepEqual(
    win.extraResources.filter(({ to }) => to === "icon.ico"),
    [{ from: win.icon, to: "icon.ico" }],
  );
  const icon = resource("icon.ico");
  assert.equal(icon.readUInt32LE(0), 0x10000);
  const sizes = [];
  for (let i = 0; i < icon.readUInt16LE(4); i++) {
    const entry = 6 + i * 16;
    const size = icon[entry] || 256;
    assert.equal(icon[entry + 1] || 256, size);
    assert.equal(icon.readUInt16LE(entry + 6), 32);
    const length = icon.readUInt32LE(entry + 8);
    const offset = icon.readUInt32LE(entry + 12);
    assert.ok(offset + length <= icon.length);
    checkPng(icon.subarray(offset, offset + length), size);
    sizes.push(size);
  }
  assert.deepEqual(
    sizes.sort((a, b) => a - b),
    [16, 20, 24, 32, 40, 48, 64, 128, 256],
  );
});

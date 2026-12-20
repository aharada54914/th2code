import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadMedia } from "../host/triage.ts";

test("selected media preserve bytes and enforce total size, count, and file type", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "資料 "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = ["資料.PDF", "動画.webm", "音声.wav", "画像.jpg"].map((name) => join(dir, name));
  await Promise.all(paths.map((p, i) => writeFile(p, Buffer.from([i]))));
  const media = await loadMedia(paths);
  assert.deepEqual(
    media.map((f) => f.mimeType),
    ["application/pdf", "video/webm", "audio/wav", "image/jpeg"],
  );
  assert.deepEqual(
    media.map((f) => f.data),
    ["AA==", "AQ==", "Ag==", "Aw=="],
  );
  await assert.rejects(loadMedia([]));
  await assert.rejects(loadMedia([...paths, paths[0]]));
  await assert.rejects(loadMedia([join(dir, "file.exe")]), /未対応/);
  if (process.platform !== "win32") {
    const link = join(dir, "link.png");
    await symlink(paths[0], link);
    await assert.rejects(loadMedia([link]), /未対応/);
  }
  await writeFile(paths[0], "");
  await assert.rejects(loadMedia(paths), /8 MiB/);
  await writeFile(paths[0], Buffer.alloc(8 * 1024 * 1024));
  assert.equal((await loadMedia([paths[0]])).length, 1);
  await assert.rejects(loadMedia(paths), /8 MiB/);
});

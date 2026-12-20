import assert from "node:assert/strict";
import fs, { mkdtemp, rm, writeFile, type FileHandle } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadMedia } from "../host/triage.ts";

for (const scenario of [
  "rename before open",
  "replace second during first read",
  "different handle",
  "link metadata",
  "changed on read",
  "short read",
  "read error",
  "normal",
  "size boundary",
]) {
  test("A10 attachment integrity: " + scenario, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "th2-attachment-"));
    const selected = join(dir, "selected.pdf"),
      other = join(dir, "other.pdf");
    const original = Buffer.from("synthetic-A");
    const limit = 8 * 1024 * 1024;
    const files: FileHandle[] = [];
    let replaced = false;
    const open = fs.open,
      lstat = fs.lstat;
    t.after(async () => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
      await rm(dir, { force: true, recursive: true });
    });
    await Promise.all([writeFile(selected, original), writeFile(other, "synthetic-B")]);
    // Substitute file-system responses at fixed boundaries, without timing races.
    t.mock.method(fs, "open", async (path: string, flags: string | number) => {
      if (scenario === "rename before open") await fs.rename(other, selected);
      const file = await open(scenario === "different handle" ? other : path, flags);
      files.push(file);
      const read = file.read.bind(file);
      t.mock.method(file, "read", async (bytes: Buffer) => {
        if (scenario === "replace second during first read" && path === selected) {
          const replacement = join(dir, "replacement.pdf");
          await writeFile(replacement, "synthetic-C");
          await fs.rename(replacement, other);
          replaced = true;
        }
        if (scenario === "read error") throw Error("synthetic read error");
        if (scenario === "changed on read") {
          await writeFile(selected, "synthetic-C");
          await fs.utimes(selected, 1, 1);
        }
        return read(scenario === "short read" ? bytes.subarray(0, 3) : bytes);
      });
      return file;
    });
    t.mock.method(fs, "lstat", async (path: string, options?: { bigint: true }) => {
      const stat = await lstat(path, options);
      if (scenario === "link metadata" && files.length) {
        stat.isFile = () => false;
        stat.isSymbolicLink = () => true;
      }
      return stat;
    });
    syncBuiltinESMExports();
    try {
      if (scenario === "normal") {
        assert.deepEqual(await loadMedia([selected]), [
          { mimeType: "application/pdf", data: original.toString("base64") },
        ]);
      } else if (scenario === "replace second during first read") {
        await assert.rejects(
          loadMedia([selected, other]).then((media) => {
            t.diagnostic(
              "second replacement bytes returned: " +
                (media[1].data === Buffer.from("synthetic-C").toString("base64")),
            );
          }),
          /読込中に資料が変化/,
        );
        assert.ok(replaced);
      } else if (scenario === "size boundary") {
        await writeFile(selected, Buffer.alloc(limit));
        assert.equal(Buffer.from((await loadMedia([selected]))[0].data, "base64").length, limit);
        await assert.rejects(loadMedia([selected, other]), /8 MiB/);
      } else {
        await assert.rejects(
          loadMedia([selected]).then((media) => {
            if (scenario === "rename before open") {
              t.diagnostic(
                "replacement bytes returned: " +
                  (media[0].data === Buffer.from("synthetic-B").toString("base64")),
              );
            }
          }),
          scenario === "read error" ? /synthetic read error/ : /読込中に資料が変化/,
        );
      }
    } finally {
      assert.ok(files.length > 0);
      assert.ok(
        files.every((f) => f.fd === -1),
        "all opened files must close",
      );
    }
  });
}

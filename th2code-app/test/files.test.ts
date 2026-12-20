import test from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Workspace } from "../host/files.ts";

const src = "src/label.js",
  suite = "test/label.test.js",
  paths = [src, suite];
function fixture(t: import("node:test").TestContext, extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "検証 例 "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync("fixture", dir, { recursive: true });
  const git = (...a: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=test",
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.autocrlf=false",
        ...a,
      ],
      { cwd: dir },
    );
  for (const [path, text] of Object.entries(extra)) writeFileSync(join(dir, path), text);
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "fixture");
  return {
    dir,
    git,
    read: (p: string) => readFileSync(join(dir, p), "utf8"),
    write: (p: string, s: string) => writeFileSync(join(dir, p), s),
  };
}
test("A02 baseline fails before integration and source stays intact until apply", async (t) => {
  const { dir, read } = fixture(t),
    w = new Workspace(dir, paths);
  const before = read(src),
    after = before.replace("return value;", "return value.trim();");
  w.stage({ [src]: after }, [src]);
  w.stage({ [suite]: `${read(suite)}\nassert.equal(normalizeLabel(" A "), "A");\n` }, [suite]);
  const signal = new AbortController().signal;
  const old = await w.test(signal, true);
  assert.equal(old.code, 1, old.output);
  assert.match(old.output, /AssertionError|ERR_ASSERTION/);
  const result = await w.test(signal);
  assert.equal(result.code, 0, result.output);
  assert.match(w.diff(), /\+ {2}return value.trim\(\);/);
  assert.equal(read(src), before);
  w.apply();
  assert.equal(read(src), after);
  assert.throws(() => w.apply());
});
test("A06 reject unsafe paths, links, untracked and dirty files", (t) => {
  const { dir, write } = fixture(t);
  write("new.js", "untracked");
  for (const p of [
    "../foo",
    "/foo",
    "C:/foo",
    "src\\label.js",
    "src/NUL.js",
    "src/../src/label.js",
    "new.js",
    "src/label.js;echo",
    "src/label.js:ads",
    ".git/config",
    "SRC/label.js",
  ])
    assert.throws(() => new Workspace(dir, [p]), p);
  write(src, "edited");
  assert.throws(() => new Workspace(dir, paths));
  unlinkSync(join(dir, src));
  symlinkSync(join(dir, suite), join(dir, src), "file");
  assert.throws(() => new Workspace(dir, paths));
});
test("A06 overlapping writers and manual edits cannot be overwritten", (t) => {
  const { dir, write, read } = fixture(t),
    w = new Workspace(dir, paths),
    original = read(src);
  assert.throws(() => w.stage({ [src]: "A", [suite]: "B" }, [src]));
  assert.equal(w.view([src])[src], original);
  w.stage({ [src]: "A" }, [src]);
  assert.throws(() => w.stage({ [src]: "B" }, [src]));
  w.stage({ [suite]: "C" }, [suite]);
  write(suite, "manual");
  assert.throws(() => w.apply());
  assert.equal(read(src), original);
  assert.equal(read(suite), "manual");
});
test("A06 unrelated HEAD advance invalidates pending write", (t) => {
  const { dir, git, read } = fixture(t),
    w = new Workspace(dir, paths),
    original = read(src);
  w.stage({ [src]: "A" }, [src]);
  git("commit", "--allow-empty", "-qm", "advance");
  assert.throws(() => w.apply());
  assert.equal(read(src), original);
});
test("A05 node test isolation rejects side effects", async (t) => {
  const { dir, read } = fixture(t),
    w = new Workspace(dir, paths);
  w.stage(
    {
      [suite]:
        read(suite) +
        `
import fs from "node:fs"
import cp from "node:child_process"
assert.equal(process.env.HOME,undefined)
assert.equal(process.permission.has('net'),false)
for(const action of [()=>fs.writeFileSync("outside","value"),()=>fs.readFileSync("../outside"),()=>cp.execFileSync(process.execPath,["-v"])]) assert.throws(action,{code:"ERR_ACCESS_DENIED"})
`,
    },
    [suite],
  );
  const r = await w.test(new AbortController().signal, true);
  assert.equal(r.code, 0, r.output);
});
test("A02 independent oracle catches incorrect implementation even with unchanged original tests", async (t) => {
  const { dir } = fixture(t),
    w = new Workspace(dir, paths);
  const r = await w.test(new AbortController().signal);
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /oracle.test.mjs/);
  assert.match(r.output, /設計 {2}A/);
});
test("A07 aborted test never applies changes", async (t) => {
  const { dir, read } = fixture(t),
    w = new Workspace(dir, paths);
  const baseline = read(src);
  w.stage({ [src]: "unapplied" }, [src]);
  await assert.rejects(w.test(AbortSignal.abort()), { name: "AbortError" });
  assert.equal(read(src), baseline);
});
test("A02 an early exit zero cannot certify the integrated suite", async (t) => {
  const { dir, read } = fixture(t),
    w = new Workspace(dir, paths);
  w.stage({ [suite]: read(suite) + "\nprocess.exit(0);\n" }, [suite]);
  await assert.rejects(w.test(new AbortController().signal), /完了/);
});

test("diff preserves CRLF, blank lines and the final unterminated line in text .db files", (t) => {
  const path = "example.com.db";
  const { dir, write } = fixture(t, { [path]: "old\n\n" });
  write(path, "old\r\n\r\n");
  const w = new Workspace(dir, [path]);
  assert.throws(() => w.stage({ [path]: "SQLite format 3\0" }, [path]), /UTF-8/);
  w.stage({ [path]: "new\r\nlast" }, [path]);
  assert.equal(
    w.diff(),
    "--- a/example.com.db\n+++ b/example.com.db\n@@ -1,2 +1,2 @@\n" +
      "-old\r\n-\r\n+new\r\n+last\n\\ No newline at end of file\n",
  );
});

test("emptying and filling tracked files are edits, even when contents move", (t) => {
  const { dir } = fixture(t, { "a.txt": "line\n", "b.txt": "" });
  const pair = ["a.txt", "b.txt"];
  const w = new Workspace(dir, pair);
  assert.throws(() => w.stage({ "new.txt": "line\n" }, ["new.txt"]), /許可範囲外/);
  w.stage({ "b.txt": "line\n", "a.txt": "" }, pair);
  assert.equal(
    w.diff(),
    "--- a/a.txt\n+++ b/a.txt\n@@ -1,1 +0,0 @@\n-line\n" +
      "--- a/b.txt\n+++ b/b.txt\n@@ -0,0 +1,1 @@\n+line\n",
  );
});

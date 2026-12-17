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
function fixture(t: import("node:test").TestContext) {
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
	w.stage(
		{ [suite]: `${read(suite)}\nassert.equal(normalizeLabel(" A "), "A");\n` },
		[suite],
	);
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

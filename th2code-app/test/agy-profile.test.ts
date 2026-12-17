import assert from "node:assert/strict";
import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { agyProfile } from "../adapters/agy-profile.ts";
import type { Context } from "../contract.ts";

function fixture(t: TestContext, override: NodeJS.ProcessEnv = {}): Context {
	const cwd = mkdtempSync(join(tmpdir(), "th2 agy profile-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	return {
		cwd,
		env: Object.freeze({ HOME: join(cwd, "absent-home"), ...override }),
		signal: new AbortController().signal,
		emit() {},
		async ask() {
			throw Error("unexpected approval");
		},
		async tool() {
			throw Error("unexpected tool");
		},
	};
}

test("Mac ACP uses private, distinct profiles and leaves HOME untouched", {
	skip: process.platform !== "darwin",
}, (t) => {
	const c = fixture(t, { AGY_BIN: " ", TMPDIR: "/unused" });
	const first = agyProfile(c);
	const second = agyProfile(c);
	assert.notEqual(first.env.GEMINI_HOME, second.env.GEMINI_HOME);
	for (const { args, env } of [first, second]) {
		const profile = env.GEMINI_HOME;
		assert.ok(profile);
		assert.equal(dirname(profile), c.cwd);
		const app = join(profile, "antigravity-acp");
		for (const dir of [profile, app]) {
			const stat = lstatSync(dir);
			assert.ok(stat.isDirectory());
			assert.equal(stat.mode & 0o777, 0o700);
		}
		assert.deepEqual(readdirSync(profile), ["antigravity-acp"]);
		assert.deepEqual(readdirSync(app), []);
		assert.deepEqual(args, [
			"acp",
			"--gemini-dir",
			profile,
			"--app-data-dir",
			"antigravity-acp",
			"--sandbox",
			"--disable-telemetry",
			"--include-default-customizations=false",
			"--log-file",
			"/dev/null",
		]);
		assert.deepEqual(env, {
			...c.env,
			...(process.env.USER ? { USER: process.env.USER } : {}),
			AGY_CLI_DISABLE_AUTO_UPDATE: "true",
			GEMINI_HOME: profile,
			TMPDIR: c.cwd,
		});
	}
	assert.equal(readdirSync(c.cwd).length, 2);
});

for (const override of ["AGY_BIN", "TH2CODE_AGY_BIN", null]) {
	test(`preserves ACP defaults for ${override ?? "non-Mac platforms"}`, {
		skip: !override && process.platform === "darwin",
	}, (t) => {
		const c = fixture(t, override ? { [override]: "/synthetic/agy" } : {});
		const { args, env } = agyProfile(c);
		assert.deepEqual(args, [
			"acp",
			"--sandbox",
			"--include-default-customizations=false",
		]);
		assert.deepEqual(env, c.env);
		assert.deepEqual(readdirSync(c.cwd), []);
	});
}

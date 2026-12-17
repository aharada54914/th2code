import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

assert.notEqual(process.platform, "win32", "POSIX test harness");
const cli = realpathSync(process.argv[2]);
const output = resolve(process.argv[3]);
const root = mkdtempSync(join(tmpdir(), "th2-probe-"));
const bin = join(root, "bin"),
	home = join(root, "profile"),
	guest = join(root, "guest");
const command = join(bin, "codex");
const report = {
	platform: process.platform,
	arch: process.arch,
	cli: execFileSync(cli, ["--version"], { encoding: "utf8" }).trim(),
	inference: false,
	checks: [],
};
let app;
try {
	for (const p of [bin, home, guest, output]) mkdirSync(p, { recursive: true });
	const env = { ...process.env, PATH: bin + ":/usr/bin:/bin" };
	for (const name of Object.keys(env))
		if (/^(GEMINI_|TH2_|ANTHROPIC_|OPENAI_|GOOGLE_|CODEX_)/.test(name))
			delete env[name];
	assert.equal(existsSync(join(home, "sessions.db")), false);
	app = await electron.launch({
		chromiumSandbox: true,
		args: ["--user-data-dir=" + home, "."],
		env,
		timeout: 20000,
	});
	const page = await app.firstWindow();
	page.setDefaultTimeout(35000);
	const state = () => page.evaluate(() => window.th2.send({ type: "state" }));
	const cards = page.locator("article.conn");
	const probe = async (index) =>
		cards
			.nth(index)
			.getByRole("button", { name: "再確認", exact: true })
			.click();
	await cards.nth(3).waitFor();
	assert.equal(await cards.count(), 4);
	assert.equal((await state()).sessions.length, 0);
	assert.deepEqual(
		Object.values((await state()).health),
		Array(4).fill("未確認"),
	);
	for (const i of [1, 2, 3, 0]) await probe(i);
	await cards
		.nth(0)
		.getByText(/起動・接続できません/)
		.waitFor();
	await cards
		.nth(1)
		.getByText(/ENOENT|実行できません|未導入/)
		.waitFor();
	await cards
		.nth(2)
		.getByText(/GEMINI_API_KEY/)
		.waitFor();
	await cards
		.nth(3)
		.getByText(/ACP 接続失敗/)
		.waitFor();
	const missing = await state();
	report.checks.push({ empty: true, missing: missing.health });
	// Run the installed CLI with a disposable, credential-free home. No logout.
	const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
	writeFileSync(
		command,
		"#!/bin/sh\nexport HOME=" +
			quote(guest) +
			" CODEX_HOME=" +
			quote(guest) +
			"\nexec " +
			quote(cli) +
			' "$@"\n',
		{ mode: 0o700 },
	);
	await probe(0);
	await cards
		.nth(0)
		.getByText(/ログインが必要/)
		.waitFor();
	report.checks.push({ signedOut: (await state()).health.codex });
	unlinkSync(command);
	symlinkSync(cli, command);
	await probe(0);
	await cards
		.nth(0)
		.getByText(/候補取得済み/)
		.waitFor();
	const ready = await state();
	const selects = page
		.locator("article.member")
		.first()
		.locator(".grid2 select");
	await selects.first().selectOption("codex");
	const model = ready.models.codex.at(-1);
	assert.ok(model && ready.models.codex.length > 1);
	await selects.nth(1).selectOption(model);
	for (const index of [1, 2, 3]) {
		await probe(index);
		await cards
			.nth(index)
			.getByRole("button", { name: "再確認", exact: true })
			.waitFor();
	}
	assert.deepEqual((await state()).models, ready.models);
	assert.equal(await selects.nth(1).inputValue(), model);
	await page.screenshot({ path: join(output, "isolation.png") });
	await cards.nth(0).getByText("切断", { exact: true }).click();
	await cards.nth(0).getByText("未接続", { exact: true }).waitFor();
	assert.equal(await selects.nth(1).getAttribute("aria-invalid"), "true");
	await probe(0);
	await cards
		.nth(0)
		.getByText(/候補取得済み/)
		.waitFor();
	assert.equal(await selects.nth(1).inputValue(), model);
	assert.equal(await selects.nth(1).getAttribute("aria-invalid"), null);
	assert.equal((await state()).sessions.length, 0);
	report.checks.push({
		reconnected: true,
		model,
		models: ready.models.codex,
		otherFailuresPreservedSelection: true,
	});
	writeFileSync(
		join(output, "isolation.json"),
		JSON.stringify(report, null, 2) + "\n",
	);
	console.log(report);
} catch (e) {
	if (app)
		console.error(
			await (await app.firstWindow())
				.evaluate(async () => (await window.th2.send({ type: "state" })).health)
				.catch(() => null),
		);
	throw e;
} finally {
	await app?.close();
	rmSync(root, { recursive: true, force: true });
}

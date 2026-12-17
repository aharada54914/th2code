// node scripts/live-four.mjs --preflight <packaged binary> <asar.json>
// --live additionally takes output.json and four explicit model IDs in role order.
import assert from "node:assert/strict";
import {
	readFileSync,
	realpathSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
	existsSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { extractFile } from "@electron/asar";
import { fixture } from "./fixture.mjs";
import {
	checkIsolation,
	checkSelection,
	decodeMain,
	preflight,
	providers,
	paths,
	sha,
	task,
	verifyFour,
} from "./a02-four.mjs";

async function main() {
	const [mode, input, binding, out, ...models] = process.argv.slice(2);
	assert.ok(["--preflight", "--live"].includes(mode));
	const binary = realpathSync(input);
	const archive = join(
		dirname(binary),
		process.platform === "darwin" ? "../Resources" : "resources",
		"app.asar",
	);
	const release = JSON.parse(readFileSync(binding, "utf8"));
	const asar = sha(readFileSync(archive));
	assert.equal(asar, release.sha256);
	assert.equal(release.build, "PASS");
	assert.equal(release.privacy, "PASS");
	assert.match(release.commit, /^[a-f0-9]{40}$/);
	const source = extractFile(archive, "dist/main.cjs");
	const blockers = preflight(
		Boolean(process.env.GEMINI_API_KEY?.trim()),
		source,
	);
	const build = {
		commit: release.commit,
		main: sha(source),
		asar,
		binary: sha(readFileSync(binary)),
	};
	if (blockers.length || mode === "--preflight") {
		console.log(
			JSON.stringify({ ...build, blockers, launched: false, inference: false }),
		);
		if (blockers.length) process.exitCode = 2;
		return;
	}
	assert.ok(
		out &&
			!existsSync(out) &&
			models.length === 4 &&
			new Set(models).size === 4 &&
			models.every((m) => m.trim()),
	);
	const { _electron } = await import("playwright");
	const home = mkdtempSync(join(tmpdir(), "th2-four-"));
	let app, db, project;
	try {
		const env = { TH2_NODE: process.execPath };
		for (const k of [
			"HOME",
			"USER",
			"PATH",
			"LOGNAME",
			"TMPDIR",
			"TEMP",
			"TMP",
			"SystemRoot",
			"APPDATA",
			"LOCALAPPDATA",
			"USERPROFILE",
			"SHELL",
			"LANG",
			"GEMINI_API_KEY",
		])
			if (process.env[k]) env[k] = process.env[k];
		app = await _electron.launch({
			chromiumSandbox: true,
			executablePath: binary,
			args: [`--user-data-dir=${home}`],
			env,
		});
		assert.ok(
			await app.evaluate(
				({ app }, path) =>
					app.isPackaged &&
					app.getPath("exe") === path &&
					!app.commandLine.hasSwitch("no-sandbox"),
				binary,
			),
		);
		const page = await app.firstWindow();
		const send = (cmd) => page.evaluate((c) => window.th2.send(c), cmd);
		const initial = await send({ type: "state" });
		assert.equal(initial.sessions.length, 0);
		for (const p of ["antigravity", ...providers.slice(0, 3)]) {
			const s = await send({ type: "probe", provider: p, connectionId: p });
			assert.ok(s.models[p].includes(models[providers.indexOf(p)]));
			if (p === "antigravity") {
				checkIsolation(s);
				assert.ok(decodeMain(source).includes(JSON.stringify(s.health[p])));
			}
		}
		project = fixture();
		await app.evaluate(({ dialog }, path) => {
			dialog.showOpenDialog = async () => ({
				canceled: false,
				filePaths: [path],
			});
		}, project);
		await page.getByRole("button", { name: "選択…", exact: true }).click();
		await page.waitForFunction(
			(p) => document.querySelector(".project .path")?.title === p,
			project,
		);
		await page.getByText("4者協働（親: Codex）", { exact: true }).click();
		for (const [i, model] of models.entries()) {
			const selects = page
				.locator("article.member")
				.nth(i)
				.locator(".grid2 select");
			await selects.nth(0).selectOption(providers[i]);
			await selects.nth(1).selectOption(model);
		}
		await page.getByPlaceholder(/例: label/).fill(task);
		const state = await send({ type: "state" });
		await page.waitForFunction((expected) => {
			const saved = JSON.parse(
				localStorage.getItem("th2code.draft.v1") ?? "null",
			);
			return (
				saved?.members?.length === 4 &&
				expected.every((id, i) => saved.members[i].modelId === id)
			);
		}, models);
		const draft = await page.evaluate(
			() => JSON.parse(localStorage.getItem("th2code.draft.v1")).members,
		);
		checkSelection(models, draft, state);
		db = new DatabaseSync(join(home, "sessions.db"), { readOnly: true });
		const rows = (q) => db.prepare(q).all();
		await page.getByText("この配役で実行を開始").click();
		await page.getByRole("tab", { name: "#1 実装" }).waitFor();
		const until = Date.now() + 3600000;
		while (
			Date.now() < until &&
			!["failed", "cancelled", "succeeded", "interrupted"].includes(
				rows("select status from sessions")[0]?.status,
			)
		)
			await delay(500);
		const sessions = rows("select * from sessions");
		assert.equal(sessions.length, 1);
		assert.equal(realpathSync(sessions[0].project), realpathSync(project));
		const result = verifyFour({
			models,
			draft,
			state,
			session: sessions[0],
			events: rows("select * from events order by seq"),
			runs: rows("select * from runs order by rowid"),
			deliveries: rows(
				"select runs.agent,outbox.* from outbox left join runs on runs.id=outbox.run order by agent",
			),
			files: paths.map((p) => readFileSync(join(project, p), "utf8")),
		});
		writeFileSync(out, JSON.stringify({ ...build, ...result }, null, 2), {
			flag: "wx",
			mode: 0o600,
		});
	} finally {
		db?.close();
		try {
			await app?.close();
		} finally {
			for (const p of [home, project])
				if (p) rmSync(p, { recursive: true, force: true });
		}
	}
}
main().catch(() => {
	console.error("A02 準備または証拠の検証に失敗しました。");
	process.exitCode = 1;
});

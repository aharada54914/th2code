// Dedicated non-root Ubuntu VM only. The CLI is simulated. Production IPC,
// scheduler, SQLite, process supervisor and renderer are from the installed build.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { _electron as electron } from "playwright";

assert.equal(process.platform, "linux");
assert.equal(process.arch, "arm64");
assert.equal(hostname(), "colima-th2net10");
assert.notEqual(process.getuid(), 0);
assert.match(process.env.DISPLAY, /^:\d+$/);
const binary = "/opt/th2-verify/th2code";
const hash = (file) =>
	createHash("sha256").update(readFileSync(file)).digest("hex");
const out = ".audit/children";
mkdirSync(out, { recursive: true });
const home = mkdtempSync("/tmp/th2-active-");
const project = join(home, "project");
const data = join(home, "data");
const journal = () =>
	readFileSync(join(home, "journal"), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
const models = ["fixture-plan", "fixture-stop", "fixture-finish"];
const proof = {
	platform: process.platform,
	arch: process.arch,
	simulation:
		"Codex app-server fixture, no credentials or provider calls; project dialog stub",
	binary: hash(binary),
	asar: hash("/opt/th2-verify/resources/app.asar"),
	selections: [],
	pass: false,
};
let app, db;
const rows = (sql) => db.prepare(sql).all();
const runs = () =>
	rows("SELECT agent,attempt,status FROM runs ORDER BY agent,attempt").map(
		(r) => [r.agent, r.attempt, r.status],
	);
const status = () => rows("SELECT status FROM sessions")[0]?.status;
const mark = () => ({
	runs: runs(),
	status: status(),
	seq: rows("SELECT max(seq) AS seq FROM events")[0].seq,
});
const alive = (pid) => existsSync("/proc/" + pid);
const livePair = (entry) =>
	alive(entry.pid) &&
	alive(entry.supervisor) &&
	readFileSync("/proc/" + entry.pid + "/status", "utf8").includes(
		"PPid:\t" + entry.supervisor + "\n",
	);
const remaining = () =>
	journal().filter(
		(e) => e.stage === "launch" && (alive(e.pid) || alive(e.supervisor)),
	).length;
async function until(check) {
	const end = Date.now() + 12000;
	while (!check()) {
		assert.ok(Date.now() < end, "timeout");
		await delay(60);
	}
}
try {
	proof.stage = "launch";
	mkdirSync(project);
	writeFileSync(join(project, "sentinel"), "unchanged");
	writeFileSync(
		join(home, "codex"),
		readFileSync(new URL("./linux-active-cli.cjs", import.meta.url)),
		{ mode: 0o700 },
	);
	app = await electron.launch({
		executablePath: binary,
		chromiumSandbox: true,
		args: ["--user-data-dir=" + data],
		env: {
			HOME: home,
			PATH: [home, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
			LANG: "C.UTF-8",
			DISPLAY: process.env.DISPLAY,
			XAUTHORITY: process.env.XAUTHORITY,
		},
	});
	const page = await app.firstWindow();
	page.setDefaultTimeout(10000);
	proof.sandbox = await app.evaluate(
		({ app }) => !app.commandLine.hasSwitch("no-sandbox"),
	);
	assert.ok(proof.sandbox);
	await app.evaluate(({ dialog }, path) => {
		dialog.showOpenDialog = async () => ({
			canceled: false,
			filePaths: [path],
		});
	}, project);
	const click = (text) =>
		page
			.getByText(text, { exact: true })
			.filter({ visible: true })
			.first()
			.click();
	await click("選択…");
	await page.getByText(project, { exact: true }).first().waitFor();
	proof.stage = "probe";
	const card = page
		.locator("article.conn")
		.filter({ has: page.getByText("connectionId: codex", { exact: true }) });
	await card.getByText("再確認", { exact: true }).click();
	await card.getByText(/モデル 3/).waitFor();
	proof.stage = "team";
	await click("単独実行");
	for (const [i, model] of models.entries()) {
		if (i) {
			await click("＋ 子を追加");
			await page.getByLabel("#" + i + " の役割").selectOption("custom");
		}
		const member = page.locator("article.member").nth(i);
		const selects = member.locator(".grid2 select");
		await selects.nth(0).selectOption("codex");
		await selects.nth(1).selectOption(model);
		assert.equal(await member.locator("textarea").inputValue(), "");
	}
	await page
		.getByPlaceholder(/例: label/)
		.fill("Offline fixture. Delegate both roles. No files or tools.");
	proof.stage = "parallel";
	await click("この配役で実行を開始");
	const tab = (i) =>
		page.getByRole("tab", { name: "#" + i + " 任意", exact: true });
	await tab(1).waitFor();
	db = new DatabaseSync(join(data, "sessions.db"), { readOnly: true });
	await until(
		() =>
			journal().filter((e) => models.includes(e.stage)).length === 3 ||
			status() === "failed",
	);
	const children = models
		.slice(1)
		.map((m) => journal().find((e) => e.stage === m));
	const parallel = () => {
		assert.equal(status(), "waiting_children");
		assert.deepEqual(runs(), [
			[0, 1, "succeeded"],
			[1, 1, "running"],
			[2, 1, "running"],
		]);
		assert.ok(children.every(livePair));
		assert.notEqual(children[0].pid, children[1].pid);
		assert.notEqual(children[0].supervisor, children[1].supervisor);
	};
	parallel();
	for (const i of [2, 1]) {
		proof.stage = "switch-" + i;
		await tab(i).click();
		assert.equal(await tab(i).getAttribute("aria-selected"), "true");
		assert.equal(await tab(3 - i).getAttribute("aria-selected"), "false");
		assert.ok(
			(await tab(i).getAttribute("title")).endsWith(" / codex / " + models[i]),
		);
		const log = page.locator(".session-view .log");
		await log.getByText(models[i] + " active", { exact: true }).waitFor();
		assert.equal(
			await log.getByText(models[3 - i] + " active", { exact: true }).count(),
			0,
		);
		await page
			.locator(".session-view")
			.screenshot({ path: join(out, "active-" + i + ".png") });
		parallel();
		proof.selections.push({
			selected: i,
			bothOriginalProcessesLive: true,
			...mark(),
		});
	}
	proof.stage = "individual-stop";
	await page.getByRole("button", { name: "この子を停止", exact: true }).click();
	await until(() => runs()[1]?.[2] === "cancelled");
	proof.afterCancel = mark();
	assert.deepEqual(runs(), [
		[0, 1, "succeeded"],
		[1, 1, "cancelled"],
		[2, 1, "running"],
	]);
	assert.ok(
		!alive(children[0].pid) &&
			!alive(children[0].supervisor) &&
			livePair(children[1]),
	);
	proof.onlySiblingLive = true;
	await tab(2).click();
	assert.equal(await tab(2).getAttribute("aria-selected"), "true");
	proof.stage = "release-sibling";
	writeFileSync(join(home, "release"), "");
	await until(() => status() === "failed");
	proof.final = mark();
	assert.deepEqual(runs(), [
		[0, 1, "succeeded"],
		[1, 1, "cancelled"],
		[2, 1, "succeeded"],
	]);
	assert.equal(
		rows("SELECT result FROM runs WHERE agent=2")[0].result,
		"fixture-finish active and complete",
	);
	proof.correctSiblingResult = true;
	const events = rows("SELECT agent,kind,seq FROM events ORDER BY seq");
	const seq = (agent, kind) =>
		events.find((e) => e.agent === agent && e.kind === kind)?.seq;
	assert.ok(
		proof.selections.at(-1).seq < seq(1, "cancelled") &&
			seq(1, "cancelled") < seq(2, "succeeded"),
	);
	assert.equal(events.filter((e) => e.kind === "running").length, 3);
	assert.ok(
		!events.some((e) =>
			["diff", "applied", "command", "waiting_approval"].includes(e.kind),
		),
	);
	proof.events = events;
	await page.locator(".session-view .status-failed").waitFor();
	await page
		.locator(".session-view")
		.screenshot({ path: join(out, "finished.png") });
	proof.stage = "post-exit";
	await until(() => remaining() === 0);
	proof.remainingBeforeClose = remaining();
	await app.close();
	app = undefined;
	proof.remainingAfterClose = remaining();
	assert.equal(proof.remainingAfterClose, 0);
	proof.launchCount = journal().filter((e) => e.stage === "launch").length;
	assert.equal(proof.launchCount, 4);
	assert.deepEqual(
		journal()
			.filter((e) => e.stage !== "launch")
			.map((e) => e.stage)
			.sort(),
		[...models].sort(),
	);
	assert.equal(rows("PRAGMA integrity_check")[0].integrity_check, "ok");
	assert.deepEqual(readdirSync(project), ["sentinel"]);
	assert.equal(readFileSync(join(project, "sentinel"), "utf8"), "unchanged");
	proof.projectUnchanged = true;
	proof.stage = "complete";
	proof.pass = true;
} catch (error) {
	proof.error = error.name;
	proof.line = error.stack?.match(/linux-active\.mjs:(\d+)/)?.[1];
	if (db) proof.failureState = mark();
	process.exitCode = 1;
} finally {
	db?.close();
	await app?.close();
	rmSync(home, { recursive: true, force: true });
	writeFileSync(
		join(out, "result.json"),
		JSON.stringify(proof, null, 2) + "\n",
	);
	console.log(
		JSON.stringify({
			stage: proof.stage,
			error: proof.error,
			pass: proof.pass,
		}),
	);
}

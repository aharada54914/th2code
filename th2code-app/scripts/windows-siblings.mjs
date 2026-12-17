import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import {
	copyFileSync,
	readdirSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { release, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { _electron as electron } from "playwright";
import {
	digest as hash,
	pictures,
	check,
	checkHost,
	target,
} from "./windows-siblings-check.mjs";
function windowsHost() {
	const cmd = `
	$ErrorActionPreference = 'Stop'
	$os = Get-CimInstance Win32_OperatingSystem
	[ordered]@{
		interactive = ([Diagnostics.Process]::GetCurrentProcess().SessionId -gt 0)
		build = [int]$os.BuildNumber
		osArch = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
		shellArch = [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture.ToString().ToLowerInvariant()
		cpu = @(Get-CimInstance Win32_Processor | ForEach-Object { [int]$_.Architecture })
	} | ConvertTo-Json -Compress
	`;
	const shell = join(
		process.env.SystemRoot,
		"System32",
		"WindowsPowerShell",
		"v1.0",
		"powershell.exe",
	);
	return JSON.parse(
		execFileSync(
			shell,
			["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", cmd],
			{
				encoding: "utf8",
				timeout: 15000,
				windowsHide: true,
				stdio: ["ignore", "pipe", "pipe"],
			},
		),
	);
}

const [id, zip, folder] = process.argv.slice(2);
assert.equal(process.argv.length, 5);
const expected = target(id),
	mac = expected.platform === "darwin";
assert.equal(process.platform, expected.platform);
assert.equal(process.arch, expected.arch);
assert.equal(hash(zip), expected.archive);
const out = resolve(folder);
mkdirSync(out);
const home = realpathSync(mkdtempSync(join(tmpdir(), "th2-siblings-")));
const data = join(home, "profile"),
	project = join(home, "project"),
	dest = join(home, "app");
const journal = () =>
	readdirSync(home)
		.filter((f) => /^record-.*\.json$/.test(f))
		.map((f) => JSON.parse(readFileSync(join(home, f), "utf8")));
const proof = {
	package: expected,
	nodeArch: process.arch,
	nodePlatform: process.platform,
	simulation: "offline Codex app-server and project dialog",
	node: process.versions.node,
	osRelease: release(),
	stage: "host",
	selections: [],
	pass: false,
};
const models = ["fixture-plan", "fixture-stop", "fixture-finish"];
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
const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		if (e.code === "ESRCH") return false;
		throw e;
	}
};
const livePair = (entry) => alive(entry.pid) && alive(entry.supervisor);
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
	if (!mac) proof.windows = windowsHost();
	checkHost(proof, id);
	proof.stage = "package";
	mkdirSync(dest);
	if (mac)
		execFileSync("/usr/bin/ditto", ["-x", "-k", resolve(zip), dest], {
			stdio: "pipe",
		});
	else
		execFileSync(
			join(process.env.SystemRoot, "System32", "tar.exe"),
			["-xf", resolve(zip), "-C", dest],
			{ stdio: "pipe" },
		);
	const binary = join(
		dest,
		mac ? "th2code.app/Contents/MacOS/th2code" : "th2code.exe",
	);
	const resources = resolve(
		dirname(binary),
		mac ? "../Resources" : "resources",
	);
	assert.equal(hash(binary), expected.binary);
	assert.equal(hash(join(resources, "app.asar")), expected.asar);
	assert.equal(
		hash(join(resources, mac ? "th2-mac-job" : "th2-job.exe")),
		expected.helper,
	);
	proof.stage = "offline-cli";
	const source = join(import.meta.dirname, "windows-siblings-cli.cjs");
	const cli = join(home, mac ? "codex" : "codex.exe");
	if (mac) {
		copyFileSync(source, join(home, "peer.cjs"));
		writeFileSync(cli, '#!/bin/sh\nexec node "$HOME/peer.cjs" "$@"\n', {
			mode: 0o700,
		});
	} else {
		const config = join(home, "sea.json");
		writeFileSync(
			config,
			JSON.stringify({
				main: source,
				output: cli,
				disableExperimentalSEAWarning: true,
				execArgvExtension: "none",
			}),
		);
		execFileSync(process.execPath, ["--build-sea", config], {
			cwd: home,
			stdio: "pipe",
		});
	}
	mkdirSync(project);
	writeFileSync(join(project, "sentinel"), "unchanged");
	const env = {
		PATH: [
			home,
			...(mac
				? [dirname(process.execPath), "/usr/bin", "/bin"]
				: [join(process.env.SystemRoot, "System32")]),
		].join(delimiter),
		HOME: home,
		USERPROFILE: home,
		TEMP: home,
		TMP: home,
		TMPDIR: home,
		APPDATA: home,
		LOCALAPPDATA: home,
	};
	if (!mac) env.SystemRoot = process.env.SystemRoot;
	proof.stage = "launch";
	app = await electron.launch({
		executablePath: binary,
		chromiumSandbox: true,
		args: [`--user-data-dir=${data}`],
		env,
	});
	const page = await app.firstWindow();
	proof.packagedSandbox = await app.evaluate(({ app, dialog }, path) => {
		dialog.showOpenDialog = async () => ({
			canceled: false,
			filePaths: [path],
		});
		return app.isPackaged && !app.commandLine.hasSwitch("no-sandbox");
	}, project);
	assert.ok(proof.packagedSandbox);
	const running = await app.evaluate(({ app }) => ({
		path: app.getAppPath(),
		profile: app.getPath("userData"),
		exe: app.getPath("exe"),
		arch: process.arch,
		platform: process.platform,
	}));
	assert.equal(
		realpathSync(running.path),
		realpathSync(join(resources, "app.asar")),
	);
	proof.electronArch = running.arch;
	assert.equal(running.arch, process.arch);
	assert.equal(running.platform, process.platform);
	assert.equal(realpathSync(running.profile), realpathSync(data));
	assert.equal(realpathSync(running.exe), realpathSync(binary));
	assert.equal(hash(running.path), expected.asar);
	proof.electronPlatform = running.platform;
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
		assert.equal(
			new Set(children.flatMap((c) => [c.pid, c.supervisor])).size,
			4,
		);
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
			visible: [i],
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
	assert.deepEqual(readdirSync(project), ["sentinel"]);
	assert.equal(readFileSync(join(project, "sentinel"), "utf8"), "unchanged");
	proof.projectUnchanged = true;
	proof.integrity = rows("PRAGMA integrity_check")[0].integrity_check;
	assert.equal(rows("SELECT count(*) n FROM sessions")[0].n, 1);
	proof.outbox = rows(
		"SELECT agent,status,delivered,message,result FROM outbox LEFT JOIN runs ON outbox.run=runs.id AND outbox.sessionId=runs.sessionId ORDER BY agent",
	).map(({ agent, status, delivered, message, result }) => [
		agent,
		status,
		delivered,
		message === JSON.stringify([agent, status, result]),
	]);
	proof.screenshots = pictures.map((n) => hash(join(out, n)));
	assert.equal(new Set(proof.screenshots).size, 3);
	proof.stage = "complete";
	proof.pass = true;
	check(proof, id);
} catch (e) {
	proof.pass = false;
	proof.error = e.code ?? e.name;
	proof.line = e.stack?.match(/windows-siblings(?:-check)?\.mjs:(\d+)/)?.[1];
	process.exitCode = 1;
} finally {
	try {
		db?.close();
		await app?.close();
	} catch {
		proof.cleanupFailed = true;
	}
	try {
		rmSync(home, { recursive: true, force: true, maxRetries: 5 });
	} catch {
		proof.cleanupFailed = true;
	}
	if (proof.cleanupFailed) {
		proof.pass = false;
		process.exitCode = 1;
	}
	writeFileSync(
		join(out, "siblings.json"),
		JSON.stringify(proof, null, 2) + "\n",
		{ flag: "wx" },
	);
	console.log(
		JSON.stringify({
			id,
			stage: proof.stage,
			pass: proof.pass,
			error: proof.error,
			line: proof.line,
		}),
	);
}

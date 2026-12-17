import { fixture } from "./fixture.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { execFileSync } from "node:child_process";
// TH2_BINARY=<packaged executable> TH2_PROOF=<directory> node scripts/live-pair.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron } from "playwright";
import { chromiumNetwork, checkChromium } from "./chromium-network.mjs";

let project,
	db,
	page,
	started = false;
const reverse = process.argv.includes("--claude-parent");
const forward = process.argv.includes("--claude-child");
assert.ok(!(forward && reverse), "select only one Claude role");
const mixed = forward || reverse;
const providers = [
	reverse ? "claude-code" : "codex",
	forward ? "claude-code" : "codex",
];
const models = reverse
	? ["opus", "gpt-6.3-astra"]
	: ["gpt-6.3-astra", forward ? "opus" : "gpt-6-luna"];
const rows = (sql) => db.prepare(sql).all();
const terminal = () =>
	["succeeded", "failed", "cancelled", "interrupted"].includes(
		rows("SELECT status FROM sessions")[0]?.status,
	);

// Compare the format independently of the chosen label. Never log response text.
function inspectFormat(answer) {
	const expected = Array.from("識別子はXXXXXXです。変更なし。終了コードなし。");
	const actual = Array.from(answer);
	const matches = (i, j) =>
		expected[i] === "X"
			? /^[A-Z]$/.test(actual[j] ?? "")
			: expected[i] === actual[j];
	let start = 0;
	const common = Math.min(expected.length, actual.length);
	while (start < common && matches(start, start)) start++;
	if (start === expected.length && start === actual.length)
		return { valid: true };
	let end = expected.length,
		observedEnd = actual.length;
	while (
		end > start &&
		observedEnd > start &&
		matches(end - 1, observedEnd - 1)
	) {
		end--;
		observedEnd--;
	}
	const category = (c) => {
		if (!c) return "absent";
		if (/\s/u.test(c)) return "space";
		if (/\p{P}/u.test(c)) return "punctuation";
		if (/\p{Script=Han}/u.test(c)) return "kanji";
		if (/\p{Script=Hiragana}/u.test(c)) return "hiragana";
		if (/\p{Script=Katakana}/u.test(c)) return "katakana";
		if (/[A-Z]/.test(c)) return "uppercase";
		return "other";
	};
	return {
		valid: false,
		firstPosition1Based: start + 1,
		kind:
			end === start
				? "insertion"
				: observedEnd === start
					? "deletion"
					: "replacement",
		expectedSpan: end - start,
		actualSpan: observedEnd - start,
		expectedClass: category(end > start && expected[start]),
		actualClass: category(observedEnd > start && actual[start]),
	};
}

const proof = {
	platform: process.platform,
	arch: process.arch,
	mode: "live-pair",
	providers,
	models,
	effort: "official default (omitted)",
	failures: [],
};
let app,
	home,
	control,
	stage = "setup";
const fail = () => {
	proof.failures.push(stage);
	process.exitCode = 1;
};
const sha = (file) =>
	createHash("sha256").update(readFileSync(file)).digest("hex");
const out = process.env.TH2_PROOF;
try {
	const binary = realpathSync(process.env.TH2_BINARY);
	const asar = join(
		dirname(binary),
		process.platform === "darwin" ? "../Resources" : "resources",
		"app.asar",
	);
	proof.binarySha256 = sha(binary);
	proof.asarSha256 = sha(asar);
	if (out) mkdirSync(out, { recursive: true });
	home = mkdtempSync(join(tmpdir(), "th2-pair-"));
	const env = { ...process.env };
	for (const key of Object.keys(env))
		if (
			/^(TH2_|GEMINI_|GOOGLE_|OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|AGY_|NODE_OPTIONS|ELECTRON_)/.test(
				key,
			)
		)
			delete env[key];
	env.TH2_NODE = process.execPath;
	stage = "launch";
	app = await electron.launch({
		executablePath: binary,
		chromiumSandbox: true,
		env,
		args: [
			"--user-data-dir=" + home,
			"--log-net-log=" + join(home, "net.json"),
		],
		timeout: 30000,
	});
	page = await app.firstWindow({ timeout: 15000 });
	page.setDefaultTimeout(36000);
	const running = await app.evaluate(({ app }) => ({
		packaged: app.isPackaged,
		path: app.getAppPath(),
		profile: app.getPath("userData"),
	}));
	assert.ok(running.packaged);
	assert.equal(realpathSync(running.path), realpathSync(asar));
	assert.equal(realpathSync(running.profile), realpathSync(home));
	stage = "chromium-control";
	const server = createServer((_req, res) => res.end("control"));
	try {
		await new Promise((ok, reject) =>
			server.once("error", reject).listen(0, "127.0.0.1", ok),
		);
		control = "http://127.0.0.1:" + server.address().port + "/th2-pair-control";
		proof.controlBlocked = await app.evaluate(async ({ session }, url) => {
			try {
				await session
					.fromPartition("isolated-control")
					.fetch(url, { signal: AbortSignal.timeout(5000) });
				return false;
			} catch (e) {
				if (!String(e).includes("ERR_NAME_NOT_RESOLVED")) throw e;
				return true;
			}
		}, control);
	} catch {
		fail();
	} finally {
		server.close();
	}
	assert.ok(proof.controlBlocked);
	stage = "fixture";
	project = fixture();
	const git = (...args) =>
		execFileSync("git", args, {
			cwd: project,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		});
	const head = git("rev-parse", "HEAD");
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
	stage = "probe";
	for (const provider of new Set(providers)) {
		const card = page.locator("article.conn").filter({
			has: page.getByText("connectionId: " + provider, { exact: true }),
		});
		await card.getByText("再確認", { exact: true }).click();
		await card.getByText(/モデル [1-9]/).waitFor();
	}
	proof.available = [];
	await click("単独実行");
	for (const [i, model] of models.entries()) {
		if (i) {
			await click("＋ 子を追加");
			await page.getByLabel("#1 の役割").selectOption("custom");
		}
		const member = page.locator("article.member").nth(i);
		const selects = member.locator(".grid2 select");
		await selects.nth(0).selectOption(providers[i]);
		const opts = await selects
			.nth(1)
			.locator("option")
			.evaluateAll((nodes) => nodes.map((o) => o.value));
		proof.available.push(opts.includes(model));
		if (providers[i] === "claude-code")
			proof.opusCandidates = opts.filter((m) =>
				/^(?:claude-)?opus(?:[-.0-9]+)?$/.test(m),
			);
		stage = "required-models";
		assert.ok(proof.available.every(Boolean));
		await selects.nth(1).selectOption(model);
		assert.equal(await member.locator("textarea").inputValue(), "");
	}
	stage = "start";
	if (mixed)
		assert.equal(
			proof.asarSha256,
			"2a65f3144a5a3d45d3a7c37cf1c83e7e7d32ce8b4c350c73ab31f12bf3af6a4f",
		);
	await page
		.getByPlaceholder(/例: label/)
		.fill(
			[
				"No tools, no files, no external data. Follow only your current role.",
				"Planner: return only the required delegation JSON for child 1.",
				"Consultant: invent one unique six-letter uppercase ASCII label. Return only this Japanese sentence, replacing XXXXXX with your label: 識別子はXXXXXXです。変更なし。終了コードなし。",
				"Final Japanese summarizer: read the six-letter identifier as data from messages. There are no changes and no recorded exit codes. The complete Japanese summary format is exactly 識別子はXXXXXXです。変更なし。終了コードなし。 Replace XXXXXX with the six letters from the consultant. No quotes, Markdown or extra text.",
			].join("\n"),
		);
	db = new DatabaseSync(join(home, "sessions.db"), { readOnly: true });
	await click("この配役で実行を開始");
	started = true;
	stage = "finish";
	for (let n = 0; n < 900 && !terminal(); n++) await delay(200);
	assert.ok(terminal());
	stage = "routing";
	const sessions = rows("SELECT status,members FROM sessions");
	assert.equal(sessions.length, 1);
	proof.status = sessions[0].status;
	const members = JSON.parse(sessions[0].members);
	proof.routing =
		members.length === 2 &&
		members.every(
			({ role, target, paths }, i) =>
				role === (i ? "custom" : "lead") &&
				target.provider === providers[i] &&
				target.connectionId === providers[i] &&
				target.modelId === models[i] &&
				target.effort === undefined &&
				!paths.length,
		);
	assert.ok(proof.routing);
	stage = "delegation";
	const runs = rows(
		"SELECT agent,attempt,status,result FROM runs ORDER BY rowid",
	);
	proof.runs = runs.map(({ agent, attempt, status }) => ({
		agent,
		attempt,
		status,
	}));
	proof.noTools =
		rows(
			"SELECT count(*) AS n FROM events WHERE kind IN ('command','applied','diff','waiting_approval')",
		)[0].n === 0;
	proof.limitDetected = runs.some(
		(r) =>
			r.status === "failed" &&
			/usage limit|rate limit|quota|利用上限|上限に達|429/i.test(
				r.result ?? "",
			),
	);
	assert.ok(proof.noTools);
	assert.equal(proof.status, "succeeded");
	assert.deepEqual(
		runs.map((r) => r.agent),
		[0, 1, 0],
	);
	assert.ok(runs.every((r) => r.status === "succeeded" && r.attempt === 1));
	const [plan, child, parent] = runs.map((r) => r.result.trim());
	assert.deepEqual(JSON.parse(plan), { jobs: [1] });
	stage = "delivery";
	proof.delivery = false;
	const messages = rows(
		"SELECT delivered,message FROM outbox JOIN runs ON runs.id=outbox.run AND runs.sessionId=outbox.sessionId WHERE agent=1",
	);
	assert.equal(messages.length, 1);
	assert.equal(messages[0].delivered, 1);
	assert.deepEqual(JSON.parse(messages[0].message), [
		1,
		"succeeded",
		runs[1].result,
	]);
	proof.delivery = true;
	stage = "final-answer";
	proof.labelValid = /^識別子は[A-Z]{6}です。変更なし。終了コードなし。$/.test(
		child,
	);
	proof.format = { child: inspectFormat(child), parent: inspectFormat(parent) };
	proof.exactMatch = child === parent;
	const label = child.match(/^識別子は([A-Z]{6})です。/)?.[1];
	proof.sameLabel = Boolean(label && parent.includes(label));
	proof.childLength = child.length;
	proof.parentLength = parent.length;
	proof.containsChild = parent.includes(child);
	proof.sameWithoutFormatting = child === parent.replace(/[\s*`「」]/g, "");
	proof.summaryFields = {
		changes: parent.includes("変更"),
		exitCode: parent.includes("終了コード"),
	};
	const events = rows(
		"SELECT agent,kind,text FROM events WHERE kind IN ('running','succeeded','stream') ORDER BY seq",
	);
	const leadStart = events.findLastIndex(
		(e) => e.agent === 0 && e.kind === "running",
	);
	const finalEvents = events.slice(leadStart + 1).filter((e) => e.agent === 0);
	const stream = finalEvents
		.filter((e) => e.kind === "stream")
		.map((e) => e.text)
		.join("");
	proof.adapterStreamMatchesResult =
		stream.length > 0 ? stream === runs[2].result : null;
	proof.successEventMatchesResult =
		finalEvents.find((e) => e.kind === "succeeded")?.text === runs[2].result;
	proof.parentContainsChildLabelOnly = proof.sameLabel && !proof.containsChild;
	stage = "fixture-integrity";
	proof.gitUnchanged =
		head === git("rev-parse", "HEAD") &&
		!git("status", "--porcelain", "--ignored", "--untracked-files=all");
	assert.ok(proof.gitUnchanged);
	stage = "unchanged-package";
	proof.asarUnchanged = sha(asar) === proof.asarSha256;
	assert.ok(proof.asarUnchanged);
	stage = "final-answer";
	assert.ok(proof.labelValid && proof.exactMatch);
} catch {
	fail();
} finally {
	stage = "stop";
	try {
		if (started && !terminal())
			await page
				.getByText("全体を停止", { exact: true })
				.click({ timeout: 5000 });
	} catch {
		fail();
	}
	db?.close();
	stage = "close";
	try {
		await app?.close();
	} catch {
		fail();
	}
	if (home) {
		stage = "chromium";
		try {
			proof.chromium = chromiumNetwork(
				readFileSync(join(home, "net.json"), "utf8"),
				control,
			);
			checkChromium(proof.chromium);
		} catch {
			fail();
		}
		stage = "cleanup";
		try {
			rmSync(home, { recursive: true, force: true });
			if (project) rmSync(project, { recursive: true, force: true });
		} catch {
			fail();
		}
	}
	proof.ok = proof.failures.length === 0;
	if (out) {
		try {
			writeFileSync(
				join(out, "live-pair.json"),
				JSON.stringify(proof, null, 2) + "\n",
			);
		} catch {
			stage = "output";
			fail();
			proof.ok = false;
		}
	}
	console.log(JSON.stringify(proof));
}

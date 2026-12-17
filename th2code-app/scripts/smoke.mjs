import { chromiumNetwork, checkChromium } from "./chromium-network.mjs";
import { _electron as electron } from "playwright";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
	globSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { fixture } from "./fixture.mjs";
import { createServer } from "node:http";
const netChecks = [];
const mode = process.argv[2] || "replay";
const project = fixture();
const home = mkdtempSync(join(tmpdir(), "th2-home-"));
const out = "artifacts/verification/";
const env = {
	...process.env,
	TH2_NODE: process.execPath,
	TH2_FIXTURE: project,
};
delete env.GEMINI_API_KEY;
delete env.TH2_GEMINI_SECONDARY_KEY;
const fault = mode === "fault";
const connections = mode === "connections";
if (connections) env.TH2_GEMINI_SECONDARY_KEY = "dummy-secondary";
const retry = mode === "retry";
if (retry) env.TH2_RETRY = "1";
const budget = mode === "budget";
const stopping = mode === "stop";
const approvals = stopping || mode === "approvals";
if (approvals) env.TH2_APPROVALS = "1";
else delete env.TH2_APPROVALS;
const pending = mode === "pending";
if (pending) env.TH2_PENDING = "1";
else delete env.TH2_PENDING;
const replay =
	approvals ||
	pending ||
	budget ||
	retry ||
	mode === "replay" ||
	fault ||
	connections;
if (fault) env.TH2_FAULT = "1";
if (replay) execFileSync(process.execPath, ["scripts/build.mjs", "replay"]);
const packaged = mode === "packaged";
const passive = packaged && process.argv.includes("--passive");
const label =
	(passive ? "passive-" : "") +
	(process.argv.includes("--history") ? "history" : mode);
const pattern = {
	darwin: "release/mac*/*.app/Contents/MacOS/th2code",
	win32: "release/win*unpacked/th2code.exe",
	linux: "release/linux*unpacked/th2code",
}[process.platform];
const binary = packaged
	? process.env.TH2_BINARY || globSync(pattern)[0]
	: undefined;
if (packaged) assert.ok(binary, "package binary");
const observations = [];
const dbFile = join(home, "sessions.db");
const old = new DatabaseSync(dbFile);
old.exec(
	"CREATE TABLE sessions(id TEXT PRIMARY KEY,project TEXT,task TEXT,members TEXT,status TEXT);PRAGMA user_version=0;",
);
const history = process.argv.includes("--history");
const task = "履歴の復元 甲乙";
const members = JSON.stringify(
	["lead", "implement"].map((role, i) => ({
		role,
		target: {
			provider: "codex",
			connectionId: "codex",
			modelId: "sample-" + i,
		},
		seconds: 60,
		paths: [],
	})),
);
if (history) {
	assert.ok(packaged);
	for (const status of ["succeeded", "running"])
		old
			.prepare("INSERT INTO sessions VALUES (?,?,?,?,?)")
			.run(status, project, task + status, members, status);
}
const legacyRows = history
	? old.prepare("SELECT * FROM sessions ORDER BY id").all()
	: [];
old.close();
const snapshot = history ? readFileSync(dbFile) : null;
let rollback = false;
async function checkScreens(page, controls) {
	for (const [width, height] of [[1370, 880], [760, 560]]) {
		await page.setViewportSize({ width, height });
		for (const colorScheme of ["light", "dark"]) {
			await page.emulateMedia({ colorScheme });
			if (approvals) {
				await page.locator(".log").scrollIntoViewIfNeeded();
				await page.getByRole("button", { name: /承認待ち 2件/ }).press("Enter");
				assert.equal(await page.locator("#approval-list:focus").count(), 1);
			}
			await page.screenshot({ path: out + mode + "-" + width + "-" + colorScheme + ".png" });
			for (const control of controls) {
				const visible = await control.evaluate(el => {
					const { left, top, right, bottom } = el.getBoundingClientRect();
					return [left + 5, right - 5].every(x =>
						[top + 5, bottom - 5].every(y => el.contains(document.elementFromPoint(x, y))));
				});
				assert.ok(visible, width + " " + await control.innerText());
			}
		}
	}
}

async function launch(again) {
	let control = null;
	const log = join(home, "control-" + Number(again) + ".json");
	const app = await electron.launch({
		chromiumSandbox: true,
		executablePath: binary ? resolve(binary) : undefined,
		args: [
			"--log-net-log=" + log,
			"--user-data-dir=" + home,
			...(packaged ? [] : [replay ? resolve(".audit/replay/main.cjs") : "."]),
		],
		env,
		timeout: 20000,
	});
	try {
		const page = await app.firstWindow({ timeout: 12000 });
		assert.equal(
			await app.evaluate(({ session }) =>
				session.defaultSession.isSpellCheckerEnabled(),
			),
			false,
		);
		page.setDefaultTimeout(10000);
		page.on("pageerror", (e) => console.error(e.message));
		page.on("request", (r) => {
			if (/^https?:/.test(r.url()))
				observations.push(new URL(r.url()).hostname);
		});
		await page.getByText("再確認", { exact: true }).first().waitFor();
		assert.equal(
			await page.getByText("再確認", { exact: true }).count(),
			connections ? 5 : 4,
		);
		assert.equal(await page.evaluate(() => typeof window.require), "undefined");
		if (history) {
			for (const status of ["succeeded", "running"])
				await page.getByText(task + status, { exact: true }).waitFor();
			await page.getByText(task + "running", { exact: true }).click();
			await page.getByRole("tab", { name: /#1 実装/ }).click();
			const input = page.getByPlaceholder(/例: label/);
			await input.fill("日本語のテスト");
			assert.equal(await input.inputValue(), "日本語のテスト");
		}
		const denied = await page.evaluate(
			() =>
				new Promise((resolve) => {
					window.addEventListener(
						"securitypolicyviolation",
						(e) => resolve(e.effectiveDirective),
						{ once: true },
					);
					fetch("http://127.0.0.1:1/control").catch(() => {});
				}),
		);
		assert.equal(denied, "connect-src");
		if (replay && !again) {
			for (let i = 0; i < 4; i++)
				await page
					.locator("article.conn")
					.nth(i)
					.getByRole("button", { name: "再確認", exact: true })
					.click();
			await page
				.getByText(/モデル 1 件/)
				.nth(3)
				.waitFor();
			await page.getByText("4者協働（親: Codex）", { exact: true }).click();
			if (connections) {
				const cards = page.locator("article.conn");
				const extra = cards.nth(4);
				await extra.getByText("再確認", { exact: true }).click();
				await extra.getByText(/モデル 1 件/).waitFor();
				const selects = page
					.locator("article.member")
					.nth(2)
					.locator(".grid2 select");
				await selects.nth(0).selectOption("gemini-secondary");
				assert.equal(await selects.nth(1).inputValue(), "gemini-api-local");
				await cards.nth(2).getByText("切断", { exact: true }).click();
				await cards
					.nth(2)
					.getByText(/モデル 0 件/)
					.waitFor();
				assert.equal(await selects.nth(0).inputValue(), "gemini-secondary");
				assert.equal(await selects.nth(1).inputValue(), "gemini-api-local");
			}
			const input = page.getByPlaceholder(/例: label/);
			await input.fill(readFileSync(join(project, "USER-TASK.md"), "utf8"));
			await input.dispatchEvent("compositionstart");
			await input.press("Control+Enter");
			await input.dispatchEvent("compositionend");
			await input.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, repeat: true });
			await input.dispatchEvent("keydown", { key: "Enter", metaKey: true, keyCode: 229 });
			await input.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, shiftKey: true });
			assert.equal(await page.getByRole("tab").count(), 0);
			if (budget) {
				await page.getByLabel("依頼ごとの予算").click();
				const submit = page.getByText("この担当で実行開始");
				await page.getByLabel("実行回数", { exact: true }).fill("4");
				await submit.click();
				await page
					.getByText(/合算予算超過/)
					.first()
					.waitFor({ timeout: 5000 });
				assert.equal(await page.getByRole("tab").count(), 0);
				await page.getByText("予算を見直す").press("Enter");
				assert.equal(await page.locator("#budget:focus").count(), 1);
				await page.getByLabel("実行回数", { exact: true }).fill("5");
				await page.getByLabel("合計時間（秒）").fill("3600");
				await page.getByLabel("合計ターン数", { exact: true }).fill("5");
				await page.getByLabel("合計トークン数", { exact: true }).fill("100");
				const strict = page.getByLabel("トークン上限の保証を必須にする");
				await strict.check();
				await submit.click();
				await page
					.getByText(/厳格なトークン上限を保証できる接続/)
					.first()
					.waitFor({ timeout: 5000 });
				assert.equal(await page.getByRole("tab").count(), 0);
				await strict.uncheck();
				await page.getByLabel("合計トークン数", { exact: true }).fill("");
			}
			if (approvals) {
				const region = page.getByRole("region", { name: "承認待ち" });
				assert.equal(await region.getAttribute("aria-live"), "polite");
				assert.equal(await region.getByRole("article").count(), 0);
			}
			if (fault) await input.press("Control+Enter");
			else await page.getByText("この担当で実行開始").click();
		}
		if (approvals && !again) {
			const cards = page.locator("article.approval");
			await cards.nth(1).waitFor();
			const first = cards.filter({ hasText: "#1 実装" });
			const second = cards.filter({ hasText: "#2 テスト" });
			assert.equal(
				await first.locator(".approval-text").innerText(),
				"実装の変更",
			);
			assert.equal(
				await second.locator(".approval-text").innerText(),
				"試験の変更",
			);
			const region = page.getByRole("region", { name: "承認待ち" });
			assert.equal(await region.getByRole("article").count(), 2);
			async function checkActions(agent, request) {
				const target = `${agent}.*${request}`;
				const card = region.getByRole("article", { name: new RegExp(target) });
				const action = (option) =>
					card.getByRole("button", { name: new RegExp(`^${option}.*${target}`) });
				assert.equal(await action("拒否").innerText(), "拒否");
				const proceed = action("続行");
				assert.equal(await proceed.innerText(), "続行");
				return proceed;
			}
			const implement = await checkActions("#1 実装", "実装の変更");
			const test = await checkActions("#2 テスト", "試験の変更");
			if (!stopping) {
				const jump = page.getByRole("button", { name: /承認待ち 2件/ });
				const stop = page.getByRole("button", { name: "全体を停止" });
				await checkScreens(page, [jump, stop, implement, first.getByText("拒否")]);
			}
			const state = () =>
				page.evaluate(() => window.th2.send({ type: "state" }));
			const { asks } = await state();
			assert.equal(asks.length, 2);
			const id = asks.find((a) => a.agent === 1).id;
			const other = asks.find((a) => a.agent === 2).id;
			assert.notEqual(id, other);
			await page
				.locator(".approvals")
				.screenshot({
					path: out + (stopping ? "stop-cards.png" : "approval-cards.png"),
				});
			if (stopping) {
				await page.getByRole("tab", { name: "#1 実装" }).click();
				await page.getByRole("button", { name: "この子を停止" }).click();
			} else await implement.press("Enter");
			await first.waitFor({ state: "detached" });
			await assert.rejects(
				page.evaluate(
					(id) => window.th2.send({ type: "reply", id, option: "続行" }),
					id,
				),
				/確認は無効/,
			);
			assert.deepEqual(
				(await state()).asks.map((a) => a.id),
				[other],
			);
			if (stopping) {
				await page.getByRole("button", { name: "全体を停止" }).click();
			} else await test.press("Space");
			await second.waitFor({ state: "detached" });
		}
		if (budget && again) {
			assert.equal(
				await page.getByLabel("実行回数", { exact: true }).inputValue(),
				"5",
			);
			assert.equal(
				await page.getByLabel("合計時間（秒）").inputValue(),
				"3600",
			);
			assert.equal(
				await page.getByLabel("合計ターン数", { exact: true }).inputValue(),
				"5",
			);
		}
		if (connections && again) {
			await page.locator("article.member").nth(2).waitFor();
			assert.equal(
				await page
					.locator("article.member")
					.nth(2)
					.locator(".grid2 select")
					.first()
					.inputValue(),
				"gemini-secondary",
			);
		}
		if (stopping) {
			await page.getByText("停止済み", { exact: true }).first().waitFor();
			assert.equal(await page.locator("article.approval").count(), 0);
			assert.doesNotMatch(
				readFileSync(join(project, "src/label.js"), "utf8"),
				/value.trim/,
			);
		} else if (pending) {
			await page
				.getByText(/確認が完了していません|検証完了 node --test exit 0/)
				.first()
				.waitFor({ timeout: 10000 });
			assert.doesNotMatch(
				readFileSync(join(project, "src/label.js"), "utf8"),
				/value.trim/,
				"A16_PENDING_APPLIED",
			);
			await page
				.getByText(/確認が完了していません/)
				.first()
				.waitFor();
		} else if (fault) {
			const back = page.getByText("依頼欄へ戻る");
			await back.waitFor();
			if (!again) {
				await checkScreens(page, [back]);
				await back.press("Enter");
				assert.equal(await page.locator("#task:focus").count(), 1);
			} else {
				const follow = page.getByPlaceholder(/このテストの目的/);
				await follow.fill("追加質問");
				await follow.dispatchEvent("compositionstart");
				await follow.press("Enter");
				await follow.dispatchEvent("compositionend");
				await follow.press("Shift+Enter");
				await follow.press("Control+Enter");
				await follow.dispatchEvent("keydown", { key: "Enter", repeat: true });
				await follow.dispatchEvent("keydown", { key: "Enter", isComposing: true });
				assert.equal(await page.locator(".banner-error").count(), 0);
				await follow.press("Enter");
				await page.getByText("接続欄へ").press("Enter");
				assert.equal(await page.locator("#probe-codex:focus").count(), 1);
				assert.equal(await follow.inputValue(), "追加質問");
			}
			await page
				.getByText(/統合テスト失敗/)
				.first()
				.waitFor();
			assert.doesNotMatch(
				readFileSync(join(project, "src/label.js"), "utf8"),
				/value.trim/,
			);
		} else if (replay) {
			if (retry && !again)
				await page.getByRole("button", { name: "この子だけ再試行" }).click();
			await page
				.locator(".event-text", {
					hasText: /^【ホスト実測】\n[\s\S]+\n【親モデルの回答】\n検証完了 node --test exit 0$/,
				})
				.waitFor();
			await page.getByRole("tab", { name: "#1 実装" }).click();
			if (connections) {
				if (!again) {
					await page
						.getByPlaceholder("例: このテストの目的は何ですか")
						.fill("変更点は？");
					await page.getByRole("button", { name: "送信", exact: true }).click();
				}
				await page.getByText("追加回答を確認", { exact: true }).waitFor();
				assert.equal(
					await page
						.getByRole("tab", { name: "#1 実装" })
						.getAttribute("aria-selected"),
					"true",
				);
				assert.equal(
					await page.locator('.session-list [role="option"]').count(),
					1,
				);
			}
			await page.getByRole("tab", { name: "すべて" }).click();
			assert.match(
				readFileSync(join(project, "src/label.js"), "utf8"),
				/value.trim/,
			);
		}
		if (!passive) {
			const server = createServer((_req, res) => res.end("control"));
			await new Promise((r) => server.listen(0, "127.0.0.1", r));
			try {
				control =
					"http://127.0.0.1:" +
					server.address().port +
					"/th2-observation-control";
				await assert.rejects(
					app.evaluate(
						async ({ session }, url) =>
							await (
								await session.fromPartition("isolated-control").fetch(url)
							).text(),
						control,
					),
					/ERR_NAME_NOT_RESOLVED/,
				);
			} finally {
				server.close();
			}
		}
		await page.screenshot({
			path: out + label + ".png",
		});
		await page.setViewportSize({ width: 820, height: 760 });
		await page.emulateMedia({ colorScheme: "dark" });
		await page.screenshot({
			path: out + label + "-dark.png",
		});
	} catch (e) {
		const p = app.windows()[0];
		if (p) console.error((await p.locator("body").innerText()).slice(-900));
		throw e;
	} finally {
		await app.close();
	}
	const raw = readFileSync(log, "utf8");
	const report = chromiumNetwork(raw, control);
	checkChromium(report, !passive);
	netChecks.push({
		control: passive
			? "no isolated request"
			: "blocked loopback request visible",
		...report,
	});
}
const failures = [];
let db;
try {
	await launch(false);
	await launch(true);
	db = new DatabaseSync(dbFile, { readOnly: true });
	assert.equal(db.prepare("pragma user_version").get().user_version, 1);
	if (history) {
		assert.deepEqual(
			db
				.prepare("SELECT * FROM sessions ORDER BY id")
				.all()
				.map((r) => ({ ...r })),
			["running", "succeeded"].map((id) => ({
				id,
				project,
				task: task + id,
				members,
				status: id === "running" ? "interrupted" : id,
			})),
		);
		assert.equal(
			db.prepare("pragma integrity_check").get().integrity_check,
			"ok",
		);
	}
	const events = db
		.prepare("select agent,seq,kind from events order by seq")
		.all();
	if (replay)
		assert.equal(
			events.filter((e) => e.kind === "applied").length,
			fault || pending || stopping ? 0 : 1,
		);
	if (stopping) {
		assert.deepEqual(
			db
				.prepare("select state from approvals")
				.all()
				.map((r) => r.state),
			["expired", "expired"],
		);
		assert.deepEqual(
			db
				.prepare("select status from sessions")
				.all()
				.map((r) => r.status),
			["cancelled"],
		);
		assert.deepEqual(
			db
				.prepare("select agent,status from runs order by agent")
				.all()
				.map((r) => [r.agent, r.status]),
			[
				[0, "succeeded"],
				[1, "cancelled"],
				[2, "cancelled"],
			],
		);
	}
	if (pending) {
		assert.equal(
			db.prepare("select state from approvals").get().state,
			"expired",
		);
		assert.equal(
			db.prepare("select status from sessions").get().status,
			"failed",
		);
	}
	if (budget) {
		assert.equal(db.prepare("select count(*) n from sessions").get().n, 1);
		assert.equal(db.prepare("select count(*) n from runs").get().n, 5);
		assert.equal(
			db
				.prepare(
					"select count(*) n from events where kind='usage' and text like '%不明%'",
				)
				.get().n,
			5,
		);
		assert.match(
			db.prepare("select text from events where kind='budget'").get().text,
			/5\/5回・3600\/3600秒・5\/5ターン/,
		);
	}
	db.close();
	db = undefined;
	if (history) {
		// A rollback uses an isolated, pre-upgrade copy. Never overwrite the migrated DB.
		const restored = join(home, "restored-v0.db");
		writeFileSync(restored, snapshot, { flag: "wx", mode: 0o600 });
		const legacy = new DatabaseSync(restored, { readOnly: true });
		try {
			assert.equal(
				legacy.prepare("pragma integrity_check").get().integrity_check,
				"ok",
			);
			assert.equal(legacy.prepare("pragma user_version").get().user_version, 0);
			assert.deepEqual(
				legacy.prepare("SELECT * FROM sessions ORDER BY id").all(),
				legacyRows,
			);
			assert.deepEqual(
				legacy
					.prepare("select name from sqlite_master where type='table'")
					.all()
					.map((r) => r.name),
				["sessions"],
			);
			rollback = true;
		} finally {
			legacy.close();
		}
	}
	assert.deepEqual(
		observations.filter((h) => h !== "127.0.0.1"),
		[],
	);
	writeFileSync(
		out + label + ".json",
		JSON.stringify(
			{
				mode,
				netChecks,
				restart: true,
				history,
				...(history ? { rollbackFromOfflineSnapshot: rollback } : {}),
				events,
				csp: "connect-src blocked local control",
				rendererObservedHosts: observations,
			},
			null,
			2,
		),
	);
} catch (error) {
	failures.push(error);
} finally {
	try {
		db?.close();
	} catch (error) {
		failures.push(error);
	}
	for (const folder of [home, project]) {
		try {
			rmSync(folder, {
				recursive: true,
				force: true,
				maxRetries: process.platform === "win32" ? 8 : 0,
				retryDelay: 150,
			});
		} catch (error) {
			failures.push(error);
		}
	}
}
if (failures.length === 1) throw failures[0];
if (failures.length) throw new AggregateError(failures, "desktop smoke and cleanup");
console.log("desktop PASS", mode);

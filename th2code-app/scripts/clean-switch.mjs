import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	createReadStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron } from "playwright";

const { TH2_BINARY: binary, TH2_PROOF: out } = process.env;
assert.ok(binary && isAbsolute(binary) && out);
assert.ok(["darwin", "linux"].includes(process.platform));
mkdirSync(out, { recursive: true });
const env = { ...process.env };
for (const key of Object.keys(env))
	if (
		/^(TH2_|GEMINI_|ELECTRON_RUN_AS_NODE|ELECTRON_DISABLE_SANDBOX|NODE_OPTIONS)/.test(
			key,
		)
	)
		delete env[key];

async function hash(file) {
	const digest = createHash("sha256");
	for await (const chunk of createReadStream(file)) digest.update(chunk);
	return digest.digest("hex");
}
const asar = join(
	dirname(realpathSync(binary)),
	process.platform === "darwin" ? "../Resources" : "resources",
	"app.asar",
);
const [binarySha256, asarSha256] = await Promise.all([
	hash(binary),
	existsSync(asar) ? hash(asar) : null,
]);
const proof = {
	platform: process.platform,
	runnerArch: process.arch,
	binarySha256,
	asarSha256,
};
const task = "子エージェントの履歴";
const messages = ["親の記録", "実装の記録", "テストの記録"];

function seed(file) {
	const db = new DatabaseSync(file);
	try {
		db.exec(`CREATE TABLE sessions(id TEXT PRIMARY KEY,project TEXT,task TEXT,members TEXT,status TEXT);
			CREATE TABLE events(eventId TEXT PRIMARY KEY,sessionId TEXT,agent INTEGER,seq INTEGER,kind TEXT,text TEXT, UNIQUE(sessionId,seq));
			PRAGMA user_version=0;`);
		const members = ["lead", "implement", "test"].map((role, i) => ({
			role,
			target: {
				provider: "codex",
				connectionId: "codex",
				modelId: "sample-" + i,
			},
			seconds: 60,
			paths: [],
		}));
		db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?)").run(
			"demo",
			"デモ",
			task,
			JSON.stringify(members),
			"succeeded",
		);
		const insert = db.prepare("INSERT INTO events VALUES (?,?,?,?,?,?)");
		messages.forEach((text, i) =>
			insert.run("event-" + i, "demo", i, i + 1, "message", text),
		);
	} finally {
		db.close();
	}
}

async function inspect(history) {
	const home = mkdtempSync(join(tmpdir(), "th2-clean-switch-"));
	const file = join(home, "sessions.db");
	const result = {};
	try {
		assert.deepEqual(readdirSync(home), []);
		if (history) seed(file);
		result.dbBeforeLaunch = existsSync(file);
		assert.equal(result.dbBeforeLaunch, history);
		const app = await electron.launch({
			executablePath: binary,
			chromiumSandbox: true,
			args: ["--user-data-dir=" + home],
			env,
			timeout: 30000,
		});
		try {
			const info = await app.evaluate(({ app }) => ({
				home: app.getPath("userData"),
				arch: process.arch,
				packaged: app.isPackaged,
			}));
			assert.ok(info.packaged);
			assert.equal(realpathSync(info.home), realpathSync(home));
			result.userDataMatched = true;
			result.appArch = info.arch;
			const page = await app.firstWindow({ timeout: 20000 });
			page.setDefaultTimeout(12000);
			if (!history) {
				await page.getByText("まだ実行がありません", { exact: true }).waitFor();
				const cards = page.locator("article.conn");
				await cards.nth(3).waitFor();
				result.connections = (
					await cards.locator(".conn-top strong").allInnerTexts()
				).sort();
				assert.deepEqual(result.connections, [
					"Antigravity",
					"Claude Code",
					"Codex",
					"Gemini API",
				]);
				assert.equal(
					await cards
						.getByRole("button", { name: "再確認", exact: true })
						.count(),
					4,
				);
				await page.screenshot({ path: join(out, "clean.png") });
			} else {
				await page.getByText(task, { exact: true }).click();
				const logs = page.locator(".log .event-text");
				await logs.nth(2).waitFor();
				assert.deepEqual(await logs.allInnerTexts(), messages);
				result.views = [];
				for (const [width, colorScheme] of [
					[820, "light"],
					[1440, "dark"],
				]) {
					const height = 900;
					await page.setViewportSize({ width, height });
					await page.emulateMedia({ colorScheme });
					assert.ok(
						await page.evaluate(
							({ width, height, colorScheme }) =>
								innerWidth === width &&
								innerHeight === height &&
								matchMedia("(prefers-color-scheme: " + colorScheme + ")")
									.matches,
							{ width, height, colorScheme },
						),
					);
					await page.getByRole("tab", { name: "すべて", exact: true }).click();
					await logs.nth(2).waitFor();
					const steps = [];
					for (const agent of [1, 2, 1]) {
						const tab = page.getByRole("tab", {
							name: agent === 1 ? "#1 実装" : "#2 テスト",
							exact: true,
						});
						await tab.click();
						await logs.filter({ hasText: messages[agent] }).waitFor();
						assert.equal(await tab.getAttribute("aria-selected"), "true");
						assert.equal(
							await page.getByRole("tab", { selected: true }).count(),
							1,
						);
						assert.deepEqual(await logs.allInnerTexts(), [messages[agent]]);
						await logs.first().scrollIntoViewIfNeeded();
						const historyBounds = await page
							.locator(".session.selected")
							.evaluate((button) => {
								const list = button
									.closest(".session-list")
									.getBoundingClientRect();
								const row = button.getBoundingClientRect();
								return {
									listHeight: list.height,
									rowHeight: row.height,
									offset: row.top - list.top,
								};
							});
						const { listHeight, rowHeight, offset } = historyBounds;
						assert.ok(
							rowHeight > 0 &&
								offset >= -0.5 &&
								offset + rowHeight <= listHeight + 0.5,
							"History row clipped: " + JSON.stringify(historyBounds),
						);
						const png =
							"switch-" + colorScheme + "-" + (steps.length + 1) + ".png";
						await page.screenshot({ path: join(out, png) });
						steps.push({
							selected: agent,
							historyBounds,
							visible: await logs.first().innerText(),
							png,
						});
					}
					result.views.push({ width, height, colorScheme, steps });
				}
			}
		} finally {
			await app.close();
		}
		const db = new DatabaseSync(file, { readOnly: true });
		try {
			result.dbVersion = db.prepare("PRAGMA user_version").get().user_version;
			result.sessions = db.prepare("SELECT count(*) n FROM sessions").get().n;
			assert.equal(result.dbVersion, 1);
			assert.equal(result.sessions, Number(history));
		} finally {
			db.close();
		}
		return result;
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

proof.clean = await inspect(false);
proof.history = await inspect(true);
writeFileSync(
	join(out, "clean-switch.json"),
	JSON.stringify(proof, null, 2) + "\n",
);
console.log("clean-switch PASS");

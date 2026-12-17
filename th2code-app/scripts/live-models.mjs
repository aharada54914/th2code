// TH2_BINARY=<packaged executable> TH2_PROOF=<directory> node scripts/live-models.mjs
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

const proof = {
	platform: process.platform,
	arch: process.arch,
	mode: "models-only",
	providers: {},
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
	home = mkdtempSync(join(tmpdir(), "th2-models-"));
	const env = { ...process.env };
	for (const key of Object.keys(env))
		if (
			/^(TH2_|GEMINI_|GOOGLE_|OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|AGY_|NODE_OPTIONS|ELECTRON_)/.test(
				key,
			)
		)
			delete env[key];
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
	const page = await app.firstWindow({ timeout: 15000 });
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
		control =
			"http://127.0.0.1:" + server.address().port + "/th2-models-control";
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
	for (const provider of ["codex", "claude-code", "antigravity"]) {
		stage = "probe-" + provider;
		try {
			const card = page
				.locator("article.conn")
				.filter({
					has: page.getByText("connectionId: " + provider, { exact: true }),
				});
			const badge = card.locator(".badge");
			await card.getByText("未確認", { exact: true }).waitFor();
			await card.getByRole("button", { name: "再確認", exact: true }).click();
			await badge.filter({ hasNotText: /^(未確認|取得中)$/ }).waitFor();
			await card.getByRole("button", { name: "再確認", exact: true }).waitFor();
			const health = (await badge.innerText()).trim();
			const expected =
				provider === "antigravity"
					? process.platform === "darwin" || (process.platform === "win32" && process.arch === "x64")
						? "ACP 接続済み・公式 CLI の権限で実行"
						: "ACP 接続済み・候補のみ。Antigravity の実行は macOS と Windows x64 に対応しています。"
					: "候補取得済み・利用権未確認";
			const count = Number(
				(await card.innerText()).match(/モデル\s+(\d+)\s+件/)?.[1],
			);
			proof.providers[provider] = {
				count,
				health:
					health === expected
						? expected
						: health === "候補なし"
							? "候補なし"
							: "接続未確認",
			};
			assert.ok(health === expected && count > 0);
		} catch {
			fail();
		}
	}
	stage = "unchanged-package";
	assert.equal(sha(asar), proof.asarSha256);
} catch {
	fail();
} finally {
	stage = "close";
	try {
		await app?.close();
	} catch {
		fail();
	}
	if (home) {
		stage = "no-runs";
		try {
			const db = new DatabaseSync(join(home, "sessions.db"), {
				readOnly: true,
			});
			try {
				proof.sessions = db
					.prepare("SELECT count(*) AS n FROM sessions")
					.get().n;
				proof.runs = db.prepare("SELECT count(*) AS n FROM runs").get().n;
				assert.ok(proof.sessions === 0 && proof.runs === 0);
			} finally {
				db.close();
			}
		} catch {
			fail();
		}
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
		} catch {
			fail();
		}
	}
	proof.ok = proof.failures.length === 0;
	if (out) {
		try {
			writeFileSync(
				join(out, "live-models.json"),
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

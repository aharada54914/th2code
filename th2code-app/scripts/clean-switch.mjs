import {
  openProviders,
  verifyProviders,
  verifyEmpty,
  selectThread,
  newDraft,
} from "./packaged-web-ui.mjs";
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
  if (/^(TH2_|GEMINI_|ELECTRON_RUN_AS_NODE|ELECTRON_DISABLE_SANDBOX|NODE_OPTIONS)/.test(key))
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
    messages.forEach((text, i) => {
      insert.run("event-" + i, "demo", i, i + 1, "assistant", text);
    });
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
        await verifyEmpty(page);
        await openProviders(page);
        result.connections = await verifyProviders(page);
        assert.deepEqual(result.connections, ["antigravity", "claude-code", "codex", "gemini-api"]);
        assert.equal(result.connections.length, 4);
        await page.screenshot({ path: join(out, "clean.png") });
      } else {
        const historyRow = await selectThread(page, task);
        const timeline = page.locator("[data-chat-column]");
        const formatted = messages.map((m, i) =>
          i ? "[" + (i === 1 ? "implement" : "test") + " #" + i + "] " + m : m,
        );
        const logs = formatted.map((m) => timeline.getByText(m, { exact: true }));
        async function revealMessages() {
          await timeline.getByText(task, { exact: true }).first().waitFor();
          for (const log of logs) await log.waitFor();
          const replies = timeline.locator('[data-message-role="assistant"]');
          assert.equal(await replies.count(), formatted.length);
          assert.deepEqual(
            await replies.evaluateAll(
              (rows, texts) =>
                rows.map((row) => texts.find((text) => row.innerText.includes(text))),
              formatted,
            ),
            formatted,
          );
          assert.deepEqual(await Promise.all(logs.map((log) => log.innerText())), formatted);
        }
        await revealMessages();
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
                matchMedia("(prefers-color-scheme: " + colorScheme + ")").matches,
              { width, height, colorScheme },
            ),
          );
          await revealMessages();
          const steps = [];
          for (const agent of [1, 2, 1]) {
            const name =
              "#" + agent + " " + (agent === 1 ? "implement" : "test") + " · sample-" + agent;
            const tab = timeline.getByRole("button", { name, exact: true });
            await tab.click();
            assert.ok(await tab.evaluate((el) => el === document.activeElement));
            await timeline
              .getByText("追加質問の宛先 · #" + agent + " codex / codex / sample-" + agent, {
                exact: true,
              })
              .waitFor();
            assert.equal(await tab.getAttribute("aria-pressed"), "true");
            assert.equal(
              await timeline
                .locator('button[aria-pressed="true"]')
                .filter({ hasText: /^#\d+ / })
                .count(),
              1,
            );
            await revealMessages();
            assert.equal(await logs[agent].innerText(), formatted[agent]);
            await logs[agent].scrollIntoViewIfNeeded();
            const historyBounds = await historyRow
              .and(page.locator('[aria-current="page"]'))
              .evaluate((button) => {
                let viewport = button.parentElement;
                while (viewport && !/^(auto|scroll)$/.test(getComputedStyle(viewport).overflowY))
                  viewport = viewport.parentElement;
                if (!viewport) throw Error("Missing history viewport");
                const list = viewport.getBoundingClientRect();
                const row = button.getBoundingClientRect();
                return {
                  listHeight: list.height,
                  rowHeight: row.height,
                  offset: row.top - list.top,
                };
              });
            const { listHeight, rowHeight, offset } = historyBounds;
            assert.ok(
              rowHeight > 0 && offset >= -0.5 && offset + rowHeight <= listHeight + 0.5,
              "History row clipped: " + JSON.stringify(historyBounds),
            );
            const png = "switch-" + colorScheme + "-" + (steps.length + 1) + ".png";
            await page.screenshot({ path: join(out, png) });
            steps.push({
              selected: agent,
              historyBounds,
              recipientMessage: await logs[agent].innerText(),
              visible: formatted,
              png,
            });
          }
          result.views.push({ width, height, colorScheme, steps });
        }
        await newDraft(page);
        await page.keyboard.press("ControlOrMeta+k");
        const search = page.locator('[data-slot="command-dialog-popup"] input:focus');
        await search.waitFor();
        await search.fill(task);
        await page
          .locator('[data-slot="command-item"]')
          .filter({ hasText: task })
          .first()
          .waitFor();
        await page.keyboard.press("Enter");
        await historyRow.and(page.locator('[aria-current="page"]')).waitFor();
        await revealMessages();
        assert.deepEqual(await Promise.all(logs.map((log) => log.innerText())), formatted);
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
writeFileSync(join(out, "clean-switch.json"), JSON.stringify(proof, null, 2) + "\n");
console.log("clean-switch PASS");

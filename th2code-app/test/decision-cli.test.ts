import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const modes = [
  ...Array(6).fill("route"),
  ...Array(6).fill("rag"),
  "application/pdf",
  "image/png",
  "application/pdf",
  "image/png",
];
for (const [name, args, code, status] of [
  ["default", ["--live"], 0, "MEASURED"],
  ["one synthetic 401", ["--live"], 1, "PARTIAL_FAILURE"],
  ["no opt-in", [], 2, "NOT_RUN_NO_OPT_IN"],
  ["misspelled option", ["--live", "--av-onyl"], 2, "INVALID_ARGUMENTS"],
  ["duplicate option", ["--live", "--live"], 2, "INVALID_ARGUMENTS"],
  ["no key", ["--live"], 3, "BLOCKED_NO_KEY"],
  ["generator denied", ["--av-only", "--live"], 4, "BLOCKED_AV_GENERATION"],
] as const) {
  test("Decision 2 CLI offline: " + name, (t) => {
    const home = mkdtempSync(join(tmpdir(), "decision-cli-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const key = randomUUID();
    const child = spawnSync(
      process.execPath,
      [
        "--permission",
        "--allow-fs-read=*",
        "--allow-fs-write=" + home,
        "--import",
        "./test/decision-cli-transport.mjs",
        "scripts/live-decision.ts",
        ...args,
      ],
      {
        encoding: "utf8",
        timeout: 15000,
        env: {
          HOME: home,
          TMPDIR: home,
          TEMP: home,
          TMP: home,
          SystemRoot: process.env.SystemRoot,
          ...(code !== 3 ? { GEMINI_API_KEY: key } : {}),
          ...(code === 1 ? { SYNTHETIC_FAILURE: "1" } : {}),
        },
      },
    );
    assert.ifError(child.error);
    assert.equal(child.signal, null);
    assert.equal(child.status, code);
    assert.ok(!child.stdout.includes(key) && !child.stderr.includes(key));
    const report = JSON.parse(child.stdout);
    const transport = JSON.parse(child.stderr);
    const count = code < 2 ? 16 : 0;
    assert.equal(transport.net, false);
    assert.deepEqual(transport.modes, count ? modes : []);
    assert.deepEqual([report.status, report.evaluateCalls, report.sends], [status, count, count]);
    assert.ok(!child.stdout.includes("--av-onyl"));
    assert.ok(!readdirSync(home).some((p) => p.startsWith("decision-av-")));
    const normalized = createHash("sha256")
      .update(JSON.stringify(report, (k, v) => (k === "ms" || k === "totalMs" ? undefined : v)))
      .digest("hex");
    if (count) {
      assert.equal(report.googleRequests, 16);
      assert.deepEqual(report.googlePaths, ["POST /v1beta/decisions"]);
      const { difficulty, documents, attachments } = report;
      assert.deepEqual([difficulty.count, documents.count, attachments.count], [6, 6, 4]);
      assert.deepEqual(
        [difficulty.succeeded, documents.succeeded, attachments.succeeded],
        [6, code === 1 ? 5 : 6, 4],
      );
      assert.deepEqual(
        [difficulty.routedHeavyAt05, documents.keptAt07, attachments.keptAt07],
        [3, code === 1 ? 2 : 3, 2],
      );
      if (code === 1) {
        assert.equal(documents.rows[0].score, null);
        assert.equal(documents.rows[0].error, "Decision 2 への接続または判定に失敗しました");
        assert.equal(documents.analysis.observation, "保留: 観測不足");
      } else {
        // Pre-AV CLI (05d428a), omitting timings and zlib-dependent PNG sizes.
        const stable = JSON.stringify(report, (k, v) =>
          ["ms", "totalMs", "bytes"].includes(k) ? undefined : v,
        );
        assert.equal(
          createHash("sha256").update(stable).digest("hex"),
          "a511f38335c41da450ff4e66ca332ce2f32cf0c698a298cd27fbf86d0b9bcd2b",
        );
      }
    }
    t.diagnostic(
      JSON.stringify({
        name,
        exit: child.status,
        status: report.status,
        evaluate: report.evaluateCalls,
        intercepted: transport.modes.length,
        networkAllowed: transport.net,
        requests: transport.hash,
        report: normalized,
      }),
    );
  });
}

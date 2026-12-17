import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { describe, type TestContext } from "node:test";

const measured = "artifacts/verification/4395aa1/linux-network";
function verify(dir: string, expected: number) {
  const result = spawnSync(process.execPath, ["scripts/check-linux-observation.mjs", dir], {
    encoding: "utf8",
  });
  assert.equal(result.status, expected, result.stderr || result.stdout);
  if (expected) assert.match(result.stderr, /^FAIL /);
  else assert.equal(JSON.parse(result.stdout).result, "PASS");
}
function writeUnitInputs(dir: string) {
  const trace = (id: string) => ({
    traceFiles: 2,
    traceSha256: id.repeat(64),
    calls: { connect: 1, sendto: 0, sendmsg: 0, sendmmsg: 0 },
    resumed: 0,
    unfinished: 0,
    malformed: 0,
    unknownDestination: 0,
    loopback: 1,
    nonLoopback: 0,
    localSocket: 0,
  });
  function write(name: string, data: unknown) {
    writeFileSync(join(dir, name + ".json"), JSON.stringify(data));
  }
  write("linux-network", {
    platform: "linux",
    binary: "a".repeat(64),
    asar: "b".repeat(64),
    sandboxRequested: true,
    positiveControl: true,
    separateActiveChromiumControl: true,
    nestedNodeControl: trace("1"),
    checks: [
      { ...trace("2"), history: false },
      { ...trace("3"), history: true },
    ],
  });
  for (const history of [false, true]) {
    for (const passive of [false, true]) {
      const sample = { events: 1, controlSeen: !passive, externalURLs: 0, t3: false };
      write((passive ? "passive-" : "") + (history ? "history" : "packaged"), {
        mode: "packaged",
        history,
        restart: true,
        netChecks: [sample, sample],
      });
    }
  }
}

const mutations: [string, string, string, number | boolean, number?][] = [
  ["nested control absent", "linux-network", "nestedNodeControl.loopback", 0],
  ["positive control failed", "linux-network", "positiveControl", false],
  ["unfinished syscall", "linux-network", "checks.0.unfinished", 1],
  ["malformed syscall", "linux-network", "checks.1.malformed", 1],
  ["unparsed destination", "linux-network", "checks.1.unknownDestination", 1],
  ["missing classification", "linux-network", "checks.0.loopback", 0],
  ["duplicate history", "linux-network", "checks.0.history", true],
  ["active control absent on restart", "history", "netChecks.1.controlSeen", false],
  ["passive control contaminated", "passive-packaged", "netChecks.0.controlSeen", true],
  ["T3 detected", "passive-history", "netChecks.1.t3", true],
  ["unrelated Chromium URL", "packaged", "netChecks.0.externalURLs", 1, 0],
];
function observationTests(populate: (dir: string) => void) {
  function bundle(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), "th2-observation-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    populate(dir);
    return dir;
  }
  test("A10 valid Linux bundle", (t) => verify(bundle(t), 0));
  for (const [name, file, path, value, expected = 1] of mutations) {
    test(`A10 ${name}`, (t) => {
      const dir = bundle(t);
      const target = join(dir, `${file}.json`);
      const data = JSON.parse(readFileSync(target, "utf8"));
      const keys = path.split(".");
      const field = keys.pop();
      assert.ok(field);
      const row = keys.reduce((obj, key) => obj[key], data);
      row[field] = value;
      writeFileSync(target, JSON.stringify(data));
      verify(dir, expected);
    });
  }
  test("A10 non-loopback IP alone cannot identify T3", (t) => {
    const dir = bundle(t);
    const file = join(dir, "linux-network.json");
    const data = JSON.parse(readFileSync(file, "utf8"));
    data.checks[0].loopback--;
    data.checks[0].nonLoopback++;
    writeFileSync(file, JSON.stringify(data));
    verify(dir, 0);
  });
}
describe("unit inputs", () => observationTests(writeUnitInputs));
if (existsSync(measured)) {
  describe("measured Linux bundle", () =>
    observationTests((dir) => cpSync(measured, dir, { recursive: true })));
}

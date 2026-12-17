import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const measured = "artifacts/verification/4395aa1/linux-network";
function verify(dir: string, expected: number) {
	const result = spawnSync(
		process.execPath,
		["scripts/check-linux-observation.mjs", dir],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, expected, result.stderr || result.stdout);
	if (expected) assert.match(result.stderr, /^FAIL /);
	else assert.equal(JSON.parse(result.stdout).result, "PASS");
}
test("A10 measured Linux bundle", () => verify(measured, 0));

const mutations: [string, string, string, number | boolean, number?][] = [
	["nested control absent", "linux-network", "nestedNodeControl.loopback", 0],
	["positive control failed", "linux-network", "positiveControl", false],
	["unfinished syscall", "linux-network", "checks.0.unfinished", 1],
	["malformed syscall", "linux-network", "checks.1.malformed", 1],
	["unparsed destination", "linux-network", "checks.1.unknownDestination", 1],
	["missing classification", "linux-network", "checks.0.loopback", 0],
	["duplicate history", "linux-network", "checks.0.history", true],
	[
		"active control absent on restart",
		"history",
		"netChecks.1.controlSeen",
		false,
	],
	[
		"passive control contaminated",
		"passive-packaged",
		"netChecks.0.controlSeen",
		true,
	],
	["T3 detected", "passive-history", "netChecks.1.t3", true],
	["unrelated Chromium URL", "packaged", "netChecks.0.externalURLs", 1, 0],
];
for (const [name, file, path, value, expected = 1] of mutations) {
	test(`A10 ${name}`, (t) => {
		const dir = mkdtempSync(join(tmpdir(), "th2-observation-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		cpSync(measured, dir, { recursive: true });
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
	const dir = mkdtempSync(join(tmpdir(), "th2-observation-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	cpSync(measured, dir, { recursive: true });
	const file = join(dir, "linux-network.json");
	const data = JSON.parse(readFileSync(file, "utf8"));
	data.checks[0].loopback--;
	data.checks[0].nonLoopback++;
	writeFileSync(file, JSON.stringify(data));
	verify(dir, 0);
});

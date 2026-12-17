// Run from the test harness after the entire fixture tree has exited.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const lines = readFileSync(process.argv[2], "utf8").trim().split("\n");
const expected = Number(process.argv[3] ?? 1);
assert.ok(Number.isSafeInteger(expected) && expected > 0);
assert.ok(
	lines.filter((line) => line === "loaded").length >= expected,
	"Missing Node preload",
);
for (const line of lines) {
	if (line === "loaded") continue;
	assert.ok(
		/^(dns|https?|net|tls):(other|t3)$/.test(line),
		"Invalid Node observation",
	);
	assert.ok(!line.endsWith(":t3"), "T3 network attempt");
}

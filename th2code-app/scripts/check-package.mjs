import { listPackage, extractFile } from "@electron/asar";
import { readFileSync, writeFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const archive = process.argv[2];
const shipped = [
	"THIRD-PARTY.txt",
	"dist/index.html",
	"dist/main.cjs",
	"dist/preload.cjs",
	"dist/ui.css",
	"dist/ui.js",
];
const files = listPackage(archive)
	.map((p) => p.replaceAll("\\", "/").slice(1))
	.sort();
assert.deepEqual(files, [...shipped, "dist", "package.json"].sort());
for (const file of shipped)
	assert.deepEqual(extractFile(archive, file), readFileSync(file), file);
const meta = JSON.parse(extractFile(archive, "package.json"));
assert.equal(meta.main, "dist/main.cjs");
assert.deepEqual(Object.keys(meta.dependencies ?? {}), []);
execFileSync(process.execPath, ["scripts/privacy.mjs", archive], {
	stdio: "inherit",
});
writeFileSync(
	"artifacts/verification/asar.json",
	JSON.stringify(
		{
			files,
			sha256: createHash("sha256").update(readFileSync(archive)).digest("hex"),
			identical: true,
		},
		null,
		2,
	),
);

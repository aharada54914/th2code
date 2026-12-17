import { build } from "esbuild";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
const replay = process.argv[2] === "replay";
if (!replay) await import("./prepare-job.mjs");
const dir = replay ? ".audit/replay" : "dist";
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const options = {
	bundle: true,
	minify: true,
	legalComments: "eof",
	define: { "process.env.NODE_ENV": '"production"' },
};
for (const name of ["main", "preload"]) {
	const r = await build({
		...options,
		entryPoints: ["host/" + name + ".ts"],
		metafile: true,
		platform: "node",
		external: ["electron"],
		format: "cjs",
		outfile: dir + "/" + name + ".cjs",
		define: {
			"import.meta.dirname": "__dirname",
			TEST_PROJECT: replay ? "process.env.TH2_FIXTURE" : '""',
		},
		plugins: replay
			? [
					{
						name: "protocol",
						setup(b) {
							b.onResolve({ filter: /^\.\/providers\.ts$/ }, () => ({
								path: resolve("test/replay.ts"),
							}));
						},
					},
				]
			: [],
	});
	if (!replay)
		writeFileSync(
			"artifacts/verification/" + name + "-inputs.json",
			JSON.stringify(Object.keys(r.metafile.inputs), null, 2),
		);
}
const ui = await build({
	...options,
	entryPoints: ["renderer/main.tsx"],
	outfile: dir + "/ui.js",
	metafile: true,
});
if (!replay)
	writeFileSync(
		"artifacts/verification/ui-inputs.json",
		JSON.stringify(Object.keys(ui.metafile.inputs), null, 2),
	);
writeFileSync(
	dir + "/index.html",
	`<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'"><title>th2code</title><link rel="stylesheet" href="./ui.css"></head><body style="margin:0"><div id="root"></div><script src="./ui.js"></script></body></html>`,
);

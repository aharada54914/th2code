import { Engine } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { registry } from "../host/providers.ts";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const modelId = process.argv[2];
if (!modelId) throw Error("ChatGPT の使用モデルを明示してください");
const store = new Store(":memory:");
await new Engine(store, registry).execute(
	"",
	"No tools. Reply with only TH2_READY_42.",
	[
		{
			role: "lead",
			target: { connectionId: "codex", provider: "codex", modelId },
			paths: [],
			seconds: 70,
		},
	],
);
const status = store.sessions()[0].status;
const exact = store.events().at(-1)?.text.trim() === "TH2_READY_42";
writeFileSync(
	"artifacts/verification/live-codex.json",
	JSON.stringify(
		{ provider: "codex", modelId, status, exact, files: 0 },
		null,
		2,
	),
);
if (status !== "succeeded")
	console.error(store.events().at(-1)?.text.slice(0, 120));
assert.equal(status, "succeeded");
assert.ok(exact);

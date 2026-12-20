import assert from "node:assert/strict";
import test from "node:test";
import type { Target } from "../contract.ts";
import { triage } from "../host/triage.ts";

for (const [score, wanted, other] of [
  [0.5, "high", "low"],
  [0.49, "low", "high"],
] as const) {
  for (const offered of [[wanted], [other], []]) {
    test(`Decision 2 Antigravity ${wanted} / 提示 ${offered.join() || "なし"}`, async () => {
      const agy: Target = {
        provider: "antigravity",
        connectionId: "antigravity",
        modelId: "selected",
        effort: other,
      };
      const codex: Target = {
        provider: "codex",
        connectionId: "codex",
        modelId: "other",
      };
      const result = await triage(
        "synthetic",
        "offline",
        {
          role: "lead",
          paths: [],
          seconds: 60,
          target: wanted === "high" ? agy : codex,
        },
        { light: wanted === "low" ? agy : codex, documents: [], media: false },
        [],
        new AbortController().signal,
        async () => score,
        (target) => {
          assert.equal(target.provider, "antigravity");
          assert.equal(target.modelId, "selected");
          return offered;
        },
      );
      const supported = offered[0] === wanted;
      assert.equal(result.target.provider, "antigravity");
      assert.equal(result.target.effort, supported ? wanted : undefined);
      assert.equal(Object.hasOwn(result.target, "effort"), supported);
      assert.equal(agy.effort, other);
      const label = supported ? wanted : `公式既定（${wanted} 非対応）`;
      assert.ok(result.summary.includes(`antigravity / selected / ${label}`));
    });
  }
}

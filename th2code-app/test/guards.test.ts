import assert from "node:assert/strict";
import test from "node:test";
import { allowRendererRequest, canOfferRetry, withinBudget } from "../host/guards.ts";

test("reservation accepts equality but no overrun on any axis", () => {
  for (const turns of [255, 256, 257])
    for (const runs of [7, 8, 9])
      for (const seconds of [14399, 14400, 14401])
        assert.equal(
          withinBudget(turns, runs, seconds, 256, 8, 14400),
          turns !== 257 && runs !== 9 && seconds !== 14401,
        );
});

test("only an enabled retry with all three signals live can reach the database check", () => {
  for (let mask = 0; mask < 16; mask++)
    assert.equal(canOfferRetry(!!(mask & 1), !!(mask & 2), !!(mask & 4), !!(mask & 8)), mask === 1);
});

test("renderer requests match only the three exact local file URLs", () => {
  const files = ["file:///app/index.html", "file:///app/ui.js", "file:///app/ui.css"] as const;
  for (const url of files) assert.ok(allowRendererRequest(url, ...files));
  for (const url of [
    "https://ingest.t3.codes",
    "wss://relay.t3code.dev",
    "https://example.invalid/ui.js",
    "file:///app/ui.js?uid=1",
    "file:///app/preload.cjs",
    "file://remote/app/index.html",
  ])
    assert.equal(allowRendererRequest(url, ...files), false);
});

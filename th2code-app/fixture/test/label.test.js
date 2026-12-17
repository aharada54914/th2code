import test from "node:test";
import assert from "node:assert/strict";
import { normalizeLabel } from "../src/label.js";

test("keeps internal spaces and non-Latin text", () => {
  assert.equal(normalizeLabel("設計  A"), "設計  A");
});
test("keeps type checking", () => {
  assert.throws(() => normalizeLabel(null), TypeError);
});

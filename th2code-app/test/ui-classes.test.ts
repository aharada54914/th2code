import assert from "node:assert/strict";
import test from "node:test";
import { cn } from "../renderer/lib/utils.ts";

test("session and agent state classes ignore inactive conditions", () => {
  assert.equal(cn("session", false), "session");
  assert.equal(cn("tab", "selected"), "tab selected");
  assert.equal(cn("badge", "status-waiting_children"), "badge status-waiting_children");
  assert.equal(cn("", false, undefined, null), "");
});

test("UI control classes retain local overrides and order", () => {
  assert.equal(
    cn("h-8.5 w-full", false, "h-7 text-xs", undefined, "btn btn-primary"),
    "w-full h-7 text-xs btn btn-primary",
  );
  assert.equal(cn("h-7 hover:h-8.5 md:h-9", "h-8.5 hover:h-6"), "md:h-9 h-8.5 hover:h-6");
});

test("custom font sizes and composer images override independently of colors", () => {
  for (const size of ["text-2xs", "text-3xs", "text-4xs", "text-5xs"]) {
    assert.equal(cn("text-sm text-white", size), `text-white ${size}`);
  }
  assert.equal(
    cn("bg-composer-seam-below bg-background", "bg-composer-seam-above"),
    "bg-background bg-composer-seam-above",
  );
});

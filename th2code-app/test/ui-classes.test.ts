import assert from "node:assert/strict";
import test from "node:test";
import { cn } from "../renderer/lib/utils.ts";

test("session and agent state classes ignore inactive conditions", () => {
	assert.equal(cn("session", false), "session");
	assert.equal(cn("tab", "selected"), "tab selected");
	assert.equal(
		cn("badge", "status-waiting_children"),
		"badge status-waiting_children",
	);
	assert.equal(cn("", false, undefined, null), "");
});

test("UI control classes retain local overrides and order", () => {
	assert.equal(
		cn("h-8.5 w-full", false, "h-7 text-xs", undefined, "btn btn-primary"),
		"h-8.5 w-full h-7 text-xs btn btn-primary",
	);
});

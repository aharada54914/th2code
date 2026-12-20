import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test(
  "A10 two CLI canaries are blocked before spawn and before stdin write/end",
  {
    skip: process.platform === "win32",
  },
  () => {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/live-cli-boundary.ts", "--control-only"],
      { encoding: "utf8", timeout: 10000, env: { PATH: process.env.PATH } },
    );
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), {
      blockedControls: 8,
      forwardedControlBytes: 0,
    });
  },
);

test(
  "A10 Codex inference rejects unrelated prompts and detects both keys in JSON and binary evidence",
  {
    skip: process.platform === "win32",
  },
  () => {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/live-cli-boundary.ts", "--infer-control"],
      { encoding: "utf8", timeout: 10000, env: { PATH: process.env.PATH } },
    );
    assert.equal(result.status, 0);
    assert.deepEqual(
      result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
      [{ blockedControls: 8, forwardedControlBytes: 0 }, { blockedStorageControls: 4 }],
    );
  },
);

test(
  "A10 Claude inference blocks arbitrary input and a duplicate turn before forwarding",
  {
    skip: process.platform === "win32",
  },
  () => {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/live-cli-boundary.ts", "--claude-control"],
      { encoding: "utf8", timeout: 10000, env: { PATH: process.env.PATH } },
    );
    assert.equal(result.status, 0);
    assert.deepEqual(
      result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
      [
        { blockedControls: 8, forwardedControlBytes: 0 },
        { blockedStorageControls: 4, blockedPromptControls: 2 },
      ],
    );
  },
);

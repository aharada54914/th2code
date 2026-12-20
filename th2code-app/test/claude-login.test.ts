import assert from "node:assert/strict";
import test from "node:test";
import { context, cleanup } from "../host/engine.ts";
test(
  "A12 macOS Claude CLI gets account name for Keychain lookup without sharing it with other adapters",
  {
    skip: process.platform !== "darwin",
  },
  (t) => {
    const old = process.env.USER;
    t.after(() => {
      if (old === undefined) delete process.env.USER;
      else process.env.USER = old;
    });
    process.env.USER = "test-user";
    for (const p of ["claude-code", "codex", "antigravity", "gemini-api"] as const) {
      const c = context(p, AbortSignal.timeout(1000));
      try {
        assert.equal(c.env.USER, p === "claude-code" ? "test-user" : undefined);
      } finally {
        cleanup(c);
      }
    }
  },
);

test("Claude にだけ明示した通信設定を渡し、任意の値や秘密は渡さない", (t) => {
  const settings = {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "true",
    DISABLE_ERROR_REPORTING: "0",
    DISABLE_AUTOUPDATER: "false",
    DISABLE_BUG_COMMAND: "1",
    GIT_ALLOW_PROTOCOL: "https:ssh",
  };
  const overrides = {
    ...settings,
    CLAUDE_CODE_OAUTH_TOKEN: "dummy-token",
    GIT_ASKPASS: "dummy-command",
  };
  for (const [name, value] of Object.entries(overrides)) {
    const old = process.env[name];
    t.after(() => {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    });
    process.env[name] = value;
  }
  function read(provider: Parameters<typeof context>[0]) {
    const c = context(provider, new AbortController().signal);
    cleanup(c);
    return c.env;
  }
  for (const p of ["claude-code", "codex", "antigravity", "gemini-api"] as const) {
    const env = read(p);
    for (const [name, value] of Object.entries(settings))
      assert.equal(env[name], p === "claude-code" ? value : undefined);
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.equal(env.GIT_ASKPASS, undefined);
  }
  process.env.DISABLE_TELEMETRY = "dummy-secret";
  process.env.GIT_ALLOW_PROTOCOL = "https:dummy-secret";
  const env = read("claude-code");
  assert.equal(env.DISABLE_TELEMETRY, undefined);
  assert.equal(env.GIT_ALLOW_PROTOCOL, "https");
  process.env.GIT_ALLOW_PROTOCOL = "";
  assert.equal(read("claude-code").GIT_ALLOW_PROTOCOL, "");
  delete process.env.GIT_ALLOW_PROTOCOL;
  assert.equal(read("claude-code").GIT_ALLOW_PROTOCOL, undefined);
});

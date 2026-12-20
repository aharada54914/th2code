import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine, isolateKey, providers } from "../host/engine.ts";
import { registry } from "../host/providers.ts";
import { Store } from "../host/store.ts";
import type { Member } from "../contract.ts";

test(
  "A03 production adapters at stdio and SDK boundaries",
  {
    skip: process.platform === "win32",
    timeout: 60000,
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "route-"));
    const path = process.env.PATH,
      fetch = globalThis.fetch;
    t.after(() => {
      process.env.PATH = path;
      globalThis.fetch = fetch;
      rmSync(dir, { recursive: true, force: true });
    });
    symlinkSync(process.execPath, join(dir, "node"));
    for (const name of ["codex", "agy", "claude"])
      writeFileSync(
        join(dir, name),
        "#!/usr/bin/env node\n" + readFileSync("test/route-cli.cjs", "utf8"),
        { mode: 0o700 },
      );
    process.env.PATH = dir;
    process.env.GEMINI_API_KEY = "dummy-route-key";
    delete process.env.TH2_GEMINI_SECONDARY_KEY;
    isolateKey();
    const log = join(dir, "calls");
    const names = {
      codex: "codex",
      "claude-code": "claude",
      antigravity: "agy",
      "gemini-api": "https://generativelanguage.googleapis.com",
    };
    globalThis.fetch = async (input, init) => {
      const req = new Request(input, init),
        url = new URL(req.url);
      assert.equal(req.headers.get("x-goog-api-key"), "dummy-route-key");
      const body = await req.text();
      assert.doesNotMatch(body, /dummy-route-key/);
      const stage = body.includes("Plan only.")
        ? "plan"
        : body.includes("Summarize in Japanese")
          ? "summary"
          : "child";
      const model = /^\/v1\/models\/(.+):streamGenerateContent$/.exec(url.pathname)?.[1];
      appendFileSync(log, JSON.stringify([url.origin, model, stage]) + "\n");
      const text = stage === "plan" ? '{"jobs":[1]}' : "ok";
      return new Response(
        "data: " +
          JSON.stringify({
            candidates: [
              {
                content: { role: "model", parts: [{ text }] },
                finishReason: "STOP",
              },
            ],
          }) +
          "\r\n\r\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    };
    assert.equal(providers.length, 4);
    for (const parent of providers)
      for (const child of providers)
        await t.test(parent + " -> " + child, async () => {
          writeFileSync(log, "");
          const db = new Store(":memory:");
          const team: Member[] = [parent, child].map((provider, i) => ({
            target: {
              provider,
              connectionId: provider,
              modelId: i ? "route-child" : "route-lead",
            },
            role: i ? "custom" : "lead",
            seconds: 5,
            paths: [],
          }));
          await new Engine(db, registry).execute("", "route", team);
          assert.equal(db.sessions()[0].status, "succeeded", JSON.stringify(db.events().slice(-2)));
          assert.deepEqual(
            readFileSync(log, "utf8")
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line)),
            [
              [names[parent], "route-lead", "plan"],
              [names[child], "route-child", "child"],
              [names[parent], "route-lead", "summary"],
            ],
          );
          db.db.close();
        });
  },
);

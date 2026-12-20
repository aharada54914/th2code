import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { check, expected, intercept, observeField } from "../scripts/windows-ime.mjs";

function sample(arch = "x64", build) {
  return {
    platform: "win32",
    arch,
    appArch: arch,
    node: "26.13.1",
    osRelease: "10.0.22631",
    windows: {
      interactive: true,
      build: 22631,
      osArch: arch,
      shellArch: arch,
      cpu: [arch === "x64" ? 9 : 12],
    },
    package: expected(arch, build),
    isolated: true,
    closed: true,
    trace: [
      "task.begin",
      "task.reading",
      "task.converted",
      "task.confirm",
      "task.end",
      "task.released",
      "task.submit",
      "blocked.start",
      "follow.begin",
      "follow.reading",
      "follow.converted",
      "follow.confirm",
      "follow.end",
      "follow.released",
      "follow.submit",
      "blocked.follow",
    ],
  };
}
test("synthetic Windows records require 05d428a, matching CPU, closed isolated profile and all digest pins", () => {
  for (const arch of ["x64", "arm64"]) {
    const p = sample(arch);
    assert.deepEqual(check(p), {
      throughConfirmation: 0,
      blockedStart: 1,
      blockedFollow: 1,
      compositionEndTrusted: [true, true],
    });
    assert.equal(p.package.manifestCommit, "05d428a9b8d782ad67d09e43081a8005e13e42ed");
    for (const key of Object.keys(p.package))
      assert.throws(() => check({ ...p, package: { ...p.package, [key]: "wrong" } }));
    for (const bad of [
      { platform: "darwin" },
      { appArch: "ia32" },
      { isolated: false },
      { closed: false },
      { package: expected(arch === "x64" ? "arm64" : "x64") },
    ])
      assert.throws(() => check({ ...p, ...bad }));
  }
});
test("missing, duplicate, early, reordered and surplus stages or commands all fail", () => {
  const p = sample();
  for (let i = 0; i < p.trace.length; i++) {
    for (const replacement of [[], [p.trace[i], p.trace[i]], ["invalid"]])
      assert.throws(() => check({ ...p, trace: p.trace.toSpliced(i, 1, ...replacement) }));
    if (i > 0)
      assert.throws(() =>
        check({
          ...p,
          trace: p.trace.toSpliced(i - 1, 2, p.trace[i], p.trace[i - 1]),
        }),
      );
  }
  for (const i of [0, 1, 3, 4, 7, 9, 10, 11, 14])
    assert.throws(() => check({ ...p, trace: p.trace.toSpliced(i, 0, "blocked.start") }));
});
test("synthetic DOM and IPC handlers retain only stages and forward only state", async () => {
  let handler;
  const forwarded = [];
  const ipcMain = {
    _invokeHandlers: new Map([
      [
        "th2",
        (_, request) => {
          forwarded.push(request);
          return { models: { codex: [] } };
        },
      ],
    ]),
    removeHandler: (name) => ipcMain._invokeHandlers.delete(name),
    handle: (name, fn) => {
      assert.equal(name, "th2");
      handler = fn;
    },
  };
  const stages = ["begin", "reading", "converted", "confirm", "end", "released", "submit"];
  intercept({ ipcMain }, stages);
  const send = (cmd) => handler({}, cmd);
  globalThis.window = { th2: { send } };
  try {
    const secret = "synthetic-private-string";
    assert.deepEqual(await send({ type: "state", extra: secret }), {
      models: { codex: ["synthetic"] },
    });
    for (const field of ["task", "follow"]) {
      const listeners = {};
      const el = {
        value: "",
        addEventListener: (name, fn) => {
          listeners[name] = fn;
        },
      };
      observeField(el, field);
      const fire = (name, props = {}) => listeners[name]({ isTrusted: true, ...props });
      fire("compositionstart");
      for (const text of [secret, "にほんご", "日本語", "日本語"]) {
        el.value = text;
        fire("input", { isComposing: true, data: text });
      }
      fire("keydown", { code: "Enter", isComposing: true, ctrlKey: false });
      fire("compositionend", { data: "日本語" });
      fire("keyup", { code: "Enter", isComposing: false, ctrlKey: false });
      fire("keydown", {
        code: "Enter",
        key: "Enter",
        keyCode: 13,
        isComposing: false,
        ctrlKey: field === "task",
      });
      await assert.rejects(
        send(
          field === "task"
            ? { type: "start", task: "日本語" }
            : { type: "follow", sessionId: "ime", agent: 0, text: "日本語" },
        ),
      );
    }
    assert.deepEqual(globalThis.imeTrace, sample().trace);
    for (const cmd of [
      { type: "probe" },
      { type: "start", task: secret },
      { type: "follow", text: secret },
      { type: secret },
    ])
      await assert.rejects(send(cmd));
    await send({ type: "ime-marker", field: secret, stage: secret });
    assert.equal(JSON.stringify(globalThis.imeTrace).includes(secret), false);
    assert.deepEqual(forwarded, [{ type: "state" }]);
    assert.throws(() => check({ ...sample(), trace: globalThis.imeTrace }));
  } finally {
    delete globalThis.window;
    delete globalThis.imeTrace;
  }
});

test("composition end trust is retained separately and never substitutes for a trusted release", () => {
  const p = sample();
  p.trace[4] = "task.endUntrusted";
  assert.deepEqual(check(p).compositionEndTrusted, [false, true]);
  p.trace[5] = "invalid";
  assert.throws(() => check(p));
});

test("IME rejects emulation, non-interactive or incomplete host evidence", () => {
  for (const arch of ["x64", "arm64"]) {
    const p = sample(arch);
    const other = arch === "x64" ? "arm64" : "x64";
    for (const windows of [
      undefined,
      ...[
        { interactive: false },
        { interactive: undefined },
        { osArch: other },
        { shellArch: other },
        { cpu: [] },
        { cpu: [9, 12] },
        { build: 22630 },
      ].map((x) => ({ ...p.windows, ...x })),
    ]) {
      assert.throws(() => check({ ...p, windows }));
    }
    assert.throws(() => check({ ...p, node: "25.0.0" }));
  }
});

test("IME rejects untrusted actions, wrong modifiers, repeated and mismatched Enter keys on both fields", () => {
  function markers(field, code, changes = {}) {
    const trace = [],
      handlers = {};
    globalThis.window = { th2: { send: ({ stage }) => trace.push(stage) } };
    try {
      const el = {
        value: "日本語",
        addEventListener: (name, handler) => {
          handlers[name] = handler;
        },
      };
      observeField(el, field);
      const event = {
        code,
        isTrusted: true,
        isComposing: false,
        ctrlKey: false,
      };
      handlers.keydown({ ...event, isComposing: true, ...changes.confirm });
      handlers.compositionend({ data: "日本語", isTrusted: true });
      handlers.keyup({ ...event, ...changes.release });
      handlers.keydown({
        ...event,
        key: "Enter",
        keyCode: 13,
        ctrlKey: field === "task",
        ...changes.submit,
      });
      return trace;
    } finally {
      delete globalThis.window;
    }
  }
  for (const field of ["task", "follow"])
    for (const code of ["Enter", "NumpadEnter"]) {
      const wrong = code === "Enter" ? "NumpadEnter" : "Enter";
      assert.deepEqual(markers(field, code), ["confirm", "end", "released", "submit"]);
      for (const stage of ["confirm", "release", "submit"]) {
        for (const bad of [
          { isTrusted: false },
          { shiftKey: true },
          { altKey: true },
          { metaKey: true },
          { repeat: true },
          { ctrlKey: !(stage === "submit" && field === "task") },
        ]) {
          assert.ok(
            markers(field, code, { [stage]: bad }).includes("invalid"),
            stage + " " + code + " " + JSON.stringify(bad),
          );
        }
      }
      for (const bad of [
        { release: { code: wrong } },
        { release: { isComposing: true } },
        { submit: { keyCode: 229 } },
        { submit: { key: "Process" } },
      ]) {
        assert.ok(markers(field, code, bad).includes("invalid"));
      }
    }
});

test("8cfee52 rejects foreign archives, CPUs, mixed builds and invalid native hosts", () => {
  for (const arch of ["x64", "arm64"]) {
    const old = sample(arch),
      next = sample(arch, "8cfee52");
    assert.equal(next.package.manifestCommit, "8cfee524c61e35ed29774203323b9a5dc51b933d");
    assert.deepEqual(check(next, "8cfee52"), check(old));
    assert.deepEqual(check(next), check(old, "05d428a"));
    assert.throws(() => check(next, "05d428a"));
    assert.throws(() => check(old, "8cfee52"));
    for (const [a, b] of [
      [old, next],
      [next, old],
    ]) {
      for (const key of Object.keys(a.package)) {
        const mixed = structuredClone(a);
        mixed.package[key] = a.package[key] === b.package[key] ? "wrong" : b.package[key];
        assert.throws(() => check(mixed), key);
        delete mixed.package[key];
        assert.throws(() => check(mixed), key);
      }
      const other = arch === "x64" ? "arm64" : "x64";
      assert.throws(() => check({ ...a, package: expected(other, a.package.build) }));
      for (const host of [
        { interactive: false },
        { cpu: [] },
        { cpu: [9, 12] },
        { build: 22632 },
        { osArch: other },
        { shellArch: other },
      ])
        assert.throws(() => check({ ...a, windows: { ...a.windows, ...host } }));
      assert.throws(() => check({ ...a, node: "25.0.0" }));
      assert.throws(() => check({ ...a, trace: a.trace.slice(1) }));
    }
  }
  assert.throws(() => expected("ia32", "8cfee52"));
  assert.throws(() => expected("x64", "8cfee524"));
});

test("offline CLI preserves legacy reports and enforces explicit build selection", () => {
  const script = fileURLToPath(new URL("../scripts/windows-ime.mjs", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "synthetic-ime-"));
  const file = join(dir, "synthetic.json");
  const status = (...args) =>
    spawnSync(process.execPath, [script, ...args, "--check", file], {
      timeout: 10000,
    }).status;
  try {
    for (const [build, other] of [
      ["05d428a", "8cfee52"],
      ["8cfee52", "05d428a"],
    ]) {
      const p = sample("arm64", build);
      writeFileSync(file, JSON.stringify({ ...p, pass: true, counts: check(p) }));
      assert.equal(status(), 0);
      assert.equal(status("--build", build), 0);
      assert.equal(status("--build", other), 1);
    }
    assert.equal(status("--build", "unknown"), 1);
    assert.equal(status("--build"), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

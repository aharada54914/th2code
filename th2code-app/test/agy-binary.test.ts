import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import { resolveAgyBinary } from "../adapters/agy-binary.ts";

const isMac = process.platform === "darwin";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "agy-binary-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function makeDir(...segments: string[]): string {
  const dir = path.join(root, ...segments);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function makeAgy(dir: string, mode = 0o755): string {
  const file = path.join(dir, "agy");
  writeFileSync(file, "#!/bin/sh\nexit 0\n");
  chmodSync(file, mode);
  return file;
}

describe("resolveAgyBinary: 明示指定", () => {
  test("TH2CODE_AGY_BIN を trim してそのまま返す", () => {
    assert.equal(
      resolveAgyBinary({
        TH2CODE_AGY_BIN: "  /custom/agy  ",
        AGY_BIN: "/other/agy",
        PATH: "",
      }),
      "/custom/agy",
    );
  });

  test("TH2CODE_AGY_BIN が空白のみなら AGY_BIN を使う", () => {
    assert.equal(
      resolveAgyBinary({
        TH2CODE_AGY_BIN: "   ",
        AGY_BIN: " /test/agy ",
        PATH: "",
      }),
      "/test/agy",
    );
  });
});

describe("resolveAgyBinary: その他の OS", { skip: isMac || process.platform === "win32" }, () => {
  test("明示指定がなければ agy を返す", () => {
    assert.equal(resolveAgyBinary({ PATH: "", HOME: "" }), "agy");
  });
});

describe("resolveAgyBinary: macOS", { skip: !isMac }, () => {
  test("PATH の先頭側にある実行可能ファイルを優先する", () => {
    const first = makeDir("first");
    const second = makeDir("second");
    const firstAgy = makeAgy(first);
    makeAgy(second);
    const home = makeDir("home");
    makeAgy(makeDir("home", ".local", "bin"));

    assert.equal(
      resolveAgyBinary({
        PATH: [first, second].join(path.delimiter),
        HOME: home,
      }),
      firstAgy,
    );
  });

  test("PATH 上のエントリが HOME フォールバックより優先される", () => {
    const bin = makeDir("bin");
    const binAgy = makeAgy(bin);
    const home = makeDir("home");
    makeAgy(makeDir("home", ".local", "bin"));

    assert.equal(resolveAgyBinary({ PATH: bin, HOME: home }), binAgy);
  });

  test("実行権限のないファイルはスキップする", () => {
    const noexec = makeDir("noexec");
    const exec = makeDir("exec");
    makeAgy(noexec, 0o644);
    const execAgy = makeAgy(exec);

    assert.equal(
      resolveAgyBinary({
        PATH: [noexec, exec].join(path.delimiter),
        HOME: makeDir("home"),
      }),
      execAgy,
    );
  });

  test("agy という名前のディレクトリはスキップする", () => {
    const withDir = makeDir("withdir");
    const agyDir = path.join(withDir, "agy");
    mkdirSync(agyDir);
    chmodSync(agyDir, 0o755);
    const exec = makeDir("exec");
    const execAgy = makeAgy(exec);

    assert.equal(
      resolveAgyBinary({
        PATH: [withDir, exec].join(path.delimiter),
        HOME: makeDir("home"),
      }),
      execAgy,
    );
  });

  test("PATH に無ければ HOME/.local/bin/agy にフォールバックする", () => {
    const empty = makeDir("empty");
    const home = makeDir("home");
    const fallback = makeAgy(makeDir("home", ".local", "bin"));

    assert.equal(resolveAgyBinary({ PATH: empty, HOME: home }), fallback);
  });

  test("HOME/.local/bin/agy が実行不可ならエラーにする", () => {
    const home = makeDir("home");
    makeAgy(makeDir("home", ".local", "bin"), 0o644);

    assert.throws(() => resolveAgyBinary({ PATH: makeDir("empty"), HOME: home }), /agy/);
  });

  test("空要素・相対パスの PATH エントリは無視する", () => {
    const cwd = makeDir("cwd");
    makeAgy(cwd);
    makeAgy(makeDir("cwd", "relbin"));
    const home = makeDir("home");
    const fallback = makeAgy(makeDir("home", ".local", "bin"));
    const original = process.cwd();
    process.chdir(cwd);
    try {
      const badPath = ["", ".", "relbin", "  "].join(path.delimiter);
      assert.equal(resolveAgyBinary({ PATH: badPath, HOME: home }), fallback);
    } finally {
      process.chdir(original);
    }
  });

  test("相対 HOME はフォールバックに使わない", () => {
    const cwd = makeDir("cwd");
    makeAgy(makeDir("cwd", "relhome", ".local", "bin"));
    const original = process.cwd();
    process.chdir(cwd);
    try {
      assert.throws(() => resolveAgyBinary({ PATH: "", HOME: "relhome" }), /agy/);
    } finally {
      process.chdir(original);
    }
  });

  test("PATH も HOME も未設定なら日本語のエラーを投げる", () => {
    assert.throws(
      () => resolveAgyBinary({}),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes("agy") &&
        error.message.includes("見つかりません"),
    );
  });
});

test(
  "Windows agy.exe prefers PATH then USERPROFILE and ignores shims",
  {
    skip: process.platform !== "win32",
  },
  () => {
    const bin = makeDir("CLI tools");
    const home = makeDir("home");
    const local = path.join(makeDir("home", ".local", "bin"), "agy.exe");
    const env = { Path: bin, USERPROFILE: home };
    writeFileSync(path.join(bin, "agy.cmd"), "");
    assert.throws(() => resolveAgyBinary(env), /\.exe/);
    writeFileSync(local, "");
    assert.equal(resolveAgyBinary(env), local);
    const first = path.join(bin, "agy.exe");
    writeFileSync(first, "");
    assert.equal(resolveAgyBinary(env), first);
  },
);

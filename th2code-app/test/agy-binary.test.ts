import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeTest from "node:test";

import { resolveAgyBinary } from "../adapters/agy-binary.ts";

const isMac = NodeProcess.platform === "darwin";
const isWindows = NodeProcess.platform === "win32";

let root: string;

NodeTest.beforeEach(() => {
  root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "agy-binary-"));
});

NodeTest.afterEach(() => {
  NodeFS.rmSync(root, { recursive: true, force: true });
});

function makeDir(...segments: string[]): string {
  const dir = NodePath.join(root, ...segments);
  NodeFS.mkdirSync(dir, { recursive: true });
  return dir;
}

function makeAgy(dir: string, mode = 0o755): string {
  const file = NodePath.join(dir, "agy");
  NodeFS.writeFileSync(file, "#!/bin/sh\nexit 0\n");
  NodeFS.chmodSync(file, mode);
  return file;
}

NodeTest.describe("resolveAgyBinary: 明示指定", () => {
  NodeTest.test("TH2CODE_AGY_BIN を trim してそのまま返す", () => {
    NodeAssert.equal(
      resolveAgyBinary({
        TH2CODE_AGY_BIN: "  /custom/agy  ",
        AGY_BIN: "/other/agy",
        PATH: "",
      }),
      "/custom/agy",
    );
  });

  NodeTest.test("TH2CODE_AGY_BIN が空白のみなら AGY_BIN を使う", () => {
    NodeAssert.equal(
      resolveAgyBinary({
        TH2CODE_AGY_BIN: "   ",
        AGY_BIN: " /test/agy ",
        PATH: "",
      }),
      "/test/agy",
    );
  });
});

NodeTest.describe("resolveAgyBinary: その他の OS", { skip: isMac || isWindows }, () => {
  NodeTest.test("明示指定がなければ agy を返す", () => {
    NodeAssert.equal(resolveAgyBinary({ PATH: "", HOME: "" }), "agy");
  });
});

NodeTest.describe("resolveAgyBinary: macOS", { skip: !isMac }, () => {
  NodeTest.test("PATH の先頭側にある実行可能ファイルを優先する", () => {
    const first = makeDir("first");
    const second = makeDir("second");
    const firstAgy = makeAgy(first);
    makeAgy(second);
    const home = makeDir("home");
    makeAgy(makeDir("home", ".local", "bin"));

    NodeAssert.equal(
      resolveAgyBinary({
        PATH: [first, second].join(NodePath.delimiter),
        HOME: home,
      }),
      firstAgy,
    );
  });

  NodeTest.test("同じ PATH でも、新規導入と実行権限の変更を毎回反映する", () => {
    const first = makeDir("first");
    const second = makeAgy(makeDir("second"));
    const env = { PATH: [first, NodePath.dirname(second)].join(NodePath.delimiter) };
    NodeAssert.equal(resolveAgyBinary(env), second);
    const installed = makeAgy(first);
    NodeAssert.equal(resolveAgyBinary(env), installed);
    NodeFS.chmodSync(installed, 0o644);
    NodeAssert.equal(resolveAgyBinary(env), second);
  });

  NodeTest.test("PATH 上のエントリが HOME フォールバックより優先される", () => {
    const bin = makeDir("bin");
    const binAgy = makeAgy(bin);
    const home = makeDir("home");
    makeAgy(makeDir("home", ".local", "bin"));

    NodeAssert.equal(resolveAgyBinary({ PATH: bin, HOME: home }), binAgy);
  });

  NodeTest.test("実行権限のないファイルはスキップする", () => {
    const noexec = makeDir("noexec");
    const exec = makeDir("exec");
    makeAgy(noexec, 0o644);
    const execAgy = makeAgy(exec);

    NodeAssert.equal(
      resolveAgyBinary({
        PATH: [noexec, exec].join(NodePath.delimiter),
        HOME: makeDir("home"),
      }),
      execAgy,
    );
  });

  NodeTest.test("agy という名前のディレクトリはスキップする", () => {
    const withDir = makeDir("withdir");
    const agyDir = NodePath.join(withDir, "agy");
    NodeFS.mkdirSync(agyDir);
    NodeFS.chmodSync(agyDir, 0o755);
    const exec = makeDir("exec");
    const execAgy = makeAgy(exec);

    NodeAssert.equal(
      resolveAgyBinary({
        PATH: [withDir, exec].join(NodePath.delimiter),
        HOME: makeDir("home"),
      }),
      execAgy,
    );
  });

  NodeTest.test("PATH に無ければ HOME/.local/bin/agy にフォールバックする", () => {
    const empty = makeDir("empty");
    const home = makeDir("home");
    const fallback = makeAgy(makeDir("home", ".local", "bin"));

    NodeAssert.equal(resolveAgyBinary({ PATH: empty, HOME: home }), fallback);
  });

  NodeTest.test("HOME/.local/bin/agy が実行不可ならエラーにする", () => {
    const home = makeDir("home");
    makeAgy(makeDir("home", ".local", "bin"), 0o644);

    NodeAssert.throws(() => resolveAgyBinary({ PATH: makeDir("empty"), HOME: home }), /agy/);
  });

  NodeTest.test("空要素・相対パスの PATH エントリは無視する", () => {
    const cwd = makeDir("cwd");
    makeAgy(cwd);
    makeAgy(makeDir("cwd", "relbin"));
    const home = makeDir("home");
    const fallback = makeAgy(makeDir("home", ".local", "bin"));
    const original = process.cwd();
    process.chdir(cwd);
    try {
      const badPath = ["", ".", "relbin", "  "].join(NodePath.delimiter);
      NodeAssert.equal(resolveAgyBinary({ PATH: badPath, HOME: home }), fallback);
    } finally {
      process.chdir(original);
    }
  });

  NodeTest.test("相対 HOME はフォールバックに使わない", () => {
    const cwd = makeDir("cwd");
    makeAgy(makeDir("cwd", "relhome", ".local", "bin"));
    const original = process.cwd();
    process.chdir(cwd);
    try {
      NodeAssert.throws(() => resolveAgyBinary({ PATH: "", HOME: "relhome" }), /agy/);
    } finally {
      process.chdir(original);
    }
  });

  NodeTest.test("PATH も HOME も未設定なら日本語のエラーを投げる", () => {
    NodeAssert.throws(
      () => resolveAgyBinary({}),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes("agy") &&
        error.message.includes("見つかりません"),
    );
  });
});

NodeTest.test(
  "Windows agy.exe prefers PATH then USERPROFILE and ignores shims",
  {
    skip: !isWindows,
  },
  () => {
    const bin = makeDir("CLI tools");
    const home = makeDir("home");
    const local = NodePath.join(makeDir("home", ".local", "bin"), "agy.exe");
    const env = { Path: bin, USERPROFILE: home };
    NodeFS.writeFileSync(NodePath.join(bin, "agy.cmd"), "");
    NodeAssert.throws(() => resolveAgyBinary(env), /\.exe/);
    NodeFS.writeFileSync(local, "");
    NodeAssert.equal(resolveAgyBinary(env), local);
    const first = NodePath.join(bin, "agy.exe");
    NodeFS.writeFileSync(first, "");
    NodeAssert.equal(resolveAgyBinary(env), first);
  },
);

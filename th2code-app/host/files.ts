import { stripVTControlCharacters } from "node:util";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", ...args],
    {
      cwd,
      env: {
        ...env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_NO_LAZY_FETCH: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
      },
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}
function validate(path: string) {
  if (
    path.length > 240 ||
    path
      .split("/")
      .some(
        (p) =>
          !/^[\p{L}\p{N}_][\p{L}\p{N}_ .-]*$/u.test(p) ||
          /[. ]$/.test(p) ||
          /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p),
      )
  )
    throw Error("対象外のパス");
}
function checkText(text: string) {
  if (
    typeof text !== "string" ||
    text.includes("\0") ||
    Buffer.byteLength(text) > 262144 ||
    Buffer.from(text).toString() !== text
  )
    throw Error("UTF-8 テキストのみ対応（256 KiB 以下）");
}
function checkedRead(root: string, path: string) {
  let file = root;
  for (const p of path.split("/")) {
    file = join(file, p);
    if (lstatSync(file).isSymbolicLink()) throw Error("リンクは対象外です");
  }
  const st = lstatSync(file);
  if (!st.isFile() || st.nlink !== 1 || st.size > 262144)
    throw Error("単一の通常ファイルを選択してください");
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(readFileSync(file));
  checkText(text);
  return text;
}
function blob(text: string, len: number) {
  return createHash(len === 64 ? "sha256" : "sha1")
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest("hex");
}
function hunk(text: string, sign: string) {
  return text === ""
    ? ""
    : sign +
        text.replace(/\n$/, "").split("\n").join(`\n${sign}`) +
        "\n" +
        (text.endsWith("\n") ? "" : "\\ No newline at end of file\n");
}
function range(text: string) {
  return text === "" ? "0,0" : `1,${text.replace(/\n$/, "").split("\n").length}`;
}
const oracle = String.raw`import assert from "node:assert/strict"
import {normalizeLabel as f} from "./src/label.js"
for(const [input,expected] of [[" 　 設計  A　\n","設計  A"],["\tXY\t","XY"],["　\t\n ",""],["",""]]) assert.equal(f(input),expected)
assert.throws(()=>f(42),TypeError)
`;
export const isSuite = (path: string) => /(^|\/)(test\/.*|[^/]+\.test)\.[cm]?js$/.test(path);
export class Workspace {
  readonly base: string;
  private root: string;
  private initial = new Map<string, string>();
  private changes = new Map<string, string>();
  private applied = false;
  constructor(project: string, paths: string[]) {
    if (!isAbsolute(project) || paths.length > 128)
      throw Error("プロジェクトまたは対象件数を確認してください");
    this.root = realpathSync(project);
    if (git(this.root, "rev-parse", "--show-prefix").trim())
      throw Error("Git のルートを選択してください");
    this.base = git(this.root, "rev-parse", "--verify", "HEAD").trim();
    for (const path of new Set(paths)) {
      validate(path);
      this.initial.set(path, this.snapshot(path));
    }
  }
  private snapshot(path: string) {
    const tree = git(this.root, "ls-tree", "-z", this.base, "--", path);
    const m = /^(100[67][45][45]) blob ([a-f0-9]+)\t/.exec(tree);
    if (
      !m ||
      tree !== `${m[0] + path}\0` ||
      git(this.root, "ls-files", "--stage", "-z", "--", path) !== `${m[1]} ${m[2]} 0\t${path}\0`
    )
      throw Error("追跡中でステージ変更のないファイルのみ対応");
    const text = checkedRead(this.root, path);
    if (
      blob(text, m[2].length) !== m[2] &&
      blob(text.replaceAll("\r\n", "\n"), m[2].length) !== m[2]
    )
      throw Error("未コミットの変更があります");
    return text;
  }
  view(paths: string[]) {
    return Object.fromEntries(
      paths.map((path) => {
        const original = this.initial.get(path);
        if (original === undefined) throw Error("許可範囲外の読み取り");
        return [path, this.changes.get(path) ?? original];
      }),
    );
  }
  stage(files: Record<string, string>, allowed: string[]) {
    if (this.applied) throw Error("反映済み");
    const entries = Object.entries(files);
    for (const [path, text] of entries) {
      if (!allowed.includes(path) || !this.initial.has(path) || this.changes.has(path))
        throw Error("許可範囲外または競合");
      checkText(text);
    }
    for (const [path, text] of entries)
      if (text !== this.initial.get(path)) this.changes.set(path, text);
  }
  diff() {
    return [...this.changes]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, after]) => {
        const before = this.initial.get(path);
        if (before === undefined) throw Error("対象外");
        return (
          "--- a/" +
          path +
          "\n+++ b/" +
          path +
          "\n@@ -" +
          range(before) +
          " +" +
          range(after) +
          " @@\n" +
          hunk(before, "-") +
          hunk(after, "+")
        );
      })
      .join("");
  }
  async test(signal: AbortSignal, baseline = false): Promise<{ code: number; output: string }> {
    signal.throwIfAborted();
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "th2-test-")));
    try {
      const tests: string[] = [];
      for (const [path, text] of this.initial) {
        const suite = isSuite(path);
        if (suite) tests.push(path);
        mkdirSync(dirname(join(cwd, path)), { recursive: true });
        writeFileSync(
          join(cwd, path),
          baseline && !suite ? text : (this.changes.get(path) ?? text),
          { flag: "wx" },
        );
      }
      if (!tests.length) throw Error("対象にテストファイルがありません");
      if (!this.initial.has("package.json"))
        writeFileSync(join(cwd, "package.json"), '{"type":"module"}', {
          flag: "wx",
        });
      if (
        !baseline &&
        createHash("sha256")
          .update((this.initial.get("src/label.js") ?? "").replaceAll("\r\n", "\n"))
          .digest("hex") === "07fca8a046ec7ca160f3c474528e9754b5d0ceb5b4d1ba788093dfa067fb3cca"
      ) {
        writeFileSync(join(cwd, "oracle.test.mjs"), oracle, { flag: "wx" });
        tests.push("oracle.test.mjs");
      }
      const node = process.versions.electron ? process.env.TH2_NODE : process.execPath;
      if (!node || !isAbsolute(node))
        throw Error("TH2_NODE に信頼済み Node 26 の絶対パスが必要です");
      const clean = { SystemRoot: env.SystemRoot };
      if (
        !(
          Number(
            execFileSync(node, ["-p", 'process.versions.node.split(".")[0]'], {
              env: clean,
              cwd,
              encoding: "utf8",
              timeout: 3000,
            }),
          ) >= 26
        )
      )
        throw Error("Node 26 以上が必要です");
      return await new Promise((resolve, reject) => {
        execFile(
          node,
          [
            "--permission",
            `--allow-fs-read=${cwd}`,
            "--test-isolation=none",
            "--test-reporter=spec",
            "--test",
            ...tests,
          ],
          {
            cwd,
            env: clean,
            signal,
            timeout: 30000,
            killSignal: "SIGKILL",
            maxBuffer: 128 * 1024,
            encoding: "utf8",
          },
          (err, out, stderr) => {
            if (signal.aborted) return reject(signal.reason);
            if (!err) {
              const report = stripVTControlCharacters(out).replaceAll("\r", "");
              const counts =
                /^ℹ tests ([1-9]\d*)\nℹ suites \d+\nℹ pass (\d+)\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms [\d.]+\s*$/m.exec(
                  report,
                );
              if (!counts || counts[1] !== counts[2])
                return reject(Error("テスト完了記録なし、または未実行のケースあり"));
            }
            resolve({
              code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
              output: (out + stderr).replaceAll(cwd, "<test>"),
            });
          },
        );
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
  apply() {
    if (this.applied || git(this.root, "rev-parse", "HEAD").trim() !== this.base)
      throw Error("反映済みまたは基準が変更されました");
    for (const [path, text] of this.initial)
      if (this.snapshot(path) !== text) throw Error("途中編集を検出しました");
    const pending: {
      dir: string;
      path: string;
      target: string;
      before: string;
      after: string;
      moved: boolean;
      linked: boolean;
    }[] = [];
    let failure: unknown;
    try {
      for (const [path, after] of this.changes) {
        const target = join(this.root, path);
        const dir = mkdtempSync(join(dirname(target), ".th2-"));
        const item = {
          dir,
          path,
          target,
          before: join(dir, "before"),
          after: join(dir, "after"),
          moved: false,
          linked: false,
        };
        pending.push(item);
        writeFileSync(item.after, after, { flag: "wx" });
        chmodSync(item.after, lstatSync(target).mode & 0o777);
        if (checkedRead(this.root, path) !== this.initial.get(path)) throw Error("途中編集");
        renameSync(target, item.before);
        item.moved = true;
        if (checkedRead(dir, "before") !== this.initial.get(path)) throw Error("途中編集");
        linkSync(item.after, target);
        item.linked = true;
      }
      this.applied = true;
    } catch (error) {
      failure = error;
    }
    const retained: string[] = [];
    for (const item of pending.reverse()) {
      try {
        if (!this.applied && item.moved) {
          if (item.linked) {
            if (
              lstatSync(item.target).ino !== lstatSync(item.after).ino ||
              readFileSync(item.target, "utf8") !== this.changes.get(item.path)
            )
              throw Error("競合");
            unlinkSync(item.target);
          }
          linkSync(item.before, item.target);
        }
        rmSync(item.dir, { recursive: true, force: true });
      } catch {
        retained.push(item.dir);
      }
    }
    if (retained.length) throw Error(`手動で確認が必要な退避先 ${retained.join(", ")}`);
    if (!this.applied) throw failure;
  }
}

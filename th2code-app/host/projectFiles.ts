import { promises as fs, constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, basename, join, resolve, relative, isAbsolute } from "node:path";
import { homedir } from "node:os";
import type { LocalSkill } from "../work.ts";

const maxBytes = 2 * 1024 * 1024;
const excluded = new Set([
  "node_modules",
  ".git",
  ".cache",
  "dist",
  "target",
  "build",
  ".next",
  "vendor",
  "coverage",
]);
const hidden =
  /^(?:\.git|\.ssh|\.gnupg|\.env(?:\..*)?|\.npmrc|\.netrc|id_(?:rsa|ed25519)|credentials(?:\.json)?|.*\.(?:key|pem|p12))$/i;
export async function resolveFile(root: string, path: string, missing = false) {
  if (!root || !isAbsolute(root) || isAbsolute(path) || path.length > 4096)
    throw Error("Invalid root or path");
  let current = await fs.realpath(root);
  const parts = path ? path.split("/") : [];
  for (const part of parts) {
    if (!part || /^[.]{1,2}$|[\\:\x00-\x1f]|[. ]$/.test(part) || hidden.test(part))
      throw Error("保護されたパスです");
    current = join(current, part);
    const stat = await fs.lstat(current).catch((e) => {
      if (missing && e.code === "ENOENT") return null;
      throw e;
    });
    if (
      stat &&
      (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)))
    )
      throw Error("リンクや特殊ファイルは開けません");
  }
  return current;
}
export async function readLocal(root: string, path: string) {
  const name = await resolveFile(root, path);
  const handle = await fs.open(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes || stat.nlink !== 1)
      throw Error("2 MiB 以下の通常ファイルを選択してください");
    const buf = await handle.readFile();
    if (buf.includes(0) || buf.length > maxBytes) throw Error("UTF-8 テキスト専用です");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf);
  } finally {
    await handle.close();
  }
}
export async function entries(root: string, dir: string) {
  const names = await fs.readdir(await resolveFile(root, dir), { withFileTypes: true });
  return names
    .filter((e) => !hidden.test(e.name) && (e.isFile() || e.isDirectory()))
    .map((e) => (dir ? dir + "/" : "") + e.name + (e.isDirectory() ? "/" : ""))
    .sort();
}
export async function search(root: string, query: string) {
  const matches: string[] = [],
    dirs = [""];
  let remaining = 10000;
  while (dirs.length && remaining > 0 && matches.length < 250) {
    for (const path of await entries(root, dirs.pop()!).catch(() => [])) {
      if (--remaining < 0 || matches.length >= 250) break;
      if (path.endsWith("/")) {
        const dir = path.slice(0, -1);
        if (!excluded.has(basename(dir))) dirs.push(dir);
      } else if (
        path.toLowerCase().includes(query.toLowerCase()) ||
        (await readLocal(root, path).catch(() => "")).toLowerCase().includes(query.toLowerCase())
      )
        matches.push(path);
    }
  }
  return matches;
}
export async function instructions(root: string, path: string) {
  const parts = path.split("/").slice(0, -1);
  const docs: string[] = [];
  for (let i = 0; i <= parts.length; i++) {
    const name = [...parts.slice(0, i), "AGENTS.md"].join("/");
    const text = await readLocal(root, name).catch(() => "");
    if (text) docs.push(name + "\n" + text);
  }
  return docs.join("\n\n");
}
function skillRoots(root: string) {
  return [root, homedir()]
    .filter(Boolean)
    .flatMap((base) =>
      [".agents", ".claude", ".codex", ".gemini"].map((dir) => ({ base, dir: dir + "/skills" })),
    );
}
export async function skillText(root: string, path: string) {
  for (const { base, dir } of skillRoots(root)) {
    const file = relative(base, path).split("\\").join("/");
    if (file.startsWith(dir + "/") && file.endsWith("/SKILL.md") && resolve(base, file) === path)
      return readLocal(base, file);
  }
  throw Error("登録されていないスキルです");
}
export async function skills(root: string) {
  const result = new Map<string, LocalSkill>();
  for (const { base, dir } of skillRoots(root)) {
    const pending = [dir];
    let count = 0;
    while (pending.length && count++ < 300 && result.size < 256) {
      const path = pending.pop()!;
      const files: string[] = await entries(base, path).catch(() => []);
      if (files.includes(path + "/SKILL.md")) {
        const file = path + "/SKILL.md";
        const body = await readLocal(base, file).catch(() => "");
        if (!body) continue;
        const meta = /^---\r?\n([\s\S]*?)\r?\n---/.exec(body)?.[1] ?? "";
        const field = (key: string) =>
          new RegExp("^" + key + ":\\s*(.+)$", "m")
            .exec(meta)?.[1]
            ?.trim()
            .replace(/^["']|["']$/g, "");
        const name = field("name") || basename(path);
        if (
          !result.has(name) &&
          /^[\p{L}\p{N}_.-]{1,128}$/u.test(name) &&
          field("user-invocable") !== "false"
        )
          result.set(name, {
            name,
            description: (field("description") || name).slice(0, 500),
            path: resolve(base, file),
            enabled: true,
          });
      } else if (path.split("/").length < 6)
        pending.push(...files.filter((f) => f.endsWith("/")).map((f) => f.slice(0, -1)));
    }
  }
  return Array.from(result.values());
}
type Revision = {
  root: string;
  path: string;
  before: string | null;
  after: string | null;
  mode: number;
};
export class FileHistory {
  records: Revision[] = [];
  private busy = false;
  async edit(
    root: string,
    path: string,
    after: string | null,
    expected: string | null,
    undo = false,
  ) {
    if (this.busy) throw Error("変更中です");
    this.busy = true;
    try {
      const file = await resolveFile(root, path, true);
      const before = await readLocal(root, path).catch((e) => {
        if (e.code === "ENOENT") return null;
        throw e;
      });
      if (before !== expected) throw Error("内容が変更されています。再読み込みしてください");
      if (before === after) return;
      const mode =
        before === null
          ? undo
            ? this.records.at(-1)!.mode
            : 0o644
          : (await fs.stat(file)).mode & 0o777;
      if (after === null) await fs.unlink(file);
      else {
        if (after.includes("\0") || Buffer.byteLength(after) > maxBytes)
          throw Error("テキスト上限 2 MiB");
        await fs.mkdir(dirname(file), { recursive: true });
        await resolveFile(root, path, true);
        const tmp = join(dirname(file), ".th2-" + randomUUID());
        await fs.writeFile(tmp, after, { mode, flag: "wx" });
        try {
          if (before === null) await fs.link(tmp, file);
          else {
            if ((await readLocal(root, path)) !== before) throw Error("保存中の競合");
            await fs.rename(tmp, file);
          }
        } finally {
          await fs.rm(tmp, { force: true });
        }
      }
      if (undo) this.records.pop();
      else {
        this.records.push({ root, path, before, after, mode });
        if (this.records.length > 20) this.records.shift();
      }
    } finally {
      this.busy = false;
    }
  }
  async undo(root: string) {
    const record = this.records.at(-1);
    if (!record || record.root !== root) throw Error("このプロジェクトに戻せる変更はありません");
    await this.edit(root, record.path, record.before, record.after, true);
    return record.path;
  }
}

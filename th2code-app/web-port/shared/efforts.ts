import type { Connection } from "../../contract.ts";

export const effortPattern = /^[a-z]{1,16}$/;
/** 手動選択では Codex がモデルごとに提示した順序と値を維持する。 */
export function manualEfforts(connection: Connection, supported: readonly string[] = []) {
  return connection === "codex"
    ? supported.filter((level) => effortPattern.test(level))
    : ["low", "high"].filter((level) => supported.includes(level));
}

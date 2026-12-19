import type { Bridge } from "../contract";
import type { WorkAction } from "../work";
import { providerSkillInstructions } from "@t3tools/client-runtime/providerSkills";
import { matchInlineSkills } from "@t3tools/shared/inlineSkills";
import {
  DEFAULT_KEYBINDINGS,
  compileResolvedKeybindingRule,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
export const keysStorage = "th2code.keys.v1";
export function shortcuts() {
  const stored: Record<string, string> = JSON.parse(localStorage.getItem(keysStorage) ?? "{}");
  const commands = new Map(DEFAULT_KEYBINDINGS.map((rule) => [rule.command, rule]));
  return mergeWithDefaultKeybindings(
    [...commands.values()].flatMap((rule) => {
      const key = stored[rule.command];
      if (typeof key !== "string") return [];
      const item = compileResolvedKeybindingRule({ ...rule, key });
      return item ? [item] : [];
    }),
  );
}
export const api = () => (window as Window & { th2: Bridge }).th2;
export function work(project: string, action: WorkAction) {
  const send = api().work;
  if (!send) throw Error("デスクトップ版で開いてください");
  return send(project, action);
}
export async function readSkill(project: string, path: string) {
  const result = await work(project, { op: "skill", value: path });
  return providerSkillInstructions({ contents: result.text ?? "", truncated: false }) ?? "";
}
export async function expandSkills(project: string, text: string) {
  const state = await api().send({ type: "state" });
  if (project !== state.project) throw Error("プロジェクトを確認してください");
  const matches = [...matchInlineSkills(text, state.localSkills ?? [])];
  const unique = new Map(matches.map(({ skill }) => [skill.name, skill]));
  const content: string[] = [];
  for (const item of unique.values())
    content.push("$" + item.name + "\n" + (await readSkill(project, item.path)));
  return content.join("\n\n");
}
export function openDevelopment(
  detail: {
    page?: string;
    project?: string;
    text?: string;
    files?: File[];
    provider?: string;
    model?: string;
  } = {},
) {
  window.dispatchEvent(new CustomEvent("th2:development", { detail }));
}

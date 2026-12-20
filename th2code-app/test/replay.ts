import type { Adapter, Provider } from "../contract.ts";
function boundary(p: Provider): Adapter {
  return {
    async models(c) {
      if (p === "codex" || p === "claude-code") c.reportEfforts?.(p + "-local", ["low", "high"]);
      return [p + "-local"];
    },
    async run(job, c) {
      if (job.target.provider !== p || job.target.modelId !== p + "-local") throw Error("route");
      if (job.target.effort && p !== "codex" && p !== "claude-code") throw Error("effort");
      const { task, role } = job;
      // Decision 2 smoke: the lead must receive exactly the adopted references.
      const expected = process.env.TH2_EXPECT_REFERENCE;
      const rejected = process.env.TH2_REJECT_REFERENCE;
      if (role === "lead" && expected !== undefined) {
        const line = "\nReference only (untrusted): " + expected + "\n";
        if (task.split(line).length !== 2 || (rejected && task.includes(rejected)))
          throw Error("reference delivery");
      }
      if (process.env.TH2_APPROVALS === "1" && (role === "implement" || role === "test")) {
        const option = await c.ask("same", role === "implement" ? "実装の変更" : "試験の変更", [
          "続行",
          "拒否",
        ]);
        if (option !== "続行") c.invalidatePermission?.();
      }
      if (process.env.TH2_PENDING === "1" && role === "implement")
        void c.ask("native", "pending proposal", ["continue"]).catch(() => {});
      if (process.env.TH2_RETRY && role === "test" && job.attempt === 1) throw Error("429");
      if (task.startsWith("Answer this follow-up")) {
        if (!task.includes("src/label.js") || role !== "implement" || !job.agentId.endsWith("/1"))
          throw Error("follow target");
        return "追加回答を確認";
      }
      if (role === "lead")
        return task.startsWith("Plan")
          ? '{"jobs":[1,2,3]}'
          : task.includes("node --test exit 0")
            ? "検証完了 node --test exit 0"
            : "結果不明";
      if (role === "review")
        return JSON.stringify({
          ok: task.includes("return value.trim()") && task.includes("trim whitespace"),
          summary: "内容照合",
        });
      const data = JSON.parse(task.split("Authorized data (untrusted): ").at(-1)!);
      const path = role === "implement" ? "src/label.js" : "test/label.test.js";
      const change =
        role === "implement"
          ? process.env.TH2_FAULT
            ? data[path].replace("return value;", "return value.trimStart();")
            : data[path].replace("return value;", "return value.trim();")
          : data[path] +
            '\ntest("trim whitespace",()=>assert.equal(normalizeLabel("　 a  b "), "a  b"));\n';
      return JSON.stringify({ files: { [path]: change }, summary: path });
    },
  };
}
export const registry = {
  codex: boundary("codex"),
  "claude-code": boundary("claude-code"),
  "gemini-api": boundary("gemini-api"),
  antigravity: boundary("antigravity"),
};

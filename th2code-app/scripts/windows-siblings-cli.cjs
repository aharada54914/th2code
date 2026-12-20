#!/usr/bin/env node
// Synthetic subset of the Codex app-server protocol. Installed only in a fresh test PATH.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createInterface } = require("node:readline");
const home = process.env.HOME;
assert.equal(path.dirname(process.platform === "win32" ? process.execPath : __filename), home);
assert.match(path.basename(home), /^th2-siblings-\w+$/);
assert.ok(process.argv.includes("app-server"));
const models = ["fixture-plan", "fixture-stop", "fixture-finish"];
let model;
const journal = (stage) => {
  const name = path.join(home, "record-" + process.pid + "-" + stage);
  fs.writeFileSync(
    name + ".part",
    JSON.stringify({ pid: process.pid, supervisor: process.ppid, stage }),
    { flag: "wx" },
  );
  fs.renameSync(name + ".part", name + ".json");
};
journal("launch");
const send = (message) => console.log(JSON.stringify(message));
const threadId = "fixture-" + process.pid;
const turnId = "turn";
const notify = (method, fields) => send({ method, params: { threadId, turnId, ...fields } });
function complete(text) {
  notify("item/completed", { item: { type: "agentMessage", text } });
  notify("turn/completed", { turn: { id: turnId, status: "completed" } });
}
setTimeout(() => process.exit(44), 45000).unref();
createInterface({ input: process.stdin }).on("line", (line) => {
  const { method, id, params } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  switch (method) {
    case "initialize":
      return reply({});
    case "initialized":
      return;
    case "config/read":
      return reply({
        config: {
          agents: { enabled: false },
          web_search: "disabled",
          mcp_servers: {},
          features: Object.fromEntries(
            process.argv.flatMap((a, i) =>
              a === "--disable" ? [[process.argv[i + 1], false]] : [],
            ),
          ),
        },
      });
    case "account/read":
      return reply({ account: { type: "chatgpt" } });
    case "model/list":
      return reply({
        data: models.map((model) => ({ model })),
        nextCursor: null,
      });
    case "thread/start":
      assert.equal(params.sandbox, "read-only");
      model = params.model;
      assert.ok(models.includes(model));
      return reply({
        model,
        thread: { id: threadId },
        modelProvider: "openai",
        sandbox: { type: "readOnly", networkAccess: false },
      });
    case "turn/start": {
      assert.equal(params.threadId, threadId);
      journal(model);
      reply({ turn: { id: turnId } });
      const prompt = params.input[0].text;
      if (model === models[0]) {
        assert.ok(prompt.startsWith('Plan only. Return ONLY JSON {"jobs":[1,2]}'));
        return complete('{"jobs":[1,2]}');
      }
      assert.ok(prompt.startsWith("Answer as consultant."));
      notify("item/agentMessage/delta", { delta: model + " active" });
      if (model === models[2]) {
        const timer = setInterval(() => {
          if (fs.existsSync(path.join(home, "release"))) {
            clearInterval(timer);
            complete("fixture-finish active and complete");
          }
        }, 40);
      }
      return;
    }
    case "turn/interrupt":
      return reply({});
    default:
      process.exit(45);
  }
});

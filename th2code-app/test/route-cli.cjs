// Executed only from an isolated test PATH. No provider credentials or network.
const fs = require("node:fs");
const path = require("node:path");
const name = path.basename(process.argv[1]);
const models = ["route-lead", "route-child"];
let model;
const send = (value) => console.log(JSON.stringify(value));
function answer(task) {
  if (JSON.stringify(process.env).includes("dummy-route-key") || task.includes("dummy-route-key"))
    process.exit(42);
  const stage = task.startsWith("Plan only.")
    ? "plan"
    : task.startsWith("Summarize in Japanese")
      ? "summary"
      : "child";
  fs.appendFileSync(path.join(__dirname, "calls"), JSON.stringify([name, model, stage]) + "\n");
  return stage === "plan" ? '{"jobs":[1]}' : "ok";
}
if (name === "claude") {
  model = process.argv[process.argv.indexOf("--model") + 1];
  send({
    type: "result",
    subtype: "success",
    result: answer(fs.readFileSync(0, "utf8")),
  });
} else {
  const options = () => [
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: "default",
      options: [{ name: "Default", value: "default" }],
    },
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: model || "default",
      options: models.map((value) => ({ name: value, value })),
    },
  ];
  require("node:readline")
    .createInterface({ input: process.stdin })
    .on("line", (line) => {
      const { method, id, params: p } = JSON.parse(line);
      const reply = (result) => send({ jsonrpc: "2.0", id, result });
      if (name === "agy") {
        if (method === "initialize") reply({ protocolVersion: 1, agentCapabilities: {} });
        if (method === "session/new") reply({ sessionId: "s", configOptions: options() });
        if (method === "session/set_config_option") {
          model = p.value;
          reply({ configOptions: options() });
        }
        if (method === "session/prompt") {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "s",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: answer(p.prompt[0].text) },
              },
            },
          });
          reply({ stopReason: "end_turn" });
        }
        return;
      }
      if (name !== "codex") process.exit(43);
      if (method === "initialize") reply({});
      if (method === "config/read")
        reply({
          config: {
            analytics: { enabled: false },
            feedback: { enabled: false },
            otel: {
              exporter: "none",
              trace_exporter: "none",
              metrics_exporter: "none",
            },
            mcp_servers: {},
            web_search: "disabled",
            agents: { enabled: false },
            features: Object.fromEntries(
              process.argv.flatMap((a, i) =>
                a === "--disable" ? [[process.argv[i + 1], false]] : [],
              ),
            ),
          },
        });
      if (method === "account/read") reply({ account: { type: "chatgpt" } });
      if (method === "model/list")
        reply({ data: models.map((model) => ({ model })), nextCursor: null });
      if (method === "thread/start") {
        model = p.model;
        reply({
          model,
          thread: { id: "a" },
          modelProvider: "openai",
          sandbox: { type: "readOnly", networkAccess: false },
        });
      }
      if (method === "turn/start") {
        reply({ turn: { id: "b" } });
        send({
          method: "item/completed",
          params: {
            threadId: "a",
            turnId: "b",
            item: { type: "agentMessage", text: answer(p.input[0].text) },
          },
        });
        send({
          method: "turn/completed",
          params: { threadId: "a", turn: { id: "b", status: "completed" } },
        });
      }
    });
}

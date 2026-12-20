// Offline Codex protocol fixture. Windows builds this into a private Node SEA.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const { createHash, randomInt } = require("node:crypto");
const { join, dirname } = require("node:path");
const { createInterface } = require("node:readline");
const home = process.env.HOME;
assert.equal(dirname(process.platform === "win32" ? process.execPath : __filename), home);
const mark = (name, value) => {
  const temp = join(home, `${name}.tmp`);
  fs.writeFileSync(temp, JSON.stringify(value), { flag: "wx" });
  fs.renameSync(temp, join(home, name));
};
if (process.argv.includes("grandchild")) {
  mark("grandchild", { pid: process.pid, parent: process.ppid });
  setTimeout(() => {
    mark("grandchild-timeout", process.pid);
    process.exit(45);
  }, 45000);
} else {
  assert.ok(process.argv.includes("app-server"));
  const watchdog = setTimeout(() => {
    mark("cli-timeout", process.pid);
    process.exit(44);
  }, 45000).unref();
  const send = (message) => console.log(JSON.stringify(message));
  const threadId = "test",
    turnId = "turn";
  let model;
  const complete = (text) => {
    const totalTokens = model === "edit" ? randomInt(100, 1000000) : 7;
    const frames = [
      {
        method: "thread/tokenUsage/updated",
        params: { threadId, turnId, tokenUsage: { total: { totalTokens } } },
      },
      {
        method: "item/completed",
        params: { threadId, turnId, item: { type: "agentMessage", text } },
      },
      {
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "completed" } },
      },
    ];
    const wire = frames.map((frame) => `${JSON.stringify(frame)}\n`).join("");
    process.stdout.write(wire, (err) => {
      assert.ifError(err);
      if (model === "edit")
        mark("written", {
          totalTokens,
          pid: process.pid,
          ns: process.hrtime.bigint().toString(),
          bytes: Buffer.byteLength(wire),
          sha256: createHash("sha256").update(wire).digest("hex"),
        });
    });
  };
  createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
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
              process.argv.flatMap((arg, i) =>
                arg === "--disable" ? [[process.argv[i + 1], false]] : [],
              ),
            ),
          },
        });
      case "account/read":
        return reply({ account: { type: "chatgpt" } });
      case "model/list":
        return reply({
          data: [{ model: "plan" }, { model: "edit" }],
          nextCursor: null,
        });
      case "thread/start":
        assert.equal(params.sandbox, "read-only");
        model = params.model;
        return reply({
          model,
          thread: { id: threadId },
          modelProvider: "openai",
          sandbox: { type: "readOnly", networkAccess: false },
        });
      case "turn/start": {
        reply({ turn: { id: turnId } });
        if (model === "plan") {
          assert.match(params.input[0].text, /^Plan only/);
          return complete('{"jobs":[1]}');
        }
        assert.equal(model, "edit");
        assert.match(params.input[0].text, /^You implement only/);
        // No voluntary exit on stdin EOF. Only the failure watchdog limits
        // the lifetime of a leaked fixture process.
        watchdog.ref();
        const child = spawn(
          process.execPath,
          process.platform === "win32" ? ["grandchild"] : [__filename, "grandchild"],
          { detached: true, stdio: "ignore", windowsHide: true },
        );
        child.unref();
        const ready = setInterval(() => {
          if (!fs.existsSync(join(home, "grandchild"))) return;
          clearInterval(ready);
          // EOF observes pipe closure only. It does not prove host parsing.
          process.stdin.once("end", () => {
            mark("eof", {
              ns: process.hrtime.bigint().toString(),
              stdinEnded: process.stdin.readableEnded,
              pid: process.pid,
              supervisor: process.ppid,
              grandchild: child.pid,
            });
          });
          complete(
            JSON.stringify({
              summary: "edit",
              files: {
                "src/label.js": "export const normalizeLabel = value => value.trim();\n",
              },
            }),
          );
        }, 10);
        return;
      }
      default:
        process.exit(46);
    }
  });
}

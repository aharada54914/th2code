import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { Step } from "../work.ts";

export type Confirm = (title: string, detail: string) => Promise<boolean>;

function modelOption(options: unknown, configId?: string) {
  if (!Array.isArray(options)) return;
  if (configId) return options.find((o) => o?.id === configId);
  return (
    options.find((o) => o?.category === "model" && typeof o.id === "string" && o.id.trim()) ||
    options.find((o) => o?.id === "model")
  );
}

// Both local ACP agents and MCP stdio servers use one JSON-RPC envelope per line.
export async function localProtocol(
  child: ChildProcessWithoutNullStreams,
  step: Step,
  cwd: string,
  emit: (chunk: string) => void,
  confirm: Confirm,
  signal: AbortSignal,
) {
  let next = 0;
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const send = (value: object) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
  const iter = lines[Symbol.asyncIterator]();
  async function call(method: string, params: unknown) {
    const id = ++next;
    send({ id, method, params });
    for (;;) {
      const line = await iter.next();
      signal.throwIfAborted();
      if (line.done) throw Error("応答前に接続が終了しました");
      if (line.value.length > 4 * 1024 * 1024) throw Error("応答上限");
      const msg = JSON.parse(line.value);
      if (msg.method === "session/update") {
        const update = msg.params?.update;
        if (
          update?.sessionUpdate === "agent_message_chunk" &&
          typeof update.content?.text === "string"
        )
          emit(update.content.text);
        if (update?.sessionUpdate === "tool_call") emit("\n" + String(update.title) + "\n");
      } else if (msg.method && msg.id != null) {
        if (msg.method === "session/request_permission" && step.kind === "acp") {
          const option = msg.params?.options?.find(
            (o: { kind: string }) => o.kind === "allow_once",
          );
          const allow =
            option &&
            (await confirm(
              "この操作を1回許可しますか",
              JSON.stringify(msg.params.toolCall, null, 2),
            ));
          signal.throwIfAborted();
          send({
            id: msg.id,
            result: {
              outcome: allow
                ? { outcome: "selected", optionId: option.optionId }
                : { outcome: "cancelled" },
            },
          });
        } else if (msg.method === "ping") send({ id: msg.id, result: {} });
        else send({ id: msg.id, error: { code: -32601, message: "Unsupported method" } });
      } else if (msg.id === id) {
        if (msg.error) throw Error(String(msg.error.message));
        return msg.result;
      }
    }
  }
  try {
    const clientInfo = { name: "th2code", version: "1.0" };
    if (step.kind === "mcp") {
      await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo });
      send({ method: "notifications/initialized" });
      const request = step.input?.trim() ? JSON.parse(step.input) : null;
      const response = request
        ? await call("tools/call", { name: request.name, arguments: request.arguments ?? {} })
        : await call("tools/list", {});
      emit(JSON.stringify(response, null, 2));
      if (response?.isError) throw Error("MCP tool error");
    } else {
      await call("initialize", { protocolVersion: 1, clientInfo, clientCapabilities: {} });
      const mcpServers = Object.entries(step.servers ?? {}).map(([name, server]) => ({
        name,
        ...server,
        env: [],
      }));
      const { sessionId, configOptions } = await call("session/new", { cwd, mcpServers });
      if (!sessionId) throw Error("ACP session ID missing");
      if (Array.isArray(configOptions) && configOptions.some((o) => o?.id === "autopilot"))
        await call("session/set_config_option", { sessionId, configId: "autopilot", value: "off" });
      const requested = step.model?.trim();
      if (requested) {
        const configId = modelOption(configOptions)?.id;
        const reply = configId
          ? await call("session/set_config_option", { sessionId, configId, value: requested })
          : await call("session/set_model", { sessionId, modelId: requested });
        const reported = [
          modelOption(reply?.configOptions, configId)?.currentValue,
          reply?.models?.currentModelId,
          reply?.currentModelId,
        ];
        for (const value of reported) {
          const actual = typeof value === "string" ? value.trim() : "";
          if (!actual || requested === "auto" || actual === requested) continue;
          const label = (id: string) => id.slice(0, 80).replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ");
          throw Error(`ACP モデル不一致 (指定: ${label(requested)}, 実際: ${label(actual)})`);
        }
      }
      const prompt: object[] = [{ type: "text", text: step.input }];
      for (const image of step.images ?? [])
        prompt.push({
          type: "image",
          mimeType: image.data.split(";")[0].slice(5),
          data: image.data.split(",")[1],
        });
      const result = await call("session/prompt", { sessionId, prompt });
      if (result.stopReason !== "end_turn") throw Error(String(result.stopReason));
    }
  } finally {
    lines.close();
    child.stdin.end();
  }
}

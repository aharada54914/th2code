import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";

// This connection has no general tools/call API. It observes one frame only.
export function observeFrame(
  server: "freefall" | "localdive",
  child: ChildProcess,
  onFrame: (digest: string) => void,
  fail: () => void,
) {
  const local = server === "localdive";
  const tool = local ? "screenshot" : "freefall_observe";
  const input = child.stdin!;
  let id = 1;
  let pending = "";
  let bytes = 0;
  function send(method: string, params: object, request = true) {
    input.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: request ? id : undefined,
        method,
        params,
      }) + "\n",
    );
  }
  function abort() {
    if (id === -1) return;
    id = -1;
    pending = "";
    fail();
  }
  input.on("error", abort);
  child.stdout!.on("error", abort);
  child.stdout!.setEncoding("utf8").on("data", (part: string) => {
    if (id === -1) return;
    bytes += Buffer.byteLength(part);
    if (bytes > 12 * 1024 * 1024) return abort();
    pending += part;
    try {
      let end;
      while ((end = pending.indexOf("\n")) >= 0) {
        const msg = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (msg.jsonrpc !== "2.0" || msg.id !== id || msg.error || msg.method || !msg.result)
          return abort();
        const r = msg.result;
        if (id === 1) {
          if (
            r.serverInfo?.name !== server ||
            r.protocolVersion !== "2025-06-18" ||
            !r.capabilities?.tools
          )
            return abort();
          send("notifications/initialized", {}, false);
          id++;
          send("tools/list", {});
        } else if (id === 2) {
          if (!Array.isArray(r.tools) || !r.tools.some((t: { name: string }) => t.name === tool))
            return abort();
          id++;
          send("tools/call", { name: tool, arguments: {} });
        } else if (id === 3) {
          if (r.isError || !Array.isArray(r.content) || r.content.length !== 2) return abort();
          const [info, image] = r.content;
          if (
            info.type !== "text" ||
            (local
              ? JSON.parse(info.text).ok !== true
              : JSON.parse(info.text).mode !== "dry-run") ||
            image.type !== "image" ||
            image.mimeType !== (local ? "image/png" : "image/jpeg") ||
            typeof image.data !== "string"
          )
            return abort();
          const frame = Buffer.from(image.data, "base64");
          if (
            frame.length < 32 ||
            (local
              ? frame.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
                frame.subarray(-12).toString("hex") !== "0000000049454e44ae426082"
              : frame.readUInt16BE(0) !== 0xffd8 ||
                frame.readUInt16BE(frame.length - 2) !== 0xffd9) ||
            frame.toString("base64") !== image.data
          )
            return abort();
          id++;
          onFrame(createHash("sha256").update(frame).digest("hex"));
          input.end();
        } else return abort();
      }
    } catch {
      abort();
    }
  });
  child.stdout!.once("end", () => {
    if (pending || id !== 4) abort();
  });
  send("initialize", {
    protocolVersion: "2025-06-18",
    clientInfo: { name: "th2code", version: "0.1.0" },
    capabilities: {},
  });
}

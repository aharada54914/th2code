import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { App } from "electron";
import { watchGpuFallback } from "../host/gpuFallback.ts";

test("only the last GPU fallback lifts the crash limit, once even for overlapping probes", async () => {
  const probes: string[] = [];
  const switches: string[] = [];
  const app = Object.assign(new EventEmitter(), {
    async getGPUInfo(mode: string) {
      probes.push(mode);
      if (probes.length > 1) throw new Error("GPU info unavailable");
      return {};
    },
    commandLine: { appendSwitch: (name: string) => switches.push(name) },
  });
  const gone = (type: string) => app.emit("child-process-gone", {}, { type });
  watchGpuFallback(app as unknown as App);
  gone("Utility");
  assert.equal(probes.length, 0);
  gone("GPU");
  await Promise.resolve();
  assert.deepEqual(probes, ["basic"]);
  assert.deepEqual(switches, []);

  gone("GPU");
  gone("GPU");
  await Promise.resolve();
  assert.deepEqual(probes, ["basic", "basic", "basic"]);
  assert.deepEqual(switches, ["disable-gpu-process-crash-limit"]);
  assert.equal(app.listenerCount("child-process-gone"), 0);
});

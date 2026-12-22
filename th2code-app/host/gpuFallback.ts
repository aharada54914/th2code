import type { App } from "electron";

export function watchGpuFallback(app: App) {
  let applied = false;
  function onGone(_event: unknown, details: { type: string }) {
    if (details.type !== "GPU") return;
    // Feature status looks the same during software fallback and at Chromium's last fallback.
    void app.getGPUInfo("basic").catch(() => {
      if (applied) return;
      applied = true;
      app.off("child-process-gone", onGone);
      app.commandLine.appendSwitch("disable-gpu-process-crash-limit");
    });
  }
  app.on("child-process-gone", onGone);
}

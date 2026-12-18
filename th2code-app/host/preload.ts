import { contextBridge, ipcRenderer } from "electron";
import type { Bridge } from "../contract.ts";
const bridge: Bridge = {
  send: (cmd) => ipcRenderer.invoke("th2", cmd),
  async startVoice() {
    if (!navigator.userActivation.isActive) throw Error("録音ボタンを押してください");
    await ipcRenderer.invoke("th2", null, "startVoice");
  },
  cancelVoice: () => ipcRenderer.invoke("th2", null, "cancelVoice"),
  transcribe: (wav) => ipcRenderer.invoke("th2", null, "transcribe", wav),
};
contextBridge.exposeInMainWorld("th2", bridge);
if (process.argv.includes("--th2-bench"))
  contextBridge.exposeInMainWorld("__th2Painted", () => ipcRenderer.send("th2-painted"));

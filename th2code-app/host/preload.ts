import { contextBridge, ipcRenderer } from "electron";
import type { Bridge } from "../contract.ts";
const bridge: Bridge = {
  work: (project, request) => ipcRenderer.invoke("th2", null, "work", { project, request }),
  send: (cmd) => ipcRenderer.invoke("th2", cmd),
  async startVoice() {
    if (!navigator.userActivation.isActive) throw Error("録音ボタンを押してください");
    await ipcRenderer.invoke("th2", null, "startVoice");
  },
  cancelVoice: () => ipcRenderer.invoke("th2", null, "cancelVoice"),
  transcribe: (wav) => ipcRenderer.invoke("th2", null, "transcribe", wav),
};
contextBridge.exposeInMainWorld("th2", bridge);

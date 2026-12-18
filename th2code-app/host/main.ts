import { app, BrowserWindow, dialog, ipcMain, session } from "electron";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeFS from "node:fs";
import { isolateKey } from "./engine.ts";
import { createHost } from "./runtime.ts";
// Some AppImage launchers inject this switch when user namespaces fail.
if (app.commandLine.hasSwitch("no-sandbox")) {
  console.error("TH2_SANDBOX_REQUIRED: サンドボックスが無効なため起動を中止しました");
  process.exit(78);
}
isolateKey();
const bench = process.env.TH2_BENCH_DIR;
if (bench !== undefined) {
  if (
    !NodePath.isAbsolute(bench) ||
    !NodeFS.lstatSync(bench).isDirectory() ||
    NodeFS.readdirSync(bench).length
  )
    throw Error("計測には新しい空のディレクトリが必要です");
  app.setPath("userData", bench);
}
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-component-update");
app.commandLine.appendSwitch("disable-sync");
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND");
app.enableSandbox();
// Chromium may schedule dictionary downloads before a window exists.
app.on("session-created", (ses) => {
  ses.setSpellCheckerDictionaryDownloadURL(
    NodeURL.pathToFileURL(NodePath.join(__dirname, "offline-dictionaries")).href + "/",
  );
  ses.setSpellCheckerLanguages([]);
  ses.setSpellCheckerEnabled(false);
});
if (!app.requestSingleInstanceLock()) app.quit();
else
  app.whenReady().then(async () => {
    const file = NodePath.join(__dirname, "index.html"),
      url = NodeURL.pathToFileURL(file).href;
    const ses = session.defaultSession;
    ses.setPermissionCheckHandler(() => false);
    ses.webRequest.onBeforeRequest((req, done) => {
      const allowed = ["index.html", "ui.js", "ui.css"].some(
        (f) => req.url === NodeURL.pathToFileURL(NodePath.join(__dirname, f)).href,
      );
      if (!allowed) console.error("DENIED_NETWORK", req.resourceType);
      done({ cancel: !allowed });
    });
    const win = new BrowserWindow({
      width: 1370,
      height: 880,
      minWidth: 760,
      minHeight: 560,
      title: "th2code",
      webPreferences: {
        additionalArguments: bench ? ["--th2-bench"] : [],
        spellcheck: false,
        preload: NodePath.join(__dirname, "preload.cjs"),
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true,
        webviewTag: false,
      },
    });
    ses.setPermissionRequestHandler((sender, permission, allow, details) => {
      allow(
        permission === "media" &&
          sender === win.webContents &&
          sender.mainFrame.url === url &&
          details.isMainFrame &&
          details.requestingUrl === url &&
          "mediaTypes" in details &&
          details.mediaTypes?.length === 1 &&
          details.mediaTypes[0] === "audio" &&
          host.allowAudio(),
      );
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());

    const openHost = () =>
      createHost(app.getPath("userData"), {
        async pick(folder, title) {
          return (
            await dialog.showOpenDialog(win, {
              title,
              properties: folder ? ["openDirectory", "createDirectory"] : ["openFile"],
            })
          ).filePaths[0];
        },
        async media(title) {
          return (
            await dialog.showOpenDialog(win, {
              title,
              properties: ["openFile", "multiSelections"],
              filters: [
                {
                  name: "画像・音声・動画・PDF",
                  extensions: ["jpg", "jpeg", "png", "webp", "mp3", "wav", "mp4", "webm", "pdf"],
                },
              ],
            })
          ).filePaths;
        },
        async confirm(message, detail) {
          const result = await dialog.showMessageBox(win, {
            type: "warning",
            message,
            detail,
            buttons: ["キャンセル", "操作を開始"],
            defaultId: 0,
            cancelId: 0,
          });
          return result.response === 1;
        },
      });
    let host: ReturnType<typeof createHost>;
    try {
      host = openHost();
    } catch {
      console.error("プロファイルが使用中か、開けません");
      app.exit(1);
      return;
    }
    const trusted = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
      e.sender === win.webContents &&
      e.senderFrame === win.webContents.mainFrame &&
      e.senderFrame?.url === url;
    ipcMain.handle("th2", async (e, raw, action, wav) => {
      if (!trusted(e)) throw Error("送信元拒否");
      return host.dispatch(raw, action, wav);
    });
    if (bench)
      ipcMain.once("th2-painted", (e) => {
        if (trusted(e)) NodeFS.writeFileSync(NodePath.join(bench, "ready"), "", { flag: "wx" });
      });
    let waitingForDesktop = false;
    app.on("before-quit", (event) => {
      const closing = host.shutdown();
      if (closing) {
        event.preventDefault();
        if (!waitingForDesktop) {
          waitingForDesktop = true;
          void closing.then(() => app.quit());
        }
      }
    });
    app.on("quit", host.close);
    win.on("closed", () => app.quit());
    await win.loadFile(file);
  });

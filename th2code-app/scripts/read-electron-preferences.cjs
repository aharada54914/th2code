const { app, BrowserWindow, session } = require("electron");
const { realpathSync, writeFileSync } = require("node:fs");
const NodeOS = require("node:os");
const { join } = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const desktopTarget = require("./desktop-target.cjs");

const { win } = desktopTarget(NodeOS);

// Chromium may expand a Windows short path or normalize URL escapes.
// Resolve both spellings to the same native path, never a remote share.
function isPage(raw, page) {
  try {
    if (!raw.startsWith("file:///") || /[?#\\]/.test(raw)) return false;
    const url = new URL(raw);
    if (
      url.protocol !== "file:" ||
      url.host ||
      url.username ||
      url.password ||
      url.pathname.startsWith("//")
    )
      return false;
    if (win && !/^\/[a-z]:\//i.test(url.pathname)) return false;
    return realpathSync.native(fileURLToPath(url)) === page;
  } catch {
    return false;
  }
}

const profile = app.commandLine.getSwitchValue("user-data-dir");
if (
  profile !== join(process.cwd(), "profile") ||
  profile !== app.getPath("userData") ||
  app.commandLine.hasSwitch("no-sandbox")
)
  process.exit(1);
app.enableSandbox();
app
  .whenReady()
  .then(async () => {
    const { validatePreferences } = await import("./validate-electron-preferences.js");
    const page = realpathSync.native(join(profile, "index.html"));
    const ses = session.defaultSession;
    ses.setPermissionCheckHandler(() => false);
    ses.setPermissionRequestHandler((_sender, _permission, reply) => reply(false));
    const window = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    const contents = window.webContents;
    let loading = true;
    ses.webRequest.onBeforeRequest((req, reply) => {
      const allow =
        loading &&
        req.method === "GET" &&
        req.resourceType === "mainFrame" &&
        req.webContentsId === contents.id &&
        isPage(req.url, page);
      if (allow) loading = false;
      reply({ cancel: !allow });
    });
    await window.loadURL(pathToFileURL(page).href);
    if (loading || !isPage(contents.getURL(), page)) throw Error("Unexpected export page");
    const selected = await window.webContents.executeJavaScript(`
    Object.fromEntries(Object.keys(localStorage).filter(key =>
      ["th2code.preferences.v1", "th2code.archive.v1", "th2code.budget.v1"].includes(key) ||
      ["t3code:typography-advanced", "t3code:client-settings:v1"].includes(key) ||
      key.startsWith("th2code.thread-title.v1:") || key.startsWith("th2code.thread-placement.v1:")
    ).map(key => [key, localStorage.getItem(key)]))
  `);
    writeFileSync(join(profile, "export.json"), JSON.stringify(validatePreferences(selected)), {
      flag: "wx",
      mode: 0o600,
    });
    app.quit();
  })
  .catch(() => app.exit(1));

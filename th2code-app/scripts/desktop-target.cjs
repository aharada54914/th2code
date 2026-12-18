// These standalone scripts run in Node and Electron without the app runtime.
module.exports = function desktopTarget(os) {
  const platform = os.platform();
  return { mac: platform === "darwin", win: platform === "win32", arch: os.arch() };
};

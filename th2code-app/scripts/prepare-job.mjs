if (process.platform === "win32") await import("./build-job.mjs");
if (process.platform === "darwin") await import("./build-mac-job.mjs");

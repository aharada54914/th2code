import "./build.mjs";
await import("./privacy.mjs");
const { spawn } = await import("node:child_process");
const { default: electron } = await import("electron");
const p = spawn(electron, ["."], {
	stdio: "inherit",
	env: { ...process.env, TH2_NODE: process.execPath },
});
p.on("exit", (code) => (process.exitCode = code ?? 1));

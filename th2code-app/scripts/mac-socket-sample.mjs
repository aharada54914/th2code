import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, isIP } from "node:net";
import { constants } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [script, ...args] = process.argv.slice(2);
const proof = process.env.TH2_PROOF;
if (process.platform !== "darwin" || !proof || !script)
  throw Error("Require macOS, TH2_PROOF and a local test script");
mkdirSync(proof, { recursive: true });
const key = randomBytes(32);
const options = { encoding: "utf8", timeout: 2500, maxBuffer: 8388608 };

function role(command) {
  const name = basename(command).toLowerCase();
  if (/^(claude|claude-code)$/.test(name) || /\/claude\/versions\/\d+\.\d+\.\d+/.test(command))
    return "claude";
  if (/^codex(?:-|$)/.test(name)) return "codex";
  if (/^(electron|th2[ -]?code)/.test(name)) return "desktop";
  if (name === "node") return "node";
  if (/^python/.test(name)) return "python";
  if (/^chrome[_-]crashpad[_-]handler$/.test(name)) return "crashpad";
  if (/^git-remote-https?$/.test(name)) return "git-remote-http";
  if (/^(sh|zsh|bash|fish|dash)$/.test(name)) return "shell";
  if (/^2\.\d+\.\d+$/.test(name)) return "versioned-binary";
  for (const known of [
    "curl",
    "wget",
    "git",
    "ssh",
    "bun",
    "deno",
    "npm",
    "npx",
    "ruby",
    "uv",
    "gh",
    "nc",
    "openssl",
    "security",
    "swift",
    "java",
    "osascript",
    "xcrun",
    "gcloud",
    "aws",
    "grpcurl",
    "rsync",
    "perl",
    "sandbox-exec",
  ]) {
    if (name === known) return known;
  }
  return "other";
}
function descendants(root) {
  const ps = spawnSync("/bin/ps", ["-axww", "-o", "pid=,ppid=,comm="], options);
  if (ps.status !== 0) return null;
  const children = new Map();
  for (const line of ps.stdout.split("\n")) {
    const row = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
    if (!row) continue;
    const [, pid, parent, command] = row;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push([pid, command]);
  }
  const roles = new Map();
  visit(String(root));
  function visit(parent, parentRole = "test", providerAncestor = null) {
    for (const [pid, command] of children.get(parent) ?? []) {
      const executable = role(command);
      roles.set(pid, { executable, parentRole, providerAncestor });
      visit(
        pid,
        executable === "other" ? parentRole : executable,
        ["claude", "codex"].includes(executable) ? executable : providerAncestor,
      );
    }
  }
  return roles;
}
function diagnoseLsof({ error, signal, stderr, status, stdout }) {
  if (error?.code === "ETIMEDOUT") return "timeout";
  if (error?.code === "ENOBUFS") return "bufferLimit";
  if (error) return "spawnError";
  if (signal) return "signal";
  if (/permission denied|operation not permitted/i.test(stderr)) return "permission";
  if (/no such process|process not found|no longer exists/i.test(stderr)) return "processGone";
  if (/can't stat|cannot stat/i.test(stderr)) return "statFailure";
  if (/warning/i.test(stderr)) return "warning";
  if (stderr) return "otherStderr";
  if (status === 1 && stdout) return "partialExitOne";
  return "otherExit";
}
function sample(roles, stats, seen) {
  stats.samples++;
  if (!roles) {
    stats.psErrors++;
    return;
  }
  if (!roles.size) {
    stats.noDescendants++;
    return;
  }
  for (const r of new Set([...roles.values()].map((r) => r.executable))) {
    stats.roles[r] ??= { samples: 0, external: 0, loopback: 0, peers: [] };
    stats.roles[r].samples++;
  }
  const result = spawnSync(
    "/usr/sbin/lsof",
    ["-nP", "-a", "-p", [...roles.keys()].join(","), "-i", "-FpnP"],
    options,
  );
  if (result.status === 1 && !result.stderr && !result.stdout) {
    stats.noMatches++;
    return;
  }
  if (result.status !== 0 || result.stderr) {
    stats.lsofErrors++;
    // Retain only fixed categories. Diagnostic text can contain paths or PIDs.
    const category = diagnoseLsof(result);
    const counts = stats.lsofDiagnostics;
    counts[category] = (counts[category] ?? 0) + 1;
  }
  let pid, protocol;
  for (const line of (result.stdout ?? "").split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1);
    if (line.startsWith("P")) protocol = line.slice(1);
    if (!line.startsWith("n") || !roles.has(pid)) continue;
    const socket = line.slice(1);
    if (!socket.includes("->")) {
      stats.withoutPeer++;
      continue;
    }
    const peer = socket.split("->")[1].match(/^\[?([^\]]+?)\]?:(\d+)$/);
    const ip = peer?.[1].split("%")[0].replace(/^::ffff:(?=\d+\.)/i, "");
    if (!ip || !isIP(ip)) {
      stats.unparsed++;
      continue;
    }
    const id = JSON.stringify([pid, protocol, socket]);
    if (seen.has(id)) continue;
    seen.add(id);
    const { executable, parentRole, providerAncestor } = roles.get(pid);
    const counts = stats.roles[executable];
    const loopback = ip === "::1" || ip.startsWith("127.");
    counts[loopback ? "loopback" : "external"]++;
    const hash = createHmac("sha256", key).update(ip).digest("hex");
    const port = Number(peer[2]);
    const prior = counts.peers.find(
      (p) =>
        p.hash === hash &&
        p.port === port &&
        p.parentRole === parentRole &&
        p.providerAncestor === providerAncestor,
    );
    if (prior) prior.count++;
    else
      counts.peers.push({
        hash,
        port,
        loopback,
        parentRole,
        providerAncestor,
        count: 1,
      });
  }
}
function counters() {
  return {
    samples: 0,
    psErrors: 0,
    noDescendants: 0,
    noMatches: 0,
    lsofErrors: 0,
    lsofDiagnostics: {},
    withoutPeer: 0,
    unparsed: 0,
    roles: {},
  };
}
async function control() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  const client = spawn(
    process.execPath,
    ["-e", `require("node:net").connect(${port},"127.0.0.1");setTimeout(()=>process.exit(),5000)`],
    { stdio: "ignore" },
  );
  const done = once(client, "exit");
  try {
    while (client.exitCode === null && !client.signalCode) {
      await delay(100);
      const stats = counters();
      sample(descendants(process.pid), stats, new Set());
      if (stats.roles.node?.peers.some((p) => p.loopback && p.port === port)) return true;
    }
    return false;
  } finally {
    client.kill();
    await done;
    server.close();
  }
}
const report = {
  positiveControl: await control(),
  method:
    "macOS ps + lsof, test descendants only. Unique PID/protocol/socket tuples per run. Each peer records the nearest known ancestor (test if none) and nearest provider ancestor. Peer IPs use HMAC-SHA256 with a discarded per-run key.",
  limits:
    "Snapshots can miss short-lived, denied, reparented or unconnected traffic and PID reuse. Peer direction, domains, DNS, payload, purpose and policy decisions are unknown. External includes all non-loopback peers. Roles inferred from executable names. No matches may include inaccessible processes.",
  ...counters(),
  exitCode: null,
  signal: null,
};
if (report.positiveControl) {
  const child = spawn(process.execPath, [resolve(script), ...args], {
    stdio: "inherit",
  });
  const done = once(child, "exit");
  const seen = new Set();
  const timer = setInterval(() => sample(descendants(child.pid), report, seen), 250);
  try {
    [report.exitCode, report.signal] = await done;
  } finally {
    clearInterval(timer);
  }
}
writeFileSync(join(proof, "sockets.json"), `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
process.exitCode = report.exitCode ?? (report.signal ? 128 + constants.signals[report.signal] : 1);

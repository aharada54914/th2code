import { execFileSync } from "node:child_process";
import { readdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir, release } from "node:os";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
const dir = mkdtempSync(join(tmpdir(), "th2-syscalls-"));
const log = join(dir, "net");
const binary = process.env.TH2_BINARY;
assert.equal(process.platform, "linux");
assert.ok(binary);
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const control = `
const net=require('node:net');
const server=net.createServer(socket=>socket.end());
server.listen(0,'127.0.0.1',()=>{
const port=server.address().port;

require('node:child_process').execFile(process.execPath,['-e', "require('node:net').connect("+port+",'127.0.0.1').once('connect',function(){this.end()})"],err=>{if(err)throw err;server.close()});
});`;
function trace(args) {
  execFileSync(
    "strace",
    [
      "-ff",
      "-yy",
      "-s",
      "0",
      "-e",
      "trace=connect,sendto,sendmsg,sendmmsg",
      "-o",
      log,
      process.execPath,
      ...args,
    ],
    { stdio: "inherit" },
  );
  const files = readdirSync(dir)
    .filter((f) => /^net\.\d+$/.test(f))
    .sort();
  assert.ok(files.length);
  const merged = files
    .map((f) => {
      const path = join(dir, f);
      const content = readFileSync(path, "utf8").replace(/^(?=.)/gm, f.slice(4) + " ");
      rmSync(path);
      return content;
    })
    .join("");
  writeFileSync(log, merged);
  const result = execFileSync(process.execPath, ["scripts/linux-trace-summary.mjs", log], {
    encoding: "utf8",
  });
  return { traceFiles: files.length, ...JSON.parse(result) };
}
try {
  const positive = trace(["-e", control]);
  assert.equal(positive.loopback, 1);
  assert.equal(positive.calls.connect, 1);
  const report = {
    platform: process.platform,
    arch: process.arch,
    kernel: release(),
    node: process.version,
    binary: sha(binary),
    asar: sha(join(dirname(binary), "resources/app.asar")),
    trace: "strace -ff -yy connect/sendto/sendmsg/sendmmsg, IPv4 and IPv6 socket addresses",
    positiveControl: true,
    nestedNodeControl: positive,
    separateActiveChromiumControl: true,
    sandboxRequested: true,
    checks: [],
  };
  for (const history of [false, true]) {
    const args = ["scripts/smoke.mjs", "packaged", ...(history ? ["--history"] : [])];
    execFileSync(process.execPath, args, { stdio: "inherit" });
    const rows = trace([
      "scripts/smoke.mjs",
      "packaged",
      "--passive",
      ...(history ? ["--history"] : []),
    ]);
    report.checks.push({ history, ...rows });
    // Socket addresses alone cannot attribute traffic to T3. The traced
    // smoke process checks Chromium destinations independently.
  }
  writeFileSync("artifacts/verification/linux-network.json", JSON.stringify(report, null, 2));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

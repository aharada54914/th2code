const { readFileSync, lstatSync, readdirSync, unlinkSync } = require("node:fs");
const { join } = require("node:path");
const { Arch } = require("builder-util");
const { strict: assert } = require("node:assert");
module.exports = async ({ electronPlatformName, appOutDir, arch, packager }) => {
  const resources = packager.getResourcesDir(appOutDir);
  assert.ok(lstatSync(resources).isDirectory());
  assert.ok(lstatSync(join(resources, "app.asar")).isFile());
  // Custom Electron ZIPs can retain the demo application.
  const demo = join(resources, "default_app.asar");
  const entry = lstatSync(demo, { throwIfNoEntry: false });
  if (entry) {
    assert.ok(entry.isFile());
    unlinkSync(demo);
  }
  assert.deepEqual(
    readdirSync(resources, { recursive: true }).filter((name) => /\.asar$/i.test(name)),
    ["app.asar"],
  );
  if (!["win32", "darwin"].includes(electronPlatformName)) return;
  const cpu = Arch[arch];
  assert.ok(["x64", "arm64"].includes(cpu));
  if (electronPlatformName === "darwin") {
    assert.deepEqual(
      readFileSync(join(resources, "icon.icns")),
      readFileSync(join("build", "icon.icns")),
    );
    const path = join(resources, "th2-mac-job");
    const stat = lstatSync(path);
    assert.ok(stat.isFile() && (stat.mode & 0o111) === 0o111);
    const exe = readFileSync(path);
    assert.deepEqual(exe, readFileSync(join("native-bin", cpu, "th2-mac-job")));
    assert.ok(exe.length >= 32);
    assert.equal(exe.readUInt32LE(0), 0xfeedfacf); // MH_MAGIC_64
    assert.equal(exe.readUInt32LE(4), cpu === "x64" ? 0x01000007 : 0x0100000c);
    assert.equal(exe.readUInt32LE(12), 2); // MH_EXECUTE
    return;
  }
  const icon = join(resources, "icon.ico");
  assert.ok(lstatSync(icon).isFile(), "Expected a regular Windows application icon");
  assert.ok(
    readFileSync(icon).equals(readFileSync(join("build", "icon.ico"))),
    "Windows application icon mismatch",
  );
  const exe = readFileSync(join(resources, "th2-job.exe"));
  assert.deepEqual(exe, readFileSync(join("native-bin", cpu, "th2-job.exe")));
  const pe = exe.readUInt32LE(60);
  assert.equal(exe.readUInt32LE(pe), 0x4550);
  assert.equal(exe.readUInt16LE(pe + 4), cpu === "x64" ? 0x8664 : 0xaa64);
};

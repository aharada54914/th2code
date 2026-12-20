// node scripts/check-race-proof.mjs [--build 05d428a] <proof.json>
// Exit 0: timing criterion met, 2: fallback possible, 1: invalid evidence.
// This checks a saved record, not the authenticity of the run or all of A07.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const sha = (data) => createHash("sha256").update(data).digest("hex");
// The portable releases share the macOS launchers and native helpers.
// Windows executables and ASARs are release-specific.
const builds = {
  "8cfee52": {
    commit: "8cfee524c61e35ed29774203323b9a5dc51b933d",
    asar: "e6abc52a51d744e0f9a616e741c8c8a0a4f587d581786ad17dc7950f0386ddb3",
    win: {
      x64: "d267d8864d4243c946d40a47b9317955cb1dd1b265ad6dcfad50dbbc50953787",
    },
    archiveSha256: "2900177d1de0731d6f3803bb268783c0eb7e32306f3812a6cd5c8fb8adb66a51",
    checksSha256: "296478e2b318f8a6242e7617232e81839884e412fbe738c5a04aa17e0754981e",
    kit: true,
  },
  "227590b": {
    commit: "227590bd1c68e5317fd8c41233fa0911d26818ca",
    asar: "d22da582bb9a5a2fb457c1a7fe905ac07ad7bd09fc542502bac5319cc25dd053",
    win: {
      x64: "8301090d64326304437ece058eb9d6036144e906ff1a17bf6b33832f05284827",
    },
    archiveSha256: "8eee1dcc6ccef06008df61ae66e1b87a51a89bb3d6def29057f67235f816a0c4",
    checksSha256: "6fba74dfacd90b185432dab21b7051ebad14f3975af478bdf10b631be2a867c3",
    kit: true,
  },
  "8aa1ee8": {
    commit: "8aa1ee8ee515d387e36be14e118a2c5c1b9afb8b",
    asar: "a8ae0b05b5df8db6270a35ea88fe3aac9fc6b1d0fdd0e392f2e7015c46d000a7",
    win: {
      x64: "36814da40cb237c228eb79b7564b515b16a29d21208d44dd4db7dfed641ef4d8",
    },
    archiveSha256: "1199f93d891f94130b1d57199cfd34fb26601c46fee77ad5e376e20be5285a9c",
    checksSha256: "48bc3292a337bb5983daed52ef62f71419e55c85c17354273743c03ed9fcf51a",
    kit: true,
  },
  ed559df: {
    commit: "ed559df686bfb570c959df5043febdc736759292",
    asar: "d554d9a48c9c9b3653f11ba51fbf2c9e57235051b3ec826f377e03bee535c62a",
    win: {
      x64: "816039c269accd18ac21b58a876ed1242b3a907a3ba88cb67e54bcbc18de7eba",
    },
    archiveSha256: "794c100ae06b8d2db7e13d5914e352432c6fb8a51243359da44058e1f12c15db",
    checksSha256: "f99d05f4d136d70a951ab52a3fbdc3cbc8150a8cea700f5aa4e1a1f3629920de",
  },
  "2a1f3bb": {
    commit: "2a1f3bbbf2d9c0fd20ea18729c3299154a86fd68",
    asar: "2a65f3144a5a3d45d3a7c37cf1c83e7e7d32ce8b4c350c73ab31f12bf3af6a4f",
    win: {
      arm64: "03fab5ac6b604ab262ae69410dd0dce93fb5e8bdba34c6606d0ef14b9a00b67e",
      x64: "7c91e7fe2f26d1e471227fecf9ba686d7af28d7b09f82e565a59fdca3947f850",
    },
  },
  "27845e9": {
    commit: "27845e954ea661b74584ff14c84f75764e5fdcb7",
    asar: "92f631eaea6a3f39ab5ed4bf0ba1e35481a7da0895ef6c5d74cd1a86e14a3625",
    win: {
      x64: "d5a925ca6ebc179bc6ed89a0367e555f87d5ef0140730da9e691e7486f13ebb9",
      arm64: "12495361cd557ec59f6877de1ea59e9ac22ba972344f0979054911242a56416b",
    },
  },
  1114481: {
    commit: "11144814cb867c20e2a80b1a77a4dbc2882fc890",
    asar: "207a083d64fd257b91ae0d6c9a209600886b082f5b9d3f5537fc9c83333b15dd",
    win: {
      x64: "4d698d1682ff8643e11c3e35e63e263f4322933ed4611188d06667467dd2cef5",
      arm64: "22c9992dcda80e841b1d11c73b7cb1d708fcae41724caad698d85958ed141bd9",
    },
  },
  e822e3a: {
    commit: "e822e3aad6841a277314d92e88b8f6ed85376095",
    asar: "cd0cb6e09678bf07c97c2f33a12fb1ea9c955ff0971a8f0dc2a6cb6a4fcdb100",
    win: {
      x64: "b737cd2cf8356601be256289ced254428d0807a19d72a9a7b7b012ac793a2dd6",
      arm64: "b8e8600feeecadf0ec694a6f7db174425f4e38242c69e08ec47ee475e689dcd1",
    },
  },
  "05d428a": {
    commit: "05d428a9b8d782ad67d09e43081a8005e13e42ed",
    asar: "72f34d9a945419084a24f2b8be0fe2c7ffa0bd82fc23fcf906588ebede806209",
    win: {
      x64: "a8245b7adda3cc511d5f305508b42d6c51fdafa1d24aab151cab8080d5963c80",
      arm64: "21e7127328ae43ca4c9c4c75bdb0d192d9b7a4cf50d581f4300dd5e334e2abcc",
    },
  },
};
const macExecutables = {
  x64: "07a97652117dc018043be805f0c61e61f1471d9440fbaed10fc72412e1181bab",
  arm64: "f1d31a92f0c267d3b0c53014f0d8ce02748531937f27a20cc57a8d2be594a6dd",
};
const helpers = {
  "mac-arm64": "3fa86f486e0a71cc3d0033c7765e08e5b80043fe9a2f7447d8e208649ad478ba",
  "mac-x64": "76c991e523e5dfdbe473c578c82dc4b691948a1d4532a80e879d182610e16173",
  "win-arm64": "f09727e81a64c0609fce47f7d04c24409bf8edaeb96b853a0c45a4a9efd7cbdb",
  "win-x64": "a28eb9ffca63538daf4e59f2ff13ee9d7ad4c5fb89a76268b0d196fcccde6796",
};

export function raceArgs(runner = false) {
  const { values, positionals } = parseArgs({
    options: {
      build: { type: "string", multiple: true },
      ...(runner
        ? {
            "mac-control": { type: "boolean" },
            "check-host-fixtures": { type: "boolean" },
          }
        : {}),
    },
    allowPositionals: !runner,
  });
  assert.equal(positionals.length, runner ? 0 : 1);
  const versions = values.build ?? ["2a1f3bb"];
  assert.equal(versions.length, 1);
  const [build] = versions;
  assert.ok(Object.hasOwn(builds, build), "unregistered race build");
  return {
    build,
    file: positionals[0],
    mac: values["mac-control"],
    fixtures: values["check-host-fixtures"],
  };
}

export function raceManifest(build, name) {
  assert.ok(Object.hasOwn(builds, build));
  const file = builds[build].kit ? `windows-kit/win-x64-${name}` : `packages/${name}`;
  return new URL(`../artifacts/verification/${build}/${file}`, import.meta.url);
}

export function racePackage(build, platform, arch) {
  assert.ok(Object.hasOwn(builds, build));
  assert.ok(["darwin", "win32"].includes(platform));
  assert.ok(["x64", "arm64"].includes(arch));
  const mac = platform === "darwin";
  const id = `${mac ? "mac" : "win"}-${arch}`;
  const manifest = (name) => JSON.parse(readFileSync(raceManifest(build, name), "utf8"));
  const provenance = manifest("asar.json");
  const pinned = builds[build];
  let row;
  let binding = {};
  if (pinned.checksSha256) {
    assert.equal(id, "win-x64");
    row = manifest("binding.json");
    assert.equal(row.archive, "th2code-win-x64.zip");
    assert.equal(row.executable, "th2code.exe");
    assert.equal(row.binary, pinned.win.x64);
    assert.equal(row.commit, pinned.commit);
    assert.equal(row.archiveSha256, pinned.archiveSha256);
    assert.equal(row.filesMatched, 73);
    assert.equal(provenance.identical, true);
    const bytes = readFileSync(raceManifest(build, "checks.json"));
    assert.equal(sha(bytes), pinned.checksSha256);
    const checks = JSON.parse(bytes);
    assert.equal(Object.keys(checks).length, 73);
    assert.equal(checks[row.executable], row.binary);
    assert.equal(checks["resources/app.asar"], row.asar);
    assert.equal(checks["resources/th2-job.exe"], row.job);
    binding = {
      archiveSha256: row.archiveSha256,
      checksSha256: pinned.checksSha256,
    };
  } else {
    const rows = manifest("portable.json").filter((x) => x.archive === `th2code-${id}.zip`);
    assert.equal(rows.length, 1);
    [row] = rows;
    assert.equal(provenance.build, "PASS");
    assert.equal(provenance.commit, pinned.commit);
  }
  assert.equal(provenance.sha256, pinned.asar);
  assert.equal(row.cpu, arch);
  assert.equal(row.asar, pinned.asar);
  assert.equal(mac ? row.macJob : row.job, helpers[id]);
  return {
    build,
    manifestCommit: pinned.commit,
    ...binding,
    asar: pinned.asar,
    helper: helpers[id],
    binary: mac ? macExecutables[arch] : pinned.win[arch],
  };
}

function checkPackage(p, build) {
  const mac = p.platform === "darwin";
  assert.ok(mac || p.platform === "win32");
  assert.ok(["x64", "arm64"].includes(p.arch));
  assert.equal(p.electronArch, p.arch);
  assert.match(p.node, /^[1-9]\d*\.\d+\.\d+$/);
  assert.match(p.osRelease, /^\d+\.\d+\.\d+$/);
  if (!mac) {
    const w = p.windows;
    assert.ok(Number.parseInt(p.node, 10) >= 26);
    assert.equal(w.osArch, p.arch);
    assert.equal(w.shellArch, p.arch);
    assert.ok(
      Number.isSafeInteger(w.build) && w.build > 0 && w.build === Number(p.osRelease.split(".")[2]),
    );
    assert.ok(
      Array.isArray(w.cpu) &&
        w.cpu.length > 0 &&
        w.cpu.every((n) => n === (p.arch === "arm64" ? 12 : 9)),
    );
  } else assert.equal(p.windows, undefined);
  const expected = racePackage(build, p.platform, p.arch);
  for (const [key, value] of Object.entries(expected)) assert.equal(p[key], value);
  assert.equal(p.packagedSandbox, true);
}
function checkCompletion(b, u) {
  const totalTokens = b.syntheticChildTokens;
  assert.ok(Number.isSafeInteger(totalTokens) && totalTokens >= 100 && totalTokens < 1000000);
  const ids = { threadId: "test", turnId: "turn" };
  const text = JSON.stringify({
    summary: "edit",
    files: {
      "src/label.js": "export const normalizeLabel = value => value.trim();\n",
    },
  });
  const wire = [
    {
      method: "thread/tokenUsage/updated",
      params: { ...ids, tokenUsage: { total: { totalTokens } } },
    },
    {
      method: "item/completed",
      params: { ...ids, item: { type: "agentMessage", text } },
    },
    {
      method: "turn/completed",
      params: { threadId: "test", turn: { id: "turn", status: "completed" } },
    },
  ]
    .map((frame) => `${JSON.stringify(frame)}\n`)
    .join("");
  assert.equal(b.completionWriteBytes, Buffer.byteLength(wire));
  assert.equal(b.completionWriteSha256, sha(wire));
  assert.equal(u.childTokens, totalTokens);
  assert.ok(
    Number.isSafeInteger(u.usageSeq) &&
      Number.isSafeInteger(u.cancelledSeq) &&
      u.usageSeq > 0 &&
      u.usageSeq < u.cancelledSeq,
  );
}
function check(p, build) {
  assert.equal(p.fixture, "offline Codex protocol");
  assert.equal(p.stage, "done");
  assert.equal(p.pass, true);
  assert.equal(p.error, undefined);
  assert.equal(p.cleanupFailed, undefined);
  checkPackage(p, build);
  const b = p.before;
  const lead = [0, 1, "succeeded"];
  assert.equal(b.status, "waiting_children");
  assert.deepEqual(b.runs, [lead, [1, 1, "running"]]);
  assert.equal(b.live, 3);
  assert.equal(b.stdinEOF, true);
  checkCompletion(b, p.hostUsage);
  assert.ok(["cancelling", "cancelled"].includes(p.stopStatus));
  assert.equal(p.beforeExitRemaining, 0);
  assert.equal(p.watchdogFired, false);
  assert.deepEqual(p.after, {
    status: "cancelled",
    runs: [lead, [1, 1, "cancelled"]],
    remaining: 0,
    leadStarts: 1,
    effects: 0,
    deliveries: 0,
    unchanged: true,
    integrity: "ok",
  });
  const { startToReapMs: start, stopToReapMs: stop } = p;
  assert.ok(Number.isSafeInteger(start) && start > 0 && start < 30000);
  assert.ok(Number.isSafeInteger(stop) && stop >= 0 && stop <= start && stop <= 4000);
  assert.match(b.writeToEofNs, /^(0|[1-9]\d{0,10})$/);
  // Two independently rounded durations can differ by up to one extra ms.
  assert.ok(BigInt(b.writeToEofNs) < BigInt(start - stop + 1) * 1000000n);
  // codex.ts closes stdin and arms the timer before the fixture requests stop.
  // A short stop-to-reap alone cannot exclude an already running fallback.
  const fallbackExcluded = start < 1500 && stop < 1500;
  return {
    timing: fallbackExcluded ? "PASS" : "PARTIAL",
    platform: p.platform,
    arch: p.arch,
    startToReapMs: start,
    stopToReapMs: stop,
    fallbackExcluded,
    causalAttribution: "unproven",
  };
}
if (import.meta.main) {
  let phase = "input";
  try {
    const { file, build } = raceArgs();
    const data = readFileSync(file);
    phase = "proof";
    const result = check(JSON.parse(data), build);
    console.log(JSON.stringify({ ...result, inputSha256: sha(data) }));
    if (!result.fallbackExcluded) process.exitCode = 2;
  } catch {
    console.log(JSON.stringify({ timing: "FAIL", phase }));
    process.exitCode = 1;
  }
}

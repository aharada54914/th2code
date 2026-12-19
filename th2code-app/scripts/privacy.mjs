import { assertNoTracking } from "./tracking.mjs";
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";
const block =
  /(?:\bt3\.(?:codes?|chat|tools|gg)\b|t3[-_. ]?(?:connect|telemetry|relay|analytics|code[-_.]?(?:cloud|server))|@(?:t3tools|t3code|clerk|sentry|segment)\/|posthog|hashTelemetryId|TELEMETRY_INGEST|T3CODE_|client-runtime\/environment|(?:installId|distinctId|telemetryIdentity|TelemetryOwner)\b|@t3[\w-]*\/|t3code(?:\.com|\.dev|\.app)|t3\.tools|t3\.codes|t3\.chat|t3\.gg|electron-updater|autoUpdater\.check|sendBeacon\(|crashReporter\.start|google-analytics\.com)/i;
// Match upstream release and model URLs, not the entire shared service.
const sharedRoute =
  /https?:\/\/(?:(?:github\.com|raw\.githubusercontent\.com)\.?\/pingdotgg\/t3code(?:\.git)?|api\.github\.com\.?\/repos\/pingdotgg\/t3code|registry\.npmjs\.org\.?\/t3)(?=[/?#"`'\s]|$)/i;
const repository = /["'`]pingdotgg\/t3code["'`]/i;
const controls = [
  "https://ingest.t3.codes",
  "@t3tools/shared",
  "T3 Connect",
  "hashTelemetryId",
  "T3CODE_ANALYTICS",
  "installId: uuid()",
  "crashReporter.start(",
  "distinctId",
  "getTelemetryIdentity",
  "https://relay.t3code.dev",
  "navigator.sendBeacon(",
  "autoUpdater.checkForUpdates(",
  "https://ingest.t3.codes/batch/",
  "https://raw.githubusercontent.com/pingdotgg/t3code/main/apps/server/src/provider/model-manifest.json",
  "https://github.com/pingdotgg/t3code/releases/download",
  "https://api.github.com/repos/pingdotgg/t3code",
  "https://registry.npmjs.org/t3/latest",
  '"pingdotgg/t3code"',
];
const detect = (text) => block.exec(text) ?? sharedRoute.exec(text) ?? repository.exec(text);
for (const sample of controls) assert.ok(detect(sample), sample);
for (const sample of [
  '"pingdotgg/t3code-other"',
  "https://github.com/pingdotgg/t3code-other/releases",
  "https://api.github.com/repos/pingdotgg/other",
  "https://raw.githubusercontent.com/another/t3code/main/README.md",
  "https://registry.npmjs.org/t3-other/latest",
])
  assert.equal(detect(sample), null);
const reviewed = JSON.parse(readFileSync("scripts/reviewed-inputs.json", "utf8"));
const digest = (s) => createHash("sha256").update(s).digest("hex");
assert.deepEqual(
  readdirSync("renderer/ui").sort(),
  Object.keys(reviewed.components).sort(),
  "移植対象の追加・削除は再監査が必要",
);
for (const [file, expected] of Object.entries(reviewed.components)) {
  assert.equal(
    digest(readFileSync(join("renderer/ui", file), "utf8").replaceAll("\r\n", "\n")),
    expected,
    "移植部品の再監査が必要 " + file,
  );
}
for (const path of ["native/job.c", "scripts/build-job.mjs", "scripts/check-native.cjs"]) {
  assert.equal(
    digest(readFileSync(path, "utf8").replaceAll("\r\n", "\n")),
    reviewed.windowsJob[path],
    "Windows 管理機能の再監査が必要 " + path,
  );
}
for (const path of ["native/mac-job.c", "scripts/build-mac-job.mjs"]) {
  assert.equal(
    digest(readFileSync(path, "utf8").replaceAll("\r\n", "\n")),
    reviewed.macJob[path],
    "macOS 管理機能の再監査が必要 " + path,
  );
}
const files = {};
function check(path) {
  if (statSync(path).isDirectory()) {
    for (const name of readdirSync(path)) check(join(path, name));
    return;
  }
  const data = readFileSync(path);
  const text = data.toString("utf8");
  assertNoTracking(path, text);
  const match = detect(text);
  if (match) throw Error("収集・接続コードを検出 " + path + " " + match[0]);
  files[path] = createHash("sha256").update(data).digest("hex");
}
for (const p of [
  "dist",
  "host",
  "native",
  "scripts/build-mac-job.mjs",
  "scripts/build-job.mjs",
  "scripts/check-native.cjs",
  "renderer",
  "adapters",
  "package-lock.json",
  "contract.ts",
  ...["main", "preload", "ui"].map((n) => "artifacts/verification/" + n + "-inputs.json"),
  ...process.argv.slice(2),
])
  check(p);
const forbiddenInput = (p) =>
  /(^|\/)(fixture|test|\.audit|upstream)(\/|$)/i.test(p.replaceAll("\\", "/"));
assert.equal(forbiddenInput('"pingdotgg/t3code-other"'), false);
for (const sample of ["test\\replay.ts", "upstream/x.ts", ".audit/source", "fixture/test.js"])
  assert.ok(forbiddenInput(sample));
assert.equal(
  digest(readFileSync("package-lock.json", "utf8").replaceAll("\r\n", "\n")),
  reviewed.lock,
  "ロックファイルの再監査が必要",
);
const dependencies = new Set();
for (const name of ["main", "preload", "ui"]) {
  const inputs = JSON.parse(readFileSync("artifacts/verification/" + name + "-inputs.json"));
  assert.ok(inputs.length && !inputs.some(forbiddenInput), name);
  for (const path of inputs) {
    const normalized = path.replaceAll("\\", "/");
    if (normalized.startsWith("node_modules/")) dependencies.add(normalized);
  }
  assert.equal(
    digest(
      inputs
        .map((p) => p.replaceAll("\\", "/"))
        .sort()
        .join("\n"),
    ),
    reviewed.graphs[name],
    "バンドル入力の再監査が必要 " + name,
  );
}
const manifest = [...dependencies].sort().map((path) => [path, digest(readFileSync(path))]);
assert.equal(digest(JSON.stringify(manifest)), reviewed.dependencies, "依存ファイルの再監査が必要");
// Pin the generated shell so comments cannot hide or splice the CSP tag.
const policy =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
const expectedHtml =
  '<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">' +
  `<meta http-equiv="Content-Security-Policy" content="${policy}">` +
  '<title>th2code</title><link rel="stylesheet" href="./ui.css"></head>' +
  '<body style="margin:0"><div id="root"></div><script src="./ui.js"></script></body></html>';
const validPolicy = (html) => html === expectedHtml;
const html = readFileSync("dist/index.html", "utf8");
assert.ok(validPolicy(html));
assert.ok(!validPolicy(html.replace("http-equiv", "http<!-- -->-equiv")));
assert.ok(!validPolicy(html.replace("<head>", "<head><!--")));
assert.ok(!validPolicy("<!--" + html + "-->"));
assert.ok(!validPolicy(html.replace("connect-src 'none'", "connect-src *")));
writeFileSync(
  "artifacts/verification/privacy.json",
  JSON.stringify(
    {
      static: "PASS",
      controls: controls.length,
      dependencyFiles: dependencies.size,
      reviewed,
      files,
      osNetwork: "NOT MEASURED",
    },
    null,
    2,
  ),
);
console.log("静的検査 PASS", Object.keys(files).length);

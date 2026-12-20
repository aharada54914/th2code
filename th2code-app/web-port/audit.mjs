import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

const assert = NodeAssert.default;
const { createHash } = NodeCrypto;
const { lstatSync, readdirSync, readFileSync, realpathSync } = NodeFS;
const { createRequire } = NodeModule;
const { dirname, join, relative, resolve } = NodePath;

const { getLineInfo, parse } = createRequire(import.meta.url)("acorn");
const app = dirname(import.meta.dirname);
const out = ".audit/web-port";
const root = join(app, out);
const sha = (data) => createHash("sha256").update(data).digest("hex");
const slash = (path) => path.replaceAll("\\", "/");
const findings = new Map();
function fail(kind, where) {
  if (!findings.has(kind)) findings.set(kind, new Set());
  findings.get(kind).add(where);
}

// Service tags such as @t3tools/contracts/relay/RelayClientPrincipal are data.
// Check actual module origins separately, including modules removed by tree shaking.
const rules = [
  [
    "legacy product copy",
    /\bT3(?:[ \u00a0]+|-)?(?:[cC]ode|CODE)\b|\bt3[ \u00a0]+(?:[cC]ode|CODE)\b|\bTH2code Code\b/g,
  ],
  [
    "legacy examples",
    /(?:\[\d+(?:;\d+)*mt3code\b|\bt3code-pr-|\bt3\/(?:add-search|mobile-workflows)|\\nT3 )/g,
  ],
  ["legacy auth handoff", /\bt3code-dev\b/g],
  [
    "external package",
    /@(?!t3tools\/(?:(?:contracts|shared|client-runtime)(?=[/"\x27\x60\s]|$)|web\/environments\/primary\/httpClient\/PrimaryEnvironmentHttpClient"))t3[\w-]*\/[\w-]+/gi,
  ],
  ["upstream GitHub App", /github\.com\/apps\/t3-code-for-github\b/gi],
  [
    "T3 endpoint",
    /\bt3\.(?:codes?|chat|tools|gg)\b|\bt3code\.(?:com|dev|app|codes?)\b|\bt3(?:code)?:\/\//gi,
  ],
  [
    "T3 identifier",
    /\bt3code[:._]|\bt3[-_. ](?:connect|telemetry|relay|analytics)|\bt3code(?:cloud|server)|\bt3(?:Connect|Telemetry|Relay|Analytics)\b|\b(?:com|dev|app)\.t3(?:code)?\b/gi,
  ],
  [
    "release",
    /\bpingdotgg\/t3code(?:\.git)?(?=[/?#"'\x60\s]|$)|registry\.npmjs\.org\.?\/t3(?=[/?#"'\x60\s]|$)|electron-updater|autoUpdater\s*\.\s*check|\b(?:checkForUpdates|downloadUpdate|installUpdate|stageServerUpdate)\s*\(/gi,
  ],
  [
    "telemetry",
    /@(?:clerk|sentry|segment|opentelemetry)\/|posthog|google-analytics\.com|hashTelemetryId|TELEMETRY_INGEST|(?:installId|distinctId|telemetryIdentity|TelemetryOwner)\b|crashReporter\.start|\b(?:capture|send|track|upload|export|init)(?:Telemetry|Analytics)\w*\s*\(|\banalytics\.(?:track|identify|capture)\s*\(/gi,
  ],
  [
    "relay",
    /\b(?:connectToRelay|createManagedRelay|openRelay|startRelay|registerRelayDevice|discoverRelay|createRelayClient)\w*\s*\(|\b(?:https?|wss?):\/\/[^\s/"'\x60]*\brelay\b/gi,
  ],
  [
    "socket",
    /\bnew\s+(?:(?:window|globalThis|self)\.)?(?:WebSocket(?:Stream)?|EventSource|XMLHttpRequest|RTCPeerConnection|WebTransport)\b|\bwebSocketConstructor\s*\(/gi,
  ],
  [
    "network API",
    /(?<![\w$.])(?:fetch|fetchLater|importScripts)\s*\(|\b(?:window|globalThis|self)\s*\.\s*fetch\s*\(|\bsendBeacon\b|\b(?:window\.open|shell\.openExternal|location\.(?:assign|replace)|import)\s*\(\s*["'\x60](?:https?:)?\/\//g,
  ],
  [
    "remote resource",
    /(?:(?<!new )\burl\(\s*|@import\s+|\b(?:src|srcset|poster|action)\s*[:=]\s*)["'\x60]?(?:https?:)?\/\//gi,
  ],
];
function normalize(text) {
  return text
    .replace(
      /\\+(?:x([\da-f]{2})|u([\da-f]{4})|u\{([\da-f]{1,6})\}|(\/))|%([\da-f]{2})/gi,
      (match, x, u, code, separator, percent) => {
        const n = parseInt(x ?? u ?? code ?? percent, 16);
        return separator ?? (n >= 32 && n < 127 ? String.fromCharCode(n) : match);
      },
    )
    .replace(/["'\x60][ \t]*\+[ \t]*["'\x60]/g, "");
}
for (const sample of [
  "https://github.com/apps/t3-code-for-github/installations/new",
  "T3 Code",
  "T3Code",
  "T3code",
  "T3  Code",
  "T3CODE",
  "\\x1b[1;36mt3code\\x1b[0m",
  "t3code-pr-42",
  "t3/mobile-workflows",
  "Search\\nSearching\\nSearched\\nT3 tools",
  "T3-Code",
  "T3\\x20Code",
  "T3\u00a0Code",
  "t3code-dev",
  "https://ingest.t3.codes",
  "wss://relay.t3code.dev",
  "T3 Connect",
  "T3CODE_ANALYTICS",
  "hashTelemetryId",
  "installId",
  "distinctId",
  "getTelemetryIdentity",
  "crashReporter.start(",
  "navigator.sendBeacon(",
  "autoUpdater.checkForUpdates(",
  "https://registry.npmjs.org/t3/latest",
  '"pingdotgg/t3code"',
  "https://api.github.com/repos/pingdotgg/t3code/releases",
  "fetch(url)",
  "new WebSocket(url)",
  "url(//example.org)",
  '"t3" + "\\x2ecodes"',
])
  assert(
    rules.some(([, pattern]) => normalize(sample).search(pattern) >= 0),
    sample,
  );
for (const sample of [
  "TH2code",
  "T3 Tools, Inc.",
  "@t3tools/contracts/relay",
  "@t3tools/shared",
  "@t3tools/client-runtime",
  "https://github.com/pingdotgg/t3code-other/releases",
  "https://registry.npmjs.org/t3-other",
]) {
  assert(
    rules.every(([, pattern]) => sample.search(pattern) < 0),
    sample,
  );
}

// Keep the text check for code passed through strings (eval, Function, Blob,
// timers, etc.). Mask only call-like names whose syntax proves they are data
// or method keys. Never mask a computed key, interpolation or method body.
const networkPattern = rules.find(([kind]) => kind === "network API")[1];
function networkMatches(source) {
  const matches = [];
  const tree = parse(source, { ecmaVersion: "latest", sourceType: "module" });
  const parts = [];
  let cursor = 0;
  function mask(node, json) {
    const raw = source.slice(node.start, node.end);
    const masked = raw.replace(/\b(?:fetchLater|fetch|importScripts)(?=\s*\()/g, (name) =>
      " ".repeat(name.length),
    );
    if (masked === raw) return;
    // JSON may itself carry executable strings. Preserve any value that
    // parses as a script or function body, even when nested in data.
    if (json) {
      const value = node.type === "Literal" ? node.value : node.quasis[0].value.cooked;
      let executable = false;
      JSON.parse(value, (_, part) => {
        if (typeof part === "string" && normalize(part).search(networkPattern) >= 0) {
          try {
            parse(part, {
              ecmaVersion: "latest",
              allowReturnOutsideFunction: true,
              allowAwaitOutsideFunction: true,
            });
            executable = true;
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
          }
        }
        return part;
      });
      if (executable) return;
    }
    parts.push(source.slice(cursor, node.start), masked);
    cursor = node.end;
  }
  function visit(node) {
    if (!node?.type) return;
    if (
      (node.type === "MethodDefinition" || (node.type === "Property" && node.method)) &&
      !node.computed &&
      node.key.type === "Identifier"
    ) {
      const key = node.key;
      if (["fetch", "fetchLater", "importScripts"].includes(key.name)) {
        parts.push(source.slice(cursor, key.start), " ".repeat(key.end - key.start));
        cursor = key.end;
      }
    }
    if (node.type === "CallExpression") {
      let target = node.callee;
      if (target.type === "SequenceExpression") target = target.expressions.at(-1);
      if (target.type === "ChainExpression") target = target.expression;
      const api =
        target.type === "Identifier"
          ? target.name
          : target.type === "MemberExpression" &&
              target.object.type === "Identifier" &&
              ["window", "self", "globalThis"].includes(target.object.name)
            ? target.computed
              ? target.property.value
              : target.property.name
            : null;
      if (["fetch", "fetchLater", "importScripts"].includes(api))
        matches.push([getLineInfo(source, node.start).line, `${api}(`]);
    }
    if (
      node.type === "CallExpression" &&
      node.callee.type === "MemberExpression" &&
      !node.callee.computed &&
      node.callee.object.type === "Identifier"
    ) {
      const { object, property } = node.callee;
      const arg = node.arguments[0];
      if (
        (object.name === "JSON" && property.name === "parse") ||
        (object.name === "console" && /^(?:debug|info|log|warn|error)$/.test(property.name))
      ) {
        if (
          (arg?.type === "Literal" && typeof arg.value === "string") ||
          (arg?.type === "TemplateLiteral" && !arg.expressions.length)
        )
          mask(arg, object.name === "JSON");
      }
    }
    for (const key in node) {
      const child = node[key];
      if (Array.isArray(child)) child.forEach(visit);
      else if (child?.type) visit(child);
    }
  }
  visit(tree);
  const text = normalize(cursor ? parts.join("") + source.slice(cursor) : source);
  for (const match of text.matchAll(networkPattern))
    matches.push([getLineInfo(text, match.index).line, match[0]]);
  return matches;
}
for (const sample of [
  'JSON.parse(`{"pattern":"fetch("}`)',
  "class C { async fetch() {} }",
  "({ fetch() {} })",
  'console.warn("API fetch() unsupported")',
])
  assert.equal(networkMatches(sample).length, 0, sample);
for (const sample of [
  "fetch?.(url)",
  "fetch /* comment */ (url)",
  "(0, fetch)(url)",
  'window["fetch"](url)',
  "fetch(url)",
  "self.fetch(url)",
  "fetchLater(url)",
  "importScripts(url)",
  "class C { fetch() { fetch(url) } }",
  "({ [fetch(url)]() {} })",
  `console.warn(\`value: \${fetch(url)}\`)`,
  "JSON.parse(fetch(url))",
  'eval(JSON.parse(`{"code":"fetch(url)"}`).code)',
  'eval("fetch(url)")',
  'new Function("fet" + "ch(url)")',
  'const code = "fetch(url)"; eval(code)',
  'new Worker(URL.createObjectURL(new Blob(["fetch(url)"])))',
])
  assert.notEqual(networkMatches(sample).length, 0, sample);

function scan(name, source, original = source) {
  const text = normalize(source)
    .replace(/^(?:[ \t]*\/\/[^\n]*|[ \t]*\/\*\*[^\n]*?\*\/[ \t]*)$/gm, (comment) =>
      comment.replace(/electron-updater/g, "updater documentation"),
    )
    .replace(
      /"name": "@clerk\/(?:clerk-js|electron|mosaic|react|shared)", "version": "[0-9.]+", "license": "MIT", "noticeText":/g,
      '"name": "license metadata"',
    );
  const matches = [];
  const javascript = /\.[cm]?js$/i.test(name);
  if (javascript) {
    for (const [, path] of source.matchAll(/^\s*\/\/ ((?:\.\.\/|web-port\/)[^\r\n ]+)$/gm)) {
      if (service.test(path) || forbidden.test(path)) fail("bundled module", name + " " + path);
    }
  }
  for (const [kind, pattern] of rules) {
    if (javascript && pattern === networkPattern) {
      for (const [line, token] of networkMatches(original))
        fail(kind, `${name}:${line} ${token.slice(0, 60)}`);
      continue;
    }
    for (const match of text.matchAll(pattern)) matches.push([match.index, kind, match[0]]);
  }
  let line = 1,
    cursor = 0;
  for (const [index, kind, token] of matches.sort((a, b) => a[0] - b[0])) {
    while (cursor < index) if (text.charCodeAt(cursor++) === 10) line++;
    fail(kind, `${name}:${line} ${token.slice(0, 60)}`);
  }
}

const files = new Map();
function inventory(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) inventory(path);
    else if (entry.isFile()) files.set(slash(relative(app, path)), path);
    else fail("non-regular output", entry.name);
  }
}
assert(lstatSync(root).isDirectory());
inventory(root);
function read(name) {
  const path = files.get(out + "/" + name);
  assert(path, "Missing " + name);
  const text = readFileSync(path, "utf8");
  assert(text.trim(), "Empty " + name);
  return text;
}
const { inputs, outputs } = JSON.parse(read("metafile.json"));
const entries = Object.keys(inputs);
const origins = [];
const forbidden =
  /(?:^|\/)(?:__tests__|__fixtures__|fixtures?|tests?|\.audit|upstream|\.repos|apps\/(?:server|desktop)|@(?:clerk|sentry|segment|opentelemetry)|posthog[^/]*|electron-updater)(?:\/|$)|\.(?:test|spec|fixture)\.[cm]?[jt]sx?$/i;
const service =
  /apps\/web\/src\/(?:components\/)?(?:cloud|clerk|observability)\/|packages\/(?:client-runtime\/src\/relay\/(?!errorPresentation\.ts$)|shared\/src\/(?:connectAuth|codexAuthHandoff|relayTracing|providerAuthReturnUrl|cliRelease)\.ts$)|client-runtime\/src\/environment\/(?!index\.ts$|descriptor\.ts$|scoped\.ts$|endpoint\.ts$)/;
for (const key of entries) {
  if (key === "<define:import.meta.env>" || key === "web-port/desktop.tsx") continue;
  const path = slash(key).replace(/^(?:raw|inline|url|worker|worker&url):/, "");
  const local = slash(relative(app, resolve(app, path)));
  if (
    forbidden.test(path) ||
    forbidden.test(local) ||
    service.test(local) ||
    /\/components\/T3(?:Wordmark|AppIcon)\.tsx$/.test(local) ||
    !/^(?:web-port\/|\.\.\/(?:apps\/web\/(?:src\/|gt\.config\.json$)|packages\/[^/]+\/src\/|node_modules\/))/.test(
      local,
    )
  ) {
    fail("input", local);
    continue;
  }
  const file = key.startsWith("worker&url:") ? local.replace(/\.js$/, "") : local;
  const absolute = resolve(app, file);
  if (realpathSync(absolute) !== absolute || !lstatSync(absolute).isFile()) {
    fail("indirect input", file);
    continue;
  }
  origins.push([file, sha(readFileSync(absolute))]);
}
for (const asset of ["brand/icon.svg", "brand/glyph.svg", "boundary/brand.js"]) {
  if (!origins.some(([file]) => file === "web-port/" + asset)) fail("missing branding", asset);
}
for (const name of ["app.js", "app.css"]) {
  const graph = outputs[out + "/" + name]?.inputs;
  if (name === "app.js" && !graph?.["web-port/entry.tsx"]) fail("missing desktop entry", name);
  if (!graph || !Object.keys(graph).some((p) => p.startsWith("../apps/web/src/")))
    fail("missing upstream inputs", name);
}
for (const [key, output] of Object.entries(outputs)) {
  if (!files.has(key)) fail("missing output", key);
  if (!output.bytes || !Object.keys(output.inputs).length) fail("empty input graph", key);
  for (const input of Object.keys(output.inputs))
    if (!Object.hasOwn(inputs, input)) fail("untracked input", input);
  for (const item of output.imports)
    if (item.external && !item.path.startsWith("data:image/")) fail("external import", key);
}

const html = read("index.html");
const policy =
  "default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:";
// Match the complete generated shell without reconstructing markup across comments.
const expectedHtml = `<!doctype html>
<html lang="ja"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>TH2code</title><link rel="stylesheet" href="./app.css">
</head><body><div id="root"></div><script type="module" src="./app.js"></script></body></html>
`;
const validPolicy = (html) => html === expectedHtml;
assert.ok(!validPolicy(expectedHtml.replace("http-equiv", "http<!-- -->-equiv")));
assert.ok(!validPolicy(expectedHtml.replace("<head>", "<head><!--")));
if (!validPolicy(html)) fail("CSP or entry", "index.html");
scan("index.html", html);
const workers = new Map();
for (const [key, path] of files) {
  if (
    !/\.(?:[cm]?js|css|svg|html?)$/i.test(key) ||
    ["/app.js", "/app.css", "/index.html"].includes(key.slice(out.length))
  )
    continue;
  if (!Object.hasOwn(outputs, key)) fail("untracked asset", key);
  const bytes = readFileSync(path);
  if (/\.[cm]?js$/i.test(key)) {
    if (Object.hasOwn(outputs, key)) workers.set(sha(bytes), key);
    if (Object.hasOwn(outputs, key) && bytes.length !== outputs[key].bytes)
      fail("asset size mismatch", key);
  }
  scan(key, bytes.toString());
}
const embedded = new Set();
const js = read("app.js");
const body = js.replace(
  /Uint8Array\.fromBase64\("([A-Za-z0-9+/=]+)"\)\],\{type:"text\/javascript"\}|data:(?:text|application)\/javascript;base64,([A-Za-z0-9+/=]+)/g,
  (_, blob, data) => {
    const bytes = Buffer.from(blob ?? data, "base64");
    const id = sha(bytes);
    if (!workers.has(id)) {
      fail("unknown inline worker", id);
      scan(`inline-${id.slice(0, 12)}.js`, bytes.toString());
    }
    embedded.add(id);
    return "";
  },
);
for (const [id, path] of workers) if (!embedded.has(id)) fail("worker absent from bundle", path);
if (!workers.size) fail("missing worker graph", "metafile.json");
scan("app.js", body, js);
const css = read("app.css");
scan("app.css", css);
console.log("inputs", entries.length, "graph sha256", sha(entries.map(slash).sort().join("\n")));
console.log("current input contents sha256", sha(JSON.stringify(origins.sort())));
console.log("app.js", sha(js), "app.css", sha(css), "worker hashes", workers.size);
for (const [kind, locations] of findings) {
  console.error(
    kind,
    locations.size,
    [...locations]
      .sort((a, b) => Number(b.startsWith("app.")) - Number(a.startsWith("app.")))
      .slice(0, 12)
      .join("\n  "),
  );
}
console.log("Static privacy", findings.size ? "FAIL" : "PASS", "OS network NOT MEASURED");
if (findings.size) throw Error("Web-port static privacy audit failed");

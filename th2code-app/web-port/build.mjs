import { assertNoTracking } from "../scripts/tracking.mjs";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { build } from "esbuild";
import { actionSource } from "./actions.mjs";
import { archiveSource } from "./archive.mjs";
import { inlineAssets } from "./assets.mjs";
import boundary from "./boundary.mjs";
import { commandSource } from "./commands.mjs";
import { contractSource } from "./contracts.mjs";
import { diagnosticsSource } from "./diagnostics.mjs";
import { draftSource } from "./draft.mjs";
import { integrationSource } from "./integrations.mjs";
import { licenseSource } from "./licenses.mjs";
import { modelSource } from "./models.mjs";
import { namespaceSource } from "./namespace.mjs";
import { preferencesSource } from "./preferences.mjs";
import { privacySource } from "./privacy.mjs";
import { projectSource } from "./project.mjs";
import { settingsSource } from "./settings.mjs";
import { teamSource } from "./team.mjs";
import { transportSource } from "./transport.mjs";
import { voiceSource } from "./voice.mjs";
import { wasmSource } from "./wasm.mjs";

const { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } = NodeFS;
const { createRequire } = NodeModule;
const { dirname, extname, join, resolve, sep } = NodePath;
const { pathToFileURL } = NodeURL;

const port = import.meta.dirname;
const app = dirname(port);
const web = resolve(app, "../apps/web");
const src = join(web, "src");
const packages = resolve(app, "../packages");
const outdir = join(app, ".audit/web-port");
const upstream = createRequire(join(web, "package.json"));
// Source transforms match upstream multiline fragments using LF.
const read = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const missing = [
  join(port, "entry.tsx"),
  join(port, "root.tsx"),
  ...[
    "react",
    "react-dom",
    "tailwindcss",
    "@tailwindcss/vite",
    "@t3tools/client-runtime",
    "@t3tools/contracts",
    "@t3tools/shared",
  ].map((name) => join(web, "node_modules", name, "package.json")),
].filter((path) => !existsSync(path));
if (missing.length) throw new Error("Missing web-port inputs:\n" + missing.join("\n"));

const index = join(src, "index.css");
const tailwind = createRequire(upstream.resolve("@tailwindcss/vite"));
const { compile } = await import(pathToFileURL(tailwind.resolve("@tailwindcss/node")).href);
const { Scanner } = tailwind("@tailwindcss/oxide");
const compiler = await compile(read(index), { base: src, onDependency() {} });
const scanner = new Scanner({
  sources: [src, port].map((base) => ({
    base,
    pattern: "**/*.{ts,tsx,js,jsx,html}",
    negated: false,
  })),
});
const css = compiler.build(scanner.scan());

const options = {
  absWorkingDir: app,
  bundle: true,
  platform: "browser",
  target: "chrome130",
  jsx: "automatic",
  format: "esm",
  metafile: true,
  outdir,
  inject: [join(port, "transport.mjs")],
  nodePaths: [join(web, "node_modules")],
  alias: {
    "~": src,
    "lucide-react": dirname(upstream.resolve("lucide-react/package.json")),
    react: dirname(upstream.resolve("react/package.json")),
    "react-dom": dirname(upstream.resolve("react-dom/package.json")),
  },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env": JSON.stringify({
      PROD: true,
      DEV: false,
      MODE: "production",
      BASE_URL: "./",
      APP_VERSION: JSON.parse(read(join(app, "package.json"))).version,
    }),
    "import.meta.hot": "undefined",
  },
  loader: Object.fromEntries(
    ["png", "jpg", "webp", "svg", "gif", "woff", "woff2", "ttf", "mp3", "wasm", "glb"].map(
      (ext) => ["." + ext, "file"],
    ),
  ),
  assetNames: "assets/[name]-[hash]",
};

// Convert the eager PDF.js URL maps to static imports so esbuild includes each local asset.
function pdfAssets(source) {
  const imports = [];
  const body = source.replace(/import\.meta\.glob<string>\(\s*"([^"]+)",[^)]*\)/g, (_, pattern) => {
    const dir = dirname(pattern);
    const entries = readdirSync(resolve(src, "components/files", dir), { withFileTypes: true })
      .filter((file) => file.isFile() && !file.name.startsWith("."))
      .map((file) => {
        const key = dir + "/" + file.name;
        const id = "pdfAsset" + imports.length;
        imports.push(`import ${id} from ${JSON.stringify(key + "?url")};`);
        return JSON.stringify(key) + ":" + id;
      });
    return "({" + entries.join(",") + "})";
  });
  return imports.join("\n") + "\n" + body;
}

const root = join(src, "routes/__root.tsx");
const local = {
  name: "desktop-local",
  setup(ctx) {
    ctx.onResolve({ filter: /^https?:\/\// }, (args) => ({
      errors: [{ text: "Remote import: " + args.path }],
    }));
    ctx.onResolve({ filter: /[/\\]__root(\.tsx)?$/ }, (args) => {
      const path = args.path.startsWith("~/")
        ? resolve(src, args.path.slice(2))
        : resolve(args.resolveDir, args.path);
      if (path === root || path + ".tsx" === root) return { path: join(port, "root.tsx") };
    });
  },
};

function isolatedSource(file, source) {
  source = transportSource(file, privacySource(file, source));
  source = namespaceSource(file, source);
  source = diagnosticsSource(file, source);
  source = contractSource(file, source);

  // Give Effect services and schema classes desktop-local keys, leaving imports intact.
  source = source.replace(
    /((?:>\(\)|>|Context\.Service)\(\s*")@t3tools\/(client-runtime|contracts|shared|web)\/([\w/-]+)"/g,
    (_, start, pkg, key) =>
      start + "th2code/" + (pkg === "client-runtime" ? "runtime" : pkg) + "/" + key + '"',
  );
  if (file.endsWith("/contracts/src/managedPolicy.ts")) {
    return source.replace(
      "/** A generic electron-updater feed the desktop app updates from instead of GitHub. */",
      "",
    );
  }
  if (file.endsWith("/contracts/src/desktopBootstrap.ts")) {
    return source.replace(
      /; see @t3tools\/shared\/desktop(?:BootstrapToken|ReadinessProof)\./g,
      ".",
    );
  }
  if (file.endsWith("/components/settings/deviceHostConnectionChecks.ts")) {
    // esbuild can otherwise emit result3.tools, which contains an upstream hostname.
    return source
      .replace("const result = await probe(", "const hostSummary = await probe(")
      .replaceAll(/\bresult\.(kind|platforms|tools)\b/g, "hostSummary.$1");
  }
  if (file.endsWith("/components/pullRequest/PullRequestsPage.tsx")) {
    return source.replace(
      "Update your T3 Code servers to browse pull requests.",
      "Pull requests are unavailable.",
    );
  }
  if (file.endsWith("/i18n/initializeI18n.ts")) {
    // Retire the matching server update instruction in every inline locale.
    return source.replace(/([{,])"7b70b87449bbc2ac":"(?:[^"\\]|\\.)*"(,?)/g, (_, prefix, comma) =>
      prefix === "{" ? "{" : comma,
    );
  }
  return source;
}

const assets = {
  name: "web-assets",
  setup(ctx) {
    ctx.onResolve({ filter: /\?(raw|inline|url|worker|worker&url)$/ }, async (args) => {
      const [name, query] = args.path.split("?");
      const result = await ctx.resolve(name, {
        resolveDir: args.resolveDir,
        kind: "import-statement",
      });
      if (result.errors.length) return { errors: result.errors };
      return { path: query === "worker&url" ? result.path + ".js" : result.path, namespace: query };
    });
    const urlLoader = ctx.initialOptions.write === false ? "dataurl" : "file";
    for (const namespace of ["raw", "inline", "url"]) {
      ctx.onLoad({ namespace, filter: /.*/ }, async ({ path }) => {
        // URL imports bypass the main bundle, including its offline bindings.
        if (namespace === "url" && /\.m?js$/.test(path)) {
          const script = await build({
            ...options,
            entryPoints: [path],
            write: false,
            plugins: [local, boundary],
          });
          return { contents: script.outputFiles[0].contents, loader: urlLoader };
        }
        return {
          contents: path === index ? css : readFileSync(path),
          loader:
            namespace === "url"
              ? urlLoader
              : namespace === "raw" || path === index
                ? "text"
                : "dataurl",
        };
      });
    }
    ctx.onLoad({ namespace: "worker", filter: /.*/ }, ({ path }) => ({
      resolveDir: dirname(path),
      contents: `import url from ${JSON.stringify(path + "?worker&url")};
        export default class extends Worker { constructor(opts) { super(url, {...opts, type:"module"}) } }`,
    }));
    ctx.onLoad({ namespace: "worker&url", filter: /.*/ }, async ({ path }) => {
      const worker = await build({
        ...options,
        entryPoints: [path.slice(0, -3)],
        write: false,
        loader: Object.fromEntries(Object.keys(options.loader).map((ext) => [ext, "dataurl"])),
        plugins: [local, boundary, assets],
      });
      if (worker.outputFiles.length !== 1) throw new Error("Unexpected worker assets: " + path);
      return { contents: worker.outputFiles[0].contents, loader: "file" };
    });
    ctx.onLoad({ filter: /index\.css$/ }, ({ path }) => {
      if (path === index) return { contents: css, loader: "css", resolveDir: src };
    });
    ctx.onLoad({ filter: /[/\\]heic-to[/\\]dist[/\\]csp[/\\]heic-to\.js$/ }, ({ path }) => ({
      contents: transportSource(path.replaceAll("\\", "/"), read(path)),
      loader: "js",
    }));
    ctx.onLoad({ filter: /\.tsx?$/ }, ({ path }) => {
      const file = path.replaceAll("\\", "/");
      const loader = extname(path).slice(1);
      const checked = (contents) => {
        assertNoTracking(file, contents);
        return { contents, loader };
      };
      if (path.startsWith(packages + sep)) {
        return checked(isolatedSource(file, read(path)));
      }
      if (path === join(port, "session.ts")) {
        return checked(actionSource(file, archiveSource(file, read(path))));
      }
      if (path.startsWith(port + sep)) return checked(read(path));
      if (!path.startsWith(src + sep)) return;
      let source = settingsSource(file, read(path));
      source = licenseSource(file, source);
      source = commandSource(file, source);
      source = projectSource(file, source);
      source = modelSource(file, source);
      source = draftSource(file, source);
      source = archiveSource(file, source);
      source = preferencesSource(file, source);
      source = actionSource(file, source);
      source = integrationSource(file, source);
      source = teamSource(file, source);
      source = voiceSource(file, source);
      source = wasmSource(file, source);
      source = isolatedSource(file, source);
      assertNoTracking(file, source);
      if (path === join(src, "components/files/pdfDocument.ts")) source = pdfAssets(source);
      const imports = [];
      source = source.replace(/new URL\("([^"]+\.worker\.ts)", import\.meta\.url\)/g, (_, name) => {
        const id = "localWorkerURL" + imports.length;
        imports.push(`import ${id} from "${name}?worker&url";`);
        return id;
      });
      return { contents: imports.join("\n") + "\n" + source, loader };
    });
  },
};

rmSync(join(outdir, "assets"), { recursive: true, force: true });
const result = await build({
  ...options,
  stdin: {
    contents: 'import "@fontsource-variable/inter"; import "~/index.css"; import "./entry.tsx";',
    resolveDir: port,
    sourcefile: "desktop.tsx",
    loader: "tsx",
  },
  entryNames: "app",
  plugins: [local, boundary, assets],
});
await inlineAssets(outdir);
writeFileSync(join(outdir, "metafile.json"), JSON.stringify(result.metafile, null, 2));
writeFileSync(
  join(outdir, "index.html"),
  `<!doctype html>
<html lang="ja"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>th2code</title><link rel="stylesheet" href="./app.css">
</head><body><div id="root"></div><script type="module" src="./app.js"></script></body></html>
`,
);

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import boundary from "./boundary.mjs";

const { readdirSync, readFileSync, realpathSync, writeFileSync } = NodeFS;
const { join, resolve } = NodePath;
const { fileURLToPath } = NodeURL;

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(path, "utf8").trim();

export function localManifest(metafiles) {
  const th2 = read(join(root, "th2code-app/THIRD-PARTY.txt"));
  const config = JSON.parse(read(join(root, "third-party-licenses.config.json")));
  const mit = th2.match(/Permission is hereby granted[\s\S]*?SOFTWARE\./)?.[0];
  const modules = join(root, "apps/web/node_modules");
  const templates = {
    MIT: mit,
    ISC: th2.match(
      /Permission to use, copy, modify, and\/or distribute[\s\S]*?OF THIS SOFTWARE\./,
    )?.[0],
    "Apache-2.0": read(join(modules, "pdfjs-dist/LICENSE")),
    "CC0-1.0": read(join(modules, "pdfjs-dist/iccs/LICENSE")),
    "OFL-1.1": read(join(modules, "@fontsource-variable/inter/LICENSE"))
      .split("\n")
      .slice(1)
      .join("\n")
      .trim(),
  };
  const entries = [
    {
      name: "TH2code (THIRD-PARTY.txt)",
      version: null,
      kind: "custom",
      bundles: ["desktop"],
      license: "Multiple",
      sourceUrl: null,
      noticeText: th2,
    },
  ];

  function missingTemplate(id) {
    throw Error(`Missing local license template for ${id}`);
  }

  function configuredText(item) {
    if (!item) return "";
    if (item.name === "libghostty-vt") return th2.split("\nlibghostty-vt\n\n").at(1);
    if (item.noticeFile) {
      return read(join(root, item.noticeFile));
    }
    const notices = item.generatedNotices ?? (item.generatedNotice ? [item.generatedNotice] : []);
    return notices
      .flatMap((n) => [
        ...(n.preamble ?? []),
        ...(n.copyrights ?? []),
        templates[n.licenseId] ?? missingTemplate(n.licenseId),
      ])
      .filter(Boolean)
      .join("\n\n");
  }

  // Resolve from each real package directory so pnpm's nested versions stay distinct.
  const visited = new Set();
  const packages = new Map();
  const repositoryNotices = new Map();
  function visit(directory) {
    const dir = realpathSync(directory);
    if (visited.has(dir)) return;
    visited.add(dir);
    const file = join(dir, "package.json");
    const pkg = JSON.parse(read(file));
    const { name, version } = pkg;
    const key = `${name}@${version}`;
    if (name.startsWith("@t3tools/") || packages.has(key)) return;
    const repository = (pkg.repository?.url ?? pkg.repository ?? "")
      .toString()
      .replace(/^git\+/, "")
      .replace(/^github:/, "https://github.com/")
      .replace(/\.git$/, "");
    const override = config.packageOverrides.find(
      (o) =>
        (o.name === name || (repository && o.repositoryUrl === repository)) &&
        (!o.version || o.version === version),
    );
    const license = override?.license ?? pkg.license?.type ?? pkg.license;
    const directories =
      name === "pdfjs-dist"
        ? [dir, ...["cmaps", "iccs", "standard_fonts", "wasm"].map((sub) => join(dir, sub))]
        : [dir];
    const noticeText =
      directories
        .flatMap((folder) =>
          readdirSync(folder, { withFileTypes: true })
            .filter(
              (f) =>
                f.isFile() &&
                /^(?:licen[cs]e|copying|notice)(?:[._-].*)?$/i.test(f.name) &&
                !/\.(?:js|ts|json|map|pdf)$/i.test(f.name),
            )
            .map((f) => f.name)
            .sort()
            .map((f) => read(join(folder, f))),
        )
        .join("\n\n") || configuredText(override);
    const repoKey = repository && `${repository}#${license}`;
    if (repoKey && noticeText) repositoryNotices.set(repoKey, noticeText);
    if (!license) throw Error(`Missing local license metadata for ${key}`);
    packages.set(key, {
      repoKey,
      entry: {
        name,
        version,
        license,
        noticeText,
        bundles: ["web"],
        kind: "package",
        sourceUrl: null,
      },
    });
  }
  const dirs = new Set();
  const shipped = new Set();
  for (const { outputs } of metafiles) {
    for (const { inputs } of Object.values(outputs)) {
      for (const [input, { bytesInOutput }] of Object.entries(inputs)) {
        if (!bytesInOutput) continue;
        const path = input.replace(/^(?:url|inline|raw|worker(?:&url)?):/, "");
        shipped.add(path);
        const match = /^((?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(path);
        if (match) dirs.add(resolve(root, "th2code-app", match[1]));
        // Tailwind is compiled before esbuild sees index.css.
        if (resolve(root, "th2code-app", path) === join(root, "apps/web/src/index.css")) {
          dirs.add(join(modules, "tailwindcss"));
        }
      }
    }
  }
  const customSources = {
    "GitHub gemoji alias data": /\/githubEmojiAliases\.ts$/,
    "opencode Office viewers": /\/components\/files\/office\//,
    "Ionic keyboard assist": /\/softwareKeyboard\.ts$/,
    "Notification Sound 1 by deadrobotmusic": /\/notification-completion\.mp3$/,
    "Notification Sound 3 by deadrobotmusic": /\/notification-input\.mp3$/,
    "Folder_Whoosh.wav by BaggoNotes": /\/snap-shot-whoosh\.mp3$/,
    "Contarex camera shutter.wav by Tonik1105": /\/snap-shot-click\.mp3$/,
    "libghostty-vt": /\/ghostty\/vendor\/.*\.wasm$/,
    "Symbols Nerd Font Mono": /\/SymbolsNerdFontMono-.*\.woff2$/,
    "micromark-extension-llm-math": /\/(?:wordsHast\.ts|micromark-extension-llm-math\/)/,
    "KaTeX mathematical fonts": /\/KaTeX_.*\.(?:woff2?|ttf)$/,
  };
  const files = [...shipped];
  for (const item of config.customNotices) {
    if (!item.bundles?.includes("web")) continue;
    const pattern = customSources[item.name];
    if (!pattern) throw Error(`Unmapped web notice ${item.name}`);
    if (!files.some((file) => pattern.test(file))) continue;
    const noticeText = configuredText(item);
    if (!noticeText) throw Error(`Missing notice for ${item.name}`);
    entries.push({
      name: item.name,
      version: item.version ?? null,
      license: item.license,
      noticeText,
      bundles: ["web"],
      kind: "custom",
      sourceUrl: null,
    });
  }

  for (const dir of dirs) visit(dir);
  if (!packages.size) throw Error("No installed web dependencies found");
  for (const { repoKey, entry } of packages.values()) {
    entry.noticeText ||= repositoryNotices.get(repoKey);
    if (!entry.noticeText) throw Error(`Missing local notice for ${entry.name}`);
    entries.push(entry);
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, "en"));
  return { schemaVersion: 1, entries };
}

export function licenseSource(path, source) {
  if (!/(?:^|\/)components\/settings\/OpenSourceLicenses\.tsx$/.test(path.replaceAll("\\", "/"))) {
    return source;
  }
  const start = source.indexOf("class LicenseManifestLoadError");
  const end = source.indexOf("function LicenseNoticeRow(", start);
  if (start < 0 || end < 0 || !source.slice(start, end).includes("HttpClient.get(")) {
    throw Error(`Unexpected upstream license loader in ${path}`);
  }
  const imports = source
    .slice(0, start)
    .replace('import { FetchHttpClient, HttpClient } from "effect/http";', "");
  return (
    imports +
    "const licenseManifestAtom = Atom.make(Effect.succeed(" +
    JSON.stringify(marker) +
    "));\n\n" +
    source.slice(end)
  );
}

// The boundary plugin participates in both the main build and nested worker builds.
// Only the completed outputs tell us which packages survived tree shaking.
const marker = "__TH2CODE_LOCAL_LICENSE_MANIFEST__";
const setupBoundary = boundary.setup;
const workers = new Map();
boundary.setup = (build) => {
  setupBoundary(build);
  const options = build.initialOptions;
  if (!options.metafile) return;
  if (options.write === false) {
    build.onEnd((result) => {
      if (!result.errors.length) workers.set(options.entryPoints[0], result.metafile);
    });
    return;
  }
  if (options.stdin?.sourcefile !== "desktop.tsx") return;
  build.onStart(() => workers.clear());
  build.onEnd((result) => {
    if (result.errors.length) return;
    const file = join(options.outdir, "app.js");
    const source = readFileSync(file, "utf8");
    const token = JSON.stringify(marker);
    if (!source.includes(token)) throw Error("Missing desktop license manifest placeholder");
    const graphs = new Set([result.metafile]);
    for (const graph of graphs) {
      for (const output of Object.values(graph.outputs)) {
        for (const [input, info] of Object.entries(output.inputs)) {
          if (!info.bytesInOutput) continue;
          const entry = input.startsWith("worker&url:")
            ? input.slice("worker&url:".length, -".js".length)
            : input.replace(/^url:/, "");
          const child = workers.get(entry);
          if (child) graphs.add(child);
        }
      }
    }
    const manifest = localManifest(graphs);
    writeFileSync(
      file,
      source.replace(token, () => JSON.stringify(manifest)),
    );
  });
};

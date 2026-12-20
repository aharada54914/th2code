import { build } from "esbuild";
import { compile } from "tailwindcss";
import { readFileSync, readdirSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
const replay = process.argv[2] === "replay";
if (!replay) await import("./prepare-job.mjs");
const dir = replay ? ".audit/replay" : "dist";
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const options = {
  bundle: true,
  minify: true,
  legalComments: "eof",
  define: { "process.env.NODE_ENV": '"production"' },
};
for (const name of ["main", "preload"]) {
  const r = await build({
    ...options,
    entryPoints: ["host/" + name + ".ts"],
    metafile: true,
    platform: "node",
    external: ["electron"],
    format: "cjs",
    outfile: dir + "/" + name + ".cjs",
    define: {
      "import.meta.dirname": "__dirname",
      TEST_PROJECT: replay ? "process.env.TH2_FIXTURE" : '""',
      // The stage and ASAR contain only the audited bundles and shell.
      ...(name === "main" && {
        TH2_ICON_PNG: JSON.stringify(readFileSync("build/icon.png", "base64")),
      }),
    },
    plugins: replay
      ? [
          {
            name: "protocol",
            setup(b) {
              b.onResolve({ filter: /^\.\/providers\.ts$/ }, () => ({
                path: resolve("test/replay.ts"),
              }));
            },
          },
        ]
      : [],
  });
  if (!replay)
    writeFileSync(
      "artifacts/verification/" + name + "-inputs.json",
      JSON.stringify(Object.keys(r.metafile.inputs), null, 2),
    );
}
// Keep quotes inside arbitrary selectors such as [&_svg:not([class*='size-'])].
function rendererClasses() {
  const classes = new Set();
  for (const file of readdirSync("renderer", { recursive: true })) {
    if (!/\.[jt]sx?$/.test(file)) continue;
    const source = readFileSync(resolve("renderer", file), "utf8");
    for (const [token] of source.matchAll(/(?:\[[^\s\]]+\]|[^\s"'\x60{}<>\[])+/g)) {
      classes.add(token);
    }
  }
  return [...classes];
}

const ui = await build({
  ...options,
  entryPoints: ["renderer/main.tsx"],
  plugins: [
    {
      name: "renderer-theme",
      setup(b) {
        b.onLoad({ filter: /renderer[\\/]main\.tsx$/ }, ({ path }) => ({
          loader: "tsx",
          contents: 'import "./theme.css";\n' + readFileSync(path, "utf8"),
        }));
        b.onLoad({ filter: /renderer[\\/]theme\.css$/ }, async ({ path }) => {
          const compiler = await compile(readFileSync(path, "utf8"), {
            async loadStylesheet(id) {
              if (id !== "tailwindcss") throw Error("Unexpected CSS import " + id);
              const url = new URL(import.meta.resolve("tailwindcss/index.css"));
              return { base: "", content: readFileSync(url, "utf8") };
            },
          });
          return { loader: "css", contents: compiler.build(rendererClasses()) };
        });
      },
    },
  ],
  outfile: dir + "/ui.js",
  metafile: true,
});
if (!replay)
  writeFileSync(
    "artifacts/verification/ui-inputs.json",
    JSON.stringify(Object.keys(ui.metafile.inputs), null, 2),
  );
writeFileSync(
  dir + "/index.html",
  `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'"><title>TH2code</title><link rel="stylesheet" href="./ui.css"></head><body style="margin:0"><div id="root"></div><script src="./ui.js"></script></body></html>`,
);

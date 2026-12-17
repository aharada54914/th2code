import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const { readFile, writeFile } = NodeFSP;
const { extname, join } = NodePath;

const types = {
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pfb": "application/x-font-type1",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".mp3": "audio/mpeg",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".wasm": "application/wasm",
  ".glb": "model/gltf-binary",
};

// Match esbuild's flat assets/[name]-[hash] outputs, excluding loader query flags.
const jsAsset = /(["'])(\.\/assets\/[^"'/?#\\\r\n]+)(?:\?[^"'#\r\n]*)?(#[^"'\r\n]*)?\1/g;
const cssAsset =
  /url\(\s*(["']?)((?:\.\/)?assets\/[^"'/?#\\)\r\n]+?)(?:\?[^"'#)]*)?(#[^"')\s]*)?\1\s*\)/gi;

async function inlineFile(path, pattern, assets) {
  const source = await readFile(path, "utf8");
  const parts = [];
  let start = 0;
  for (const match of source.matchAll(pattern)) {
    const [, , ref, fragment = ""] = match;
    const name = ref.split("/").pop();
    const type = types[extname(name).toLowerCase()] ?? "application/octet-stream";
    const data = await readFile(join(assets, name), "base64");
    parts.push(source.slice(start, match.index));
    if (pattern === jsAsset && (type === "text/javascript" || type === "audio/mpeg")) {
      // The desktop CSP allows blob: for workers and media, but excludes data: there.
      parts.push(
        `URL.createObjectURL(new Blob([Uint8Array.fromBase64("${data}")],{type:"${type}"}))`,
      );
    } else {
      const url = JSON.stringify(`data:${type};base64,${data}${fragment}`);
      parts.push(pattern === cssAsset ? `url(${url})` : url);
    }
    start = match.index + match[0].length;
  }
  if (!start) return;
  parts.push(source.slice(start));
  return parts.join("");
}

export async function inlineAssets(outdir) {
  const assets = join(outdir, "assets");
  const files = [
    ["app.js", jsAsset],
    ["app.css", cssAsset],
  ];
  const outputs = await Promise.all(
    files.map(([file, pattern]) => inlineFile(join(outdir, file), pattern, assets)),
  );
  await Promise.all(
    files.map(([file], i) =>
      outputs[i] === undefined ? undefined : writeFile(join(outdir, file), outputs[i]),
    ),
  );
}

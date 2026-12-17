import * as NodeModule from "node:module";

const { createRequire } = NodeModule;

const upstream = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const runtimePath = "apps/web/src/terminal/ghostty/runtime.ts";
const previewPath = "apps/web/src/components/settings/SettingsFontPreviews.tsx";

export function wasmSource(path, source) {
  const file = path.replaceAll("\\", "/");
  if (file === previewPath || file.endsWith("/" + previewPath)) {
    // Match Vite's react({ compiler: true }) so setSurface doesn't restart the callback ref.
    const { transformSync } = upstream("oxc-transform-react");
    const result = transformSync(file, source, {
      jsx: { development: false, refresh: false },
      reactCompiler: {},
    });
    if (result.fatal || result.errors.length) {
      const diagnostics = result.errors.map((error) => error.message).join("\n");
      throw new Error(`React Compiler failed for ${path}: ${diagnostics}`);
    }
    return result.code;
  }
  if (file !== runtimePath && !file.endsWith("/" + runtimePath)) return source;

  const body = source
    .replace("ghostty-vt.wasm?url", "ghostty-vt.wasm?inline")
    .replace("ghostty-write-pty.wasm?url&no-inline", "ghostty-write-pty.wasm?inline")
    .replaceAll(
      /const response = await fetch\((ghosttyWasmUrl|ghosttyWritePtyWasmUrl)\);\s*if \(!response\.ok\) \{\s*throw new Error\([^\n]+\);\s*\}/g,
      "const wasmBytes = decodeWasm($1);",
    )
    .replaceAll("await response.arrayBuffer()", "wasmBytes");

  if (
    body.split(".wasm?inline").length !== 3 ||
    body.split("const wasmBytes = decodeWasm(").length !== 3 ||
    body.split("WebAssembly.instantiate(wasmBytes,").length !== 3 ||
    body.includes("fetch(")
  ) {
    throw new Error(`Unexpected Ghostty WASM loader in ${path}`);
  }

  return (
    body +
    `
function decodeWasm(url: string): Uint8Array {
  const binary = atob(url.slice(url.indexOf(",") + 1));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
`
  );
}

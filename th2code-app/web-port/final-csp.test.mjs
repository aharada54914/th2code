import * as Assert from "node:assert/strict";
import * as Test from "node:test";
import { assertFinalCsp } from "./final-csp.mjs";

const meta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src data: blob:; font-src data:; media-src blob:; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'">`;
const html = `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">${meta}<title>TH2code</title><link rel="stylesheet" href="./ui.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="./ui.js"></script></body></html>`;

Test.test("accepts the packaged desktop policy and module entry", () => {
  assertFinalCsp(html);
});

for (const [name, mutation] of [
  ["missing policy", html.replace(meta, "")],
  ["commented policy", html.replace(meta, `<!--${meta}-->`)],
  ["duplicate policy", html.replace(meta, meta + meta.toUpperCase())],
  ["policy in body", html.replace(meta, "").replace("<div", meta + "<div")],
  ["early script", html.replace(meta, '<script src="./ui.js"></script>' + meta)],
  ["network access", html.replace("connect-src 'none'", "connect-src *")],
  ["duplicate directive", html.replace("connect-src", "connect-src *; connect-src")],
  ["unsafe eval", html.replace("wasm-unsafe-eval", "unsafe-eval")],
  ["missing wasm transform", html.replace(" 'wasm-unsafe-eval'", "")],
  ["worker origin", html.replace("worker-src blob:", "worker-src 'self' blob:")],
  ["missing frame restriction", html.replace("; frame-src 'none'", "")],
  ["classic script", html.replace(' type="module"', "")],
]) {
  Test.test(`rejects ${name}`, () => {
    Assert.notEqual(mutation, html);
    Assert.throws(() => assertFinalCsp(mutation), /Unexpected final CSP/);
  });
}

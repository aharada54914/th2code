const policy =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src data: blob:; font-src data:; media-src blob:; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";

// The shell is static. Pin its markup so the only CSP is active before any resource loads.
const expected =
  '<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">' +
  `<meta http-equiv="Content-Security-Policy" content="${policy}">` +
  '<title>th2code</title><link rel="stylesheet" href="./ui.css"></head>' +
  '<body style="margin:0"><div id="root"></div><script type="module" src="./ui.js"></script></body></html>';

export function assertFinalCsp(html) {
  if (html !== expected) throw new Error("Unexpected final CSP or desktop HTML. Assembly stopped.");
}

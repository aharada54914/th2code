// Preload only in the isolated CLI process. Never forward a request.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
assert.equal(process.permission.has("net"), false);
assert.equal(process.permission.has("child"), false);
const digest = createHash("sha256");
const modes = [];
const key = process.env.GEMINI_API_KEY;
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  const raw = await req.text();
  const body = JSON.parse(raw);
  const part = body.input[1];
  const mode = part?.mime_type ?? (part ? "rag" : "route");
  modes.push(mode);
  assert.ok(
    req.url === "https://generativelanguage.googleapis.com/v1beta/decisions" &&
      req.method === "POST" &&
      req.redirect === "error",
  );
  assert.ok(key && req.headers.get("x-goog-api-key") === key);
  req.headers.delete("x-goog-api-key");
  assert.ok(!raw.includes(key) && !JSON.stringify([...req.headers]).includes(key));
  assert.ok(body.model === "gemini-decision-2" && body.questions.match.type === "noul");
  digest.update(raw).update("\n");
  if (process.env.SYNTHETIC_FAILURE && modes.length === 7)
    return Response.json({ error: { code: 401, message: key } }, { status: 401 });
  const n = modes.length;
  const score = (n >= 4 && n <= 9) || n === 13 || n === 14 ? 0.9 : 0.1;
  return Response.json({ answers: { match: { type: "noul", noul: score } } });
};
process.on("exit", () => {
  console.error(
    JSON.stringify({
      modes,
      hash: digest.digest("hex"),
      net: process.permission.has("net"),
    }),
  );
});

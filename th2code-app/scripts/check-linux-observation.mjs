import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const count = z.int().nonnegative();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const zero = z.literal(0);
const yes = z.literal(true);
const trace = z.object({
  traceFiles: count.min(2),
  traceSha256: hash,
  calls: z.object({ connect: count, sendto: count, sendmsg: count, sendmmsg: count }).strict(),
  resumed: count,
  unfinished: zero,
  malformed: zero,
  unknownDestination: zero,
  loopback: count,
  nonLoopback: count,
  localSocket: count,
});
const network = z.object({
  platform: z.literal("linux"),
  binary: hash,
  asar: hash,
  sandboxRequested: yes,
  positiveControl: yes,
  separateActiveChromiumControl: yes,
  nestedNodeControl: trace.extend({
    calls: z
      .object({
        connect: z.literal(1),
        sendto: zero,
        sendmsg: zero,
        sendmmsg: zero,
      })
      .strict(),
    loopback: z.literal(1),
    localSocket: zero,
    nonLoopback: zero,
  }),
  checks: z.array(trace.extend({ history: z.boolean() })).length(2),
});
function load(dir, file, schema) {
  const parsed = schema.safeParse(JSON.parse(readFileSync(join(dir, file), "utf8")));
  if (!parsed.success)
    throw Error(`${file} invalid field ${parsed.error.issues[0].path.join(".")}`);
  return parsed.data;
}
function check(dir) {
  const report = load(dir, "linux-network.json", network);
  const hashes = new Set([report.nestedNodeControl.traceSha256]);
  let calls = 0,
    nonLoopback = 0,
    externalURLs = 0;
  for (const history of [false, true]) {
    const row = report.checks.find((r) => r.history === history);
    if (!row || hashes.has(row.traceSha256)) throw Error("missing or duplicated trace");
    hashes.add(row.traceSha256);
    const total = Object.values(row.calls).reduce((a, b) => a + b, 0);
    const destinations = row.loopback + row.nonLoopback + row.localSocket;
    // sendmmsg can carry more than one destination in a single call.
    if (
      !total ||
      row.resumed > total ||
      destinations < total ||
      (!row.calls.sendmmsg && destinations !== total)
    )
      throw Error("inconsistent trace counts");
    calls += total;
    nonLoopback += row.nonLoopback;
    for (const passive of [false, true]) {
      const file = (passive ? "passive-" : "") + (history ? "history.json" : "packaged.json");
      const smoke = load(
        dir,
        file,
        z.object({
          mode: z.literal("packaged"),
          history: z.literal(history),
          restart: yes,
          netChecks: z
            .array(
              z.object({
                events: count.positive(),
                controlSeen: z.literal(!passive),
                externalURLs: count,
                t3: z.literal(false),
              }),
            )
            .length(2),
        }),
      );
      for (const sample of smoke.netChecks) externalURLs += sample.externalURLs;
    }
  }
  // IP addresses alone cannot establish whether an attempt originated in T3.
  console.log(
    JSON.stringify({
      result: "PASS",
      asar: report.asar,
      binary: report.binary,
      calls,
      nonLoopback,
      externalURLs,
      chromiumT3: false,
      osAttribution: "undetermined",
    }),
  );
}
try {
  check(process.argv[2] ?? "artifacts/verification");
} catch (error) {
  console.error("FAIL", error instanceof SyntaxError ? "invalid JSON" : error.message);
  process.exitCode = 1;
}

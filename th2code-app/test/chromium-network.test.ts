import assert from "node:assert/strict";
import test from "node:test";
import { chromiumNetwork, checkChromium } from "../scripts/chromium-network.mjs";

const control = "http://127.0.0.1:1234/th2-observation-control";
const log = (...rows: object[]) => JSON.stringify({ events: rows.map((params) => ({ params })) });

test("non-T3 endpoints are counted without leaking URL contents", () => {
  const report = chromiumNetwork(
    log(
      { url: control },
      { url: "https://t3.codes@provider.invalid/?secret=t3code.dev" },
      { url: "https://nott3.codes/t3.chat" },
      { url: "wss://t3.codes.example.com" },
      { url: "http://[::1]/" },
    ),
    control,
  );
  checkChromium(report);
  assert.deepEqual(report, { events: 5, controlSeen: true, externalURLs: 3, t3: false });
});

test("T3 destinations fail, including DNS attempts and redirects", () => {
  for (const params of [
    { url: "HTTPS://INGEST.T3.CODES.:443/batch/" },
    { url: "wss://user@t3.chat:8443/" },
    { url: "ws://t3.tools" },
    { url: "http://%74%33.gg" },
    { redirect_url: "https://t3code.dev/" },
    { host: "relay.t3code.app:443" },
    { hostname: "t3code.com." },
    { hostname: "ingest.t3code.codes" },
    { host_and_port: "t3.code:80" },
  ]) {
    assert.throws(
      () => checkChromium(chromiumNetwork(log({ url: control }, params), control)),
      /T3 network/,
    );
  }
});

test("control must be an actual URL event and absent in passive runs", () => {
  const noControl = log({ message: control }, { url: "https://provider.invalid/" });
  assert.throws(() => checkChromium(chromiumNetwork(noControl, control)), /control mismatch/);
  checkChromium(chromiumNetwork(noControl, null), false);
  assert.throws(
    () => checkChromium(chromiumNetwork(log({ url: control }), null), false),
    /control mismatch/,
  );
  assert.throws(() => chromiumNetwork(log(), null), /missing Chromium/);
});

test("T3 shared-service routes are scoped to the upstream repository and npm package", () => {
  for (const url of [
    "https://raw.githubusercontent.com/pingdotgg/t3code/main/apps/server/src/provider/model-manifest.json",
    "https://github.com/PingDotGG/T3Code/releases/download/v1/tool.zip",
    "https://api.github.com/repos/pingdotgg/t3code/releases",
    "https://registry.npmjs.org./%743/latest",
  ]) {
    for (const params of [{ url }, { redirect_url: url }])
      assert.throws(() => checkChromium(chromiumNetwork(log(params), null), false), /T3 network/);
  }
  for (const url of [
    "https://github.com/pingdotgg/t3code-other/releases",
    "https://raw.githubusercontent.com/another/t3code/main/README.md",
    "https://api.github.com/repos/pingdotgg/other",
    "https://registry.npmjs.org/t3-other/latest",
    "https://github.com.example.org/pingdotgg/t3code",
    "https://provider.invalid/?next=https://github.com/pingdotgg/t3code",
  ])
    checkChromium(chromiumNetwork(log({ url }), null), false);
});

import assert from "node:assert/strict";
import test from "node:test";
import { assertNoTracking } from "../scripts/tracking.mjs";

test("拒否対象の活動報告、識別子保存、計測 SDK とイベント送信を検出する", () => {
  for (const sample of [
    'localStorage.setItem("t3.backgroundActivity.clientId", uuid())',
    "request(WS_METHODS.serverReportClientActivity, payload)",
    'otherTransport(WS_METHODS["serverReportClientActivity"], payload)',
    'fetch("https://ingest.t3" + ".codes/batch/")',
    'request("server.reportClientActivity", payload)',
    'import { hashTelemetryId } from "@t3tools/shared/telemetryId"',
    'sessionStorage.setItem("distinctId", id)',
    'import sdk from "@amplitude/analytics-browser"',
    'window["post" + "hog"].capture(data)',
    "analytics?.identify(profile)",
    'telemetry["track"](messages)',
    String.raw`navigator["send\x42eacon"](url, data)`,
    "startSessionRecording()",
  ])
    assert.throws(() => assertNoTracking("fixture", sample), /Blocked .* in fixture/);
});

test("共有 RPC 型とプロバイダーの正規通信を許可する", () => {
  assertNoTracking("rpc.ts", "Rpc.make(WS_METHODS.serverReportClientActivity, {})");
  assertNoTracking("provider.ts", 'fetch("https://generativelanguage.googleapis.com")');
});

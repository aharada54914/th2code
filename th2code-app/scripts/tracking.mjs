export function normalize(text) {
  return text
    .replace(
      /\\+(?:x([\da-f]{2})|u([\da-f]{4})|u\{([\da-f]{1,6})\}|(\/))|%([\da-f]{2})/gi,
      (match, x, u, code, separator, percent) => {
        const n = parseInt(x ?? u ?? code ?? percent, 16);
        return separator ?? (n >= 32 && n < 127 ? String.fromCharCode(n) : match);
      },
    )
    .replace(/["'\x60][ \t]*\+[ \t]*["'\x60]/g, "");
}

// Inspect transformed first-party sources as well as emitted code. The RPC schema alone
// is shared with local clients, so flag sending the report, not declaring its type.
const tracking = [
  [
    "activity report",
    /backgroundActivity\.clientId|forkEnvironmentReport|makeBackgroundActivity\s*\(|client\.backgroundActivity\.report|\bserver\.?reportClientActivity\b/i,
  ],
  [
    "tracking endpoint",
    /\/\/(?:[\w.-]+\.)?(?:t3code\.(?:com|dev|app|codes?)|t3\.(?:codes?|chat|tools|gg))\b/i,
  ],
  [
    "tracking ID",
    /hashTelemetryId|telemetryIdentity|\b(?:distinctId|analyticsDeviceId|telemetryId|anonymousTrackingId)\b/i,
  ],
  [
    "tracking SDK",
    /posthog|@(?:segment|sentry|amplitude|mixpanel)\/|google-analytics\.com|\b(?:sessionReplay|recordSession|startSessionRecording)\s*\(/i,
  ],
  [
    "event collection",
    /\b(?:analytics|telemetry|mixpanel|amplitude)\s*(?:\??\.\s*|\[\s*["'])(?:track|identify|capture|record|init|setUser)\b|\bsendBeacon\b|\b(?:capture|send|track|upload|export|init)(?:Telemetry|Analytics)\w*\s*\(/i,
  ],
];
export function assertNoTracking(file, source) {
  const text = normalize(source)
    .replace(/\bserverReportClientActivity:\s*"server\.reportClientActivity"/g, "")
    .replace(/\b(?:Rpc\.)?make\d*\(WS_METHODS\.serverReportClientActivity,/g, "");
  for (const [rule, pattern] of tracking) {
    if (pattern.test(text)) throw new Error("Blocked " + rule + " in " + file);
  }
}

import assert from "node:assert/strict";

export const t3Host = /(?:^|\.)(?:t3\.(?:codes?|chat|tools|gg)|t3code\.(?:app|com|dev|codes?))$/i;
// Shared hosts are not evidence on their own. Inspect only the request path,
// never a query string, a redirect target embedded in text or a DNS label.
export function t3Route(host, path) {
  if (typeof path !== "string") return false;
  let pathname;
  try {
    pathname = decodeURIComponent(path.split(/[?#]/, 1)[0]);
  } catch {
    pathname = path.split(/[?#]/, 1)[0];
  }
  switch (host) {
    case "github.com":
    case "raw.githubusercontent.com":
      return /^\/pingdotgg\/t3code(?:\.git)?(?:\/|$)/i.test(pathname);
    case "api.github.com":
      return /^\/repos\/pingdotgg\/t3code(?:\/|$)/i.test(pathname);
    case "registry.npmjs.org":
      return /^\/t3(?:\/|$)/.test(pathname);
    default:
      return false;
  }
}
const localHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

// Keep only counts and flags. URL paths, userinfo and arbitrary log text
// can mention a domain without connecting to it.
export function chromiumNetwork(raw, control) {
  const { events } = JSON.parse(raw);
  assert.ok(Array.isArray(events) && events.length, "missing Chromium events");
  let externalURLs = 0,
    controlSeen = false,
    t3 = false;
  for (const { params } of events) {
    if (!params) continue;
    for (const value of [params.url, params.redirect_url]) {
      if (typeof value !== "string" || !/^(?:https?|wss?):/i.test(value)) continue;
      const parsed = URL.parse(value);
      assert.ok(parsed, "invalid Chromium network URL");
      const host = parsed.hostname.replace(/\.+$/, "");
      if (
        control === null
          ? /^http:\/\/127\.0\.0\.1:\d+\/th2-observation-control$/.test(value)
          : value === control
      )
        controlSeen = true;
      if (!localHosts.has(host)) externalURLs++;
      if (t3Host.test(host) || t3Route(host, parsed.pathname)) t3 = true;
    }
    // Resolver attempts can fail before a URL request is recorded.
    for (const value of [params.host, params.hostname, params.host_and_port]) {
      if (typeof value !== "string") continue;
      const endpoint = value.includes("://") ? value : "https://" + value;
      const host = URL.parse(endpoint)?.hostname.replace(/\.+$/, "");
      if (host && t3Host.test(host)) t3 = true;
    }
  }
  return { events: events.length, controlSeen, externalURLs, t3 };
}

export function checkChromium(report, expectControl = true) {
  assert.equal(report.controlSeen, expectControl, "Chromium control mismatch");
  assert.equal(report.t3, false, "T3 network attempt");
}

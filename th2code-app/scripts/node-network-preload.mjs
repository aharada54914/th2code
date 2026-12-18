// Test-only. Set NODE_OPTIONS only on a controlled Node fixture tree.
// The parent must also check the shared log when a child failure is ignored.
import dns from "node:dns";
import { appendFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import tls from "node:tls";
import { t3Host, t3Route } from "./chromium-network.mjs";

const log = process.env.TH2_TEST_NODE_NETWORK;
if (!log || process.versions.electron) throw Error("Expected a Node test fixture");
appendFileSync(log, "loaded\n");

function matches(input) {
  const [value, path] = Array.isArray(input) ? input : [input];
  if (typeof value !== "string") return false;
  const hostname = URL.parse("https://" + value)?.hostname;
  const host = hostname?.replace(/\.+$/, "");
  return !!host && (t3Host.test(host) || t3Route(host, path));
}

function rejectT3(protocol) {
  appendFileSync(log, protocol + ":t3\n");
  process.exitCode = 1;
  throw Error("T3 network attempt");
}

function observe(module, method, kind, destinations) {
  const original = module[method];
  module[method] = function (...args) {
    const blocked = destinations(...args).some(matches);
    const protocol = typeof kind === "function" ? kind(...args) : kind;
    if (blocked) rejectT3(protocol);
    appendFileSync(log, protocol + ":other\n");
    return Reflect.apply(original, this, args);
  };
}

function request(input, options) {
  const url = typeof input === "string" ? URL.parse(input) : input;
  if (url instanceof URL)
    return [
      [options?.hostname ?? url.hostname, options?.path ?? url.pathname],
      options?.servername,
    ];
  return [[input?.hostname ?? input?.host, input?.path], input?.servername];
}

function socket(first, second, third) {
  if (Array.isArray(first)) return socket(...first);
  if (typeof first === "object") return [first?.host, first?.servername];
  // A single nonnumeric string names a Unix socket or pipe.
  const host = Number(first) >= 0 && typeof second === "string" ? second : undefined;
  const options = typeof second === "object" ? second : third;
  return [host, options?.host, options?.servername];
}

for (const resolver of [dns, dns.promises]) observe(resolver, "lookup", "dns", (host) => [host]);
for (const method of ["get", "request"]) {
  observe(http, method, "http", request);
  observe(https, method, "https", request);
}
// Built-in fetch bypasses http.request. Inspect the initial URL before dispatch.
const fetchURL = (input) => (input instanceof Request ? input.url : input);
observe(
  globalThis,
  "fetch",
  (input) => (URL.parse(fetchURL(input))?.protocol === "http:" ? "http" : "https"),
  (input) => request(fetchURL(input)),
);
// Node initializes Undici lazily. Native fetch dispatches each followed hop
// through the same agent, including hops that reuse an existing connection.
void new Request("http://127.0.0.1");
const dispatcher =
  globalThis[Symbol.for("undici.globalDispatcher.2")] ??
  globalThis[Symbol.for("undici.globalDispatcher.1")];
const dispatch = dispatcher.dispatch;
dispatcher.dispatch = function (options, _handler) {
  const origin = URL.parse(options.origin);
  if (origin && matches([origin.hostname, options.path]))
    rejectT3(origin.protocol === "http:" ? "http" : "https");
  return Reflect.apply(dispatch, this, arguments);
};

observe(net, "connect", "net", socket);
observe(net, "createConnection", "net", socket);
observe(net.Socket.prototype, "connect", "net", socket);
observe(tls, "connect", "tls", socket);
syncBuiltinESMExports();

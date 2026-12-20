// esbuild injects these bindings into the desktop bundle and its bundled workers.
// Only embedded assets can be read. Never delegate to the browser's network stack.
async function readEmbeddedAsset(input, options) {
  options?.signal?.throwIfAborted();
  const url = typeof input === "string" ? input : (input.url ?? input.href);
  const comma = url?.indexOf(",");
  if (
    !url?.startsWith("data:") ||
    comma < 0 ||
    (options?.method ?? input.method ?? "GET") !== "GET"
  ) {
    throw new Error("Network requests are unavailable in TH2code.");
  }
  const header = url.slice(5, comma);
  const data = url.slice(comma + 1).split("#", 1)[0];
  const bytes = header.endsWith(";base64") ? Uint8Array.fromBase64(data) : decodeURIComponent(data);
  return new Response(bytes, {
    headers: { "Content-Type": header.replace(/;base64$/, "") || "text/plain" },
  });
}

class UnavailableRequest {
  constructor() {
    throw new Error("Network requests are unavailable in TH2code.");
  }
}

export {
  readEmbeddedAsset as fetch,
  readEmbeddedAsset as "globalThis.fetch",
  readEmbeddedAsset as "window.fetch",
  readEmbeddedAsset as "self.fetch",
  UnavailableRequest as XMLHttpRequest,
};

export function transportSource(path, source) {
  // heic-to embeds its worker as a string, outside esbuild's identifier resolution.
  if (path.endsWith("/heic-to/dist/csp/heic-to.js")) {
    if (
      source.split("new XMLHttpRequest").length !== 5 ||
      source.split('yield fetch(J,{credentials:"same-origin"})').length !== 2
    ) {
      throw new Error("Unexpected HEIC worker transport in " + path);
    }
    return source
      .replaceAll(
        "new XMLHttpRequest",
        '(()=>{throw new Error("HEIC network access is unavailable.")})()',
      )
      .replace(
        'yield fetch(J,{credentials:"same-origin"})',
        'yield Promise.reject(new Error("HEIC network access is unavailable."))',
      );
  }
  const file = path.match(/\/(apps\/web|packages\/client-runtime)\/src\/(.+)$/);
  if (!file) return source;
  function replace(start, end, body) {
    const i = source.indexOf(start);
    const j = end === null ? source.length : source.indexOf(end, i + start.length);
    if (i < 0 || j < 0 || source.lastIndexOf(start) !== i) {
      throw new Error("Unexpected transport source in " + path + ": " + start);
    }
    source = source.slice(0, i) + body + "\n" + source.slice(j);
  }

  switch (file[1] + "/" + file[2]) {
    case "packages/client-runtime/preview/serverBrowserStream.ts":
      replace(
        "const previewStreamUploadUrl =",
        "export interface PreviewStreamSelectMenu",
        `
        export function previewStreamDownloadUrl() {
          throw new Error("Browser downloads are unavailable in TH2code.");
        }
        export async function uploadPreviewStreamFiles() {
          throw new Error("Browser uploads are unavailable in TH2code.");
        }`,
      );
      replace(
        "const ACK_MESSAGE =",
        "export interface PreviewFramePainter",
        `
        export function createPreviewStreamClient(target, events) {
          let stopped = false;
          queueMicrotask(() => {
            if (!stopped) events.onUnavailable?.("Browser streaming is unavailable in TH2code.");
          });
          return {
            send: () => false, setFrameCap: () => false, setPaused() {},
            stop() { stopped = true; },
          };
        }`,
      );
      break;
    case "packages/client-runtime/device/stream.ts":
      replace(
        "const HID_USAGE_BY_CODE:",
        null,
        `
        export function createDeviceStreamClient(target, output, events) {
          const unavailable = () => events.onStatus("error", "Device streaming is unavailable in TH2code.");
          return {
            start: unavailable, stop() {}, setMjpegImage() {}, setDuoPanels() {},
            sendTouch: unavailable, sendRawTouch: unavailable, sendKey: unavailable,
            sendText: unavailable, pressButton: unavailable, rotate: unavailable,
            setOrientation: unavailable, controlDuo: unavailable,
          };
        }`,
      );
      break;
    case "packages/client-runtime/voice-input/stream.ts":
      return `export function openSpeechStream(input) {
        input.signal.throwIfAborted();
        throw new Error("Live transcription is unavailable in TH2code.");
      }`;
    case "packages/client-runtime/rpc/session.ts":
      replace("const SOCKET_OPEN_TIMEOUT =", "export class RpcSessionFactory", "");
      replace(
        "type InitialConfigError =",
        "export const layer =",
        `
        export const make = () => Effect.succeed(RpcSessionFactory.of({
          connect: () => Effect.fail(new ConnectionBlockedError({
            reason: "unsupported", detail: "Remote sessions are unavailable in TH2code.",
          })),
        }));`,
      );
      break;
    case "apps/web/components/device/deviceHubApi.ts":
      replace(
        "const openEventSource =",
        "export const DEVICE_EVENT_LOG_LIMIT",
        `
        export function subscribeDeviceForeground(target, onChange) {
          onChange(null);
          return () => {};
        }`,
      );
      replace(
        "export function subscribeDeviceEventLog(",
        null,
        `
        export function subscribeDeviceEventLog(target, onEvents) {
          onEvents([], true);
          return () => {};
        }`,
      );
      break;
    case "apps/web/components/guest/GuestPage.tsx":
      replace("    const source = new EventSource(", "  }, [shareId]);", "    setRejected(true);");
      break;
    case "apps/web/components/guest/guestTurnItemSource.ts":
      replace(
        "  const frames = Stream.callback",
        "  // `scan` emits",
        `
        const frames = Stream.fail(
          new GuestItemReadError(translatableMessage(msg("Output is no longer available."))),
        );`,
      );
      break;
    case "apps/web/lib/heicDecoder.ts":
      // Bundle the CSP decoder into each worker so it needs no script URL.
      return 'export const loadHeicDecoder = () => import("heic-to/csp");';
    case "apps/web/lib/attachmentUploadQueue.ts":
      replace(
        "  const xhr = new XMLHttpRequest();",
        "const canOperate =",
        `
          return Promise.reject(new Error("Remote uploads are unavailable in TH2code."));
        }`,
      );
      break;
  }
  return source;
}

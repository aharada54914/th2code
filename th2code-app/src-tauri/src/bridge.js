(() => {
  if (window.top !== window) return;
  // WebViews may retain an OS permission across calls. Each request also
  // needs a new, successful local recording action in this document.
  let until = 0;
  const now = performance.now.bind(performance);
  const media = navigator.mediaDevices;
  const denied = () =>
    Promise.reject(new DOMException("録音を許可していません", "NotAllowedError"));
  if (media && typeof media.getUserMedia === "function") {
    const proto = Object.getPrototypeOf(media);
    const capture = media.getUserMedia.bind(media);
    Object.defineProperty(proto, "getUserMedia", {
      configurable: false,
      writable: false,
      value(options) {
        const allowed = now() < until;
        const audio = options?.audio;
        if (!allowed || !audio || options.video) return denied();
        until = 0;
        const exact = audio.deviceId?.exact;
        return capture({ audio: typeof exact === "string" ? { deviceId: { exact } } : true });
      },
    });
    if (proto.getDisplayMedia)
      Object.defineProperty(proto, "getDisplayMedia", {
        configurable: false,
        writable: false,
        value: denied,
      });
  }
  for (const key of ["getUserMedia", "webkitGetUserMedia"]) {
    if (navigator[key])
      Object.defineProperty(Object.getPrototypeOf(navigator), key, {
        configurable: false,
        writable: false,
        value: denied,
      });
  }
  const invoke = (raw, action = null, audio = null) =>
    window.__TAURI_INTERNALS__.invoke("dispatch", { raw, action, audio }).catch((message) => {
      throw new Error(String(message));
    });
  Object.defineProperty(window, "th2", {
    value: Object.freeze({
      send: (command) => invoke(command),
      async startVoice() {
        if (!navigator.userActivation?.isActive) throw new Error("録音ボタンを押してください");
        until = 0;
        const deadline = now() + 5000;
        await invoke(null, "startVoice");
        until = deadline;
      },
      cancelVoice() {
        until = 0;
        return invoke(null, "cancelVoice");
      },
      async transcribe(wav) {
        until = 0;
        if (!(wav instanceof Uint8Array) || wav.length > 1920044)
          throw new Error("音声形式が不正です");
        let bytes = "";
        for (let i = 0; i < wav.length; i += 8192) {
          bytes += String.fromCharCode(...wav.subarray(i, i + 8192));
        }
        return invoke(null, "transcribe", btoa(bytes));
      },
    }),
  });
})();

import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeTest from "node:test";
import * as NodeVM from "node:vm";
import desktopTarget from "./desktop-target.cjs";
import { validatePreferences } from "./validate-electron-preferences.js";

const source = (name) =>
  NodeFS.readFileSync(new URL("../src-tauri/src/" + name, import.meta.url), "utf8");

NodeTest.test("Tauri uses the shared desktop icons and keeps its installation identity", () => {
  const read = (name) =>
    NodeFS.readFileSync(new URL("../src-tauri/" + name, import.meta.url), "utf8");
  const config = JSON.parse(read("tauri.conf.json"));
  NodeAssert.equal(config.productName, "TH2code");
  NodeAssert.equal(config.identifier, "local.th2code.desktop");
  NodeAssert.deepEqual(config.bundle.icon, [
    "../build/icon.png",
    "../build/icon.ico",
    "../build/icon.icns",
  ]);
  const plist = read("Info.plist");
  for (const [key, value] of Object.entries({
    CFBundleName: config.productName,
    CFBundleDisplayName: config.productName,
    CFBundleIdentifier: config.identifier,
    CFBundleExecutable: "th2code",
    CFBundleIconFile: "th2code.icns",
  })) {
    NodeAssert.ok(plist.includes(`<key>${key}</key><string>${value}</string>`), key);
  }
});

NodeTest.test("desktop targets preserve the Node architecture for native helpers", () => {
  for (const [platform, win, mac] of [
    ["win32", true, false],
    ["darwin", false, true],
    ["linux", false, false],
  ]) {
    for (const arch of ["x64", "arm64"]) {
      const target = desktopTarget({ platform: () => platform, arch: () => arch });
      NodeAssert.deepEqual(target, { win, mac, arch });
    }
  }
});

NodeTest.test(
  "microphone needs activation and a successful single-use grant for audio only",
  async () => {
    const captures = [];
    class Devices {
      getUserMedia(value) {
        captures.push(value);
        return Promise.resolve("stream");
      }
    }
    let time = 10;
    const navigator = { mediaDevices: new Devices(), userActivation: { isActive: false } };
    const window = { __TAURI_INTERNALS__: { invoke: async () => {} } };
    window.top = window;
    NodeVM.runInNewContext(source("bridge.js"), {
      window,
      navigator,
      DOMException,
      performance: { now: () => time },
    });
    const ask = (video = false) => navigator.mediaDevices.getUserMedia({ audio: true, video });
    await NodeAssert.rejects(window.th2.startVoice());
    await NodeAssert.rejects(ask());
    navigator.userActivation.isActive = true;
    await window.th2.startVoice();
    await NodeAssert.rejects(ask(true));
    NodeAssert.equal(await ask(), "stream");
    await NodeAssert.rejects(ask());
    await window.th2.startVoice();
    time += 5000;
    await NodeAssert.rejects(ask());
    await window.th2.startVoice();
    await window.th2.cancelVoice();
    await NodeAssert.rejects(ask());
    await window.th2.startVoice();
    NodeAssert.equal(await ask(), "stream");
    await NodeAssert.rejects(ask());
    NodeAssert.equal(JSON.stringify(captures), '[{"audio":true},{"audio":true}]');
    window.__TAURI_INTERNALS__.invoke = async () => {
      throw Error("denied");
    };
    await NodeAssert.rejects(window.th2.startVoice());
    await NodeAssert.rejects(ask());
  },
);

NodeTest.test(
  "migration preserves current values, skips unknown keys and rolls back failed writes",
  () => {
    const key = (n) => "th2code.thread-title.v1:00000000-0000-4000-8000-00000000000" + n;
    const store = new Map([[key(1), "current"]]);
    const localStorage = {
      getItem: (k) => store.get(k) ?? null,
      removeItem: (k) => store.delete(k),
      setItem(k, v) {
        if (k === key(3)) throw Error("quota");
        store.set(k, v);
      },
    };
    const { importLocalPreferences: apply } = NodeVM.runInNewContext(source("import.js"), {
      validatePreferences,
      localStorage,
    });
    const data = { [key(1)]: "old", [key(2)]: "new", other: "unrelated" };
    NodeAssert.throws(() => apply({ ...data, [key(3)]: "full" }), /quota/);
    NodeAssert.equal(store.size, 1);
    NodeAssert.equal(apply(data), 1);
    NodeAssert.equal(apply(data), 0);
    NodeAssert.deepEqual([...store.values()], ["current", "new"]);
  },
);

NodeTest.test("preference import shows a dismissible result outside React after DOM load", () => {
  class Element extends EventTarget {
    style = {};
    children = [];
    constructor(tag) {
      super();
      this.tag = tag;
    }
    setAttribute(key, value) {
      this[key] = value;
    }
    append(...children) {
      this.children.push(...children);
    }
    showModal() {
      this.modal = true;
    }
    close() {
      this.dispatchEvent(new Event("close"));
    }
    remove() {
      this.removed = true;
    }
  }
  const key = "th2code.thread-title.v1:00000000-0000-4000-8000-000000000001";
  const raw = JSON.stringify({ [key]: "<img src=x>" });
  for (const [input, expected] of [
    [raw, /追加 1 件/],
    ["{", /取り込めません/],
  ]) {
    const store = new Map();
    const localStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    };
    const document = new Element("document");
    document.readyState = "loading";
    document.createElement = (tag) => new Element(tag);
    const { importAndNotify: notify } = NodeVM.runInNewContext(source("import.js"), {
      validatePreferences,
      localStorage,
      document,
    });
    notify(input);
    NodeAssert.equal(store.size, input === raw ? 1 : 0);
    document.body = new Element("body");
    const root = new Element("div");
    document.body.append(root);
    document.dispatchEvent(new Event("DOMContentLoaded"));
    const [first, dialog] = document.body.children;
    NodeAssert.equal(first, root);
    NodeAssert.equal(dialog.tag, "dialog");
    NodeAssert.equal(dialog.modal, true);
    const [title, message, close] = dialog.children;
    NodeAssert.equal(dialog["aria-labelledby"], title.id);
    NodeAssert.equal(dialog["aria-describedby"], message.id);
    NodeAssert.match(message.textContent, expected);
    NodeAssert.doesNotMatch(message.textContent, /<img/);
    NodeAssert.equal(close.textContent, "閉じる");
    close.dispatchEvent(new Event("click"));
    NodeAssert.equal(dialog.removed, true);
  }
});

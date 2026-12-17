// Legacy renderer only. Launch dist/main.cjs directly because the app root starts web-port.
// node scripts/ux-layout.mjs /absolute/path/outside/checkout
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { _electron as electron } from "playwright";
import { checkChromium, chromiumNetwork } from "./chromium-network.mjs";

const root = resolve(import.meta.dirname, "..");
const legacyMain = join(root, "dist/main.cjs");
const repo = realpathSync(dirname(root));
const label = "この担当で実行開始";

assert.ok(process.argv[2], "Supply an output directory outside the checkout");
const output = resolve(process.argv[2]);
function outsideRepo(path) {
  const rel = relative(repo, realpathSync(path));
  assert.ok(
    rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel),
    "Output must be outside the checkout",
  );
}
let parent = output;
while (!existsSync(parent)) {
  assert.notEqual(parent, dirname(parent), "Output volume unavailable");
  parent = dirname(parent);
}
outsideRepo(parent);
mkdirSync(output, { recursive: true });
outsideRepo(output);
assert.ok(existsSync(legacyMain), "Missing legacy dist/main.cjs");

function scrollAreas(root = document) {
  return [root, ...root.querySelectorAll("*")].filter(
    (el) =>
      el.clientHeight &&
      el.scrollHeight > el.clientHeight &&
      (el === document.scrollingElement || /^(auto|scroll)$/.test(getComputedStyle(el).overflowY)),
  );
}

function horizontalOverflow() {
  const describe = (el) =>
    el && el.localName + (el.id ? `#${el.id}` : `.${[...el.classList].slice(0, 2).join(".")}`);
  const overflow = [];
  for (const el of document.querySelectorAll("*")) {
    if (!el.clientWidth || el.scrollWidth <= el.clientWidth) continue;
    const style = getComputedStyle(el);
    if (el === document.scrollingElement || style.overflowX !== "visible" || el.matches("button")) {
      overflow.push({
        element: describe(el),
        client: el.clientWidth,
        scroll: el.scrollWidth,
      });
    }
  }
  return overflow;
}

async function measure(button) {
  const rect = button.getBoundingClientRect();
  const icon = button.querySelector("svg");
  const text = icon.getBoundingClientRect();
  const describe = (el) => el?.localName;
  const ratio = await new Promise((resolve) => {
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect();
      resolve(entry.intersectionRatio);
    });
    observer.observe(button);
  });
  let blocked = null;
  function probe(clientX, clientY) {
    const hit = document.elementFromPoint(clientX, clientY);
    if (!button.contains(hit))
      blocked = {
        x: clientX - rect.left,
        y: clientY - rect.top,
        hit: describe(hit),
      };
  }
  probe(rect.left + rect.width / 2, rect.top + rect.height / 2);
  for (let y = text.top + 0.5; y < text.bottom && !blocked; y++)
    for (let x = text.left + 0.5; x < text.right && !blocked; x++) probe(x, y);

  // Chromium snaps curved edges to pixels. Preserve the fractional origin
  // in an empty viewport without copying ancestor clips or overlays.
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;inset:0;border:0;pointer-events:none";
  frame.width = String(Math.ceil(rect.width) + 4);
  frame.height = String(Math.ceil(rect.height) + 4);
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    const clone = button.cloneNode(false);
    const style = getComputedStyle(button);
    const left = 1 + rect.left - Math.floor(rect.left);
    const top = 1 + rect.top - Math.floor(rect.top);
    clone.style.cssText =
      "position:absolute;box-sizing:border-box;margin:0;padding:0;pointer-events:auto";
    Object.assign(clone.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      appearance: style.appearance,
      borderStyle: style.borderStyle,
      borderWidth: style.borderWidth,
      borderRadius: style.borderRadius,
    });
    doc.body.append(clone);
    const ref = clone.getBoundingClientRect();
    const hits = (x, y) => doc.elementFromPoint(left + x, top + y) === clone;
    if (
      ref.left !== left ||
      ref.top !== top ||
      ref.width !== rect.width ||
      ref.height !== rect.height ||
      !hits(rect.width / 2, rect.height / 2)
    )
      throw new Error("Invalid reference button geometry");
    for (let y = 0.5; y < rect.height && !blocked; y++)
      for (let x = 0.5; x < rect.width && !blocked; x++)
        if (hits(x, y)) probe(rect.left + x, rect.top + y);
  } finally {
    frame.remove();
  }
  return {
    width: innerWidth,
    height: innerHeight,
    theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    rect: rect.toJSON(),
    text: text.toJSON(),
    ratio,
    blocked,
    dark: document.documentElement.classList.contains("dark"),
    visible:
      icon.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      }) &&
      button.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      }),
    enabled: !button.matches(':disabled, [aria-disabled="true"]'),
    focused: button.matches(":focus-visible"),
  };
}

async function controlCenter(el, measureRatio = false) {
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const ratio = measureRatio
    ? await new Promise((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          resolve(entry.intersectionRatio);
        });
        observer.observe(el);
      })
    : undefined;
  const rect = el.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return {
    element: el.localName,
    ratio,
    rect: rect.toJSON(),
    hit: hit?.localName ?? null,
    clear:
      rect.width > 0 &&
      rect.height > 0 &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      el.contains(hit),
  };
}

function launchEnv(home) {
  const env = {
    HOME: home,
    TMPDIR: home,
    PATH: "/usr/bin:/bin",
    NODE_ENV: "production",
  };
  if (process.platform === "win32") {
    const { SystemRoot } = process.env;
    return {
      ...env,
      SystemRoot,
      PATH: join(SystemRoot, "System32"),
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      TEMP: home,
      TMP: home,
    };
  }
  if (process.platform === "linux") {
    for (const key of ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR"])
      if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function reachedBottom(scroll) {
  return scroll.length > 0 && scroll.every((s) => s.top > 0 && s.top === s.after);
}

async function run(result) {
  const { width, height, theme, errors } = result;
  const home = mkdtempSync(join(tmpdir(), "th2-layout-"));
  const log = join(home, "chromium.json");
  let app;
  try {
    app = await electron.launch({
      chromiumSandbox: true,
      args: [`--log-net-log=${log}`, `--user-data-dir=${home}`, legacyMain],
      env: launchEnv(home),
      timeout: 20000,
    });
    const page = await app.firstWindow({ timeout: 12000 });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.waitForURL(pathToFileURL(join(root, "dist/index.html")).href);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme });
    // Render from scratch at the requested dimensions before any interaction.
    await page.reload();
    const button = page.getByRole("button", { name: label, exact: true });
    await button.waitFor({ state: "attached" });
    // The host badge is hidden below the lg breakpoint.
    await page
      .getByText("ホスト接続中", { exact: true })
      .waitFor({ state: width >= 1024 ? "visible" : "attached" });
    assert.equal(await button.getAttribute("aria-label"), label);
    await page.evaluate(() => document.fonts.ready.then(() => true));

    const task = page.getByRole("textbox", { name: "依頼内容", exact: true });
    const sidebar = page.getByRole("complementary", {
      name: "サイドバー",
      exact: true,
    });
    const rail = page.getByRole("separator", { name: "サイドバーの幅" });
    const main = page.getByRole("main");
    const shortcut = process.platform === "darwin" ? "Meta" : "Control";
    const maxWidth = Math.max(208, width - 640);
    const initialWidth = Math.min(256, maxWidth);
    async function checkWidths(expected) {
      const content = await main.boundingBox();
      assert.equal(content.x, expected);
      assert.equal(content.width, width - expected);
      if (expected) {
        assert.equal((await sidebar.boundingBox()).width, expected);
        assert.equal(await rail.getAttribute("aria-valuenow"), String(expected));
      } else {
        assert.equal(await sidebar.count(), 0);
        assert.equal(await rail.count(), 0);
      }
    }
    async function snapshot(phase) {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      const screenshot = `${theme}-${width}x${height}-${phase}.png`;
      writeFileSync(join(output, screenshot), await page.screenshot({ scale: "css" }), {
        flag: "wx",
      });
      const overflow = await page.evaluate(horizontalOverflow);
      if (overflow.length) errors.push(`${phase}: horizontal overflow`);
      const frame = { phase, screenshot, overflow };
      result.frames.push(frame);
      return frame;
    }
    async function scrollToEnd(areas) {
      await areas.evaluate((els) => {
        for (const el of els) el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
      });
    }
    async function readScroll(areas, bottom) {
      const scroll = await areas.evaluate((els) =>
        els.map((el) => ({
          top: el.scrollTop,
          max: el.scrollHeight - el.clientHeight,
        })),
      );
      if (bottom) {
        const after = await areas.evaluate(async (els) => {
          for (const el of els) el.scrollBy({ top: el.scrollHeight, behavior: "instant" });
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          return els.map((el) => el.scrollTop);
        });
        scroll.forEach((s, i) => {
          s.after = after[i];
        });
        if (!reachedBottom(scroll)) errors.push("scroll did not reach bottom");
      }
      return scroll;
    }
    async function capture(phase, areas) {
      const frame = await snapshot(phase);
      const scroll = await readScroll(areas, phase === "bottom");
      const m = await button.evaluate(measure);
      Object.assign(frame, { scroll, ...m });
      const { rect, text } = m;
      const check = (ok, reason) => {
        if (!ok) errors.push(`${phase}: ${reason}`);
      };
      check(
        m.width === width &&
          m.height === height &&
          m.theme === theme &&
          m.dark === (theme === "dark"),
        "wrong viewport or theme",
      );
      check(
        m.visible &&
          m.enabled &&
          m.ratio === 1 &&
          rect.left >= 0 &&
          rect.top >= 0 &&
          rect.right <= width &&
          rect.bottom <= height,
        "start button hidden or clipped",
      );
      check(
        text.width > 0 &&
          text.height > 0 &&
          text.left >= rect.left &&
          text.right <= rect.right &&
          text.top >= rect.top &&
          text.bottom <= rect.bottom,
        "start icon clipped",
      );
      check(!m.blocked, "start button obstructed");

      if (phase === "initial")
        check(
          scroll.every((s) => s.top === 0),
          "unexpected initial scroll",
        );
      if (phase === "bottom") {
        await checkControl("lastField", task);
      }
      if (phase === "keyboard") check(m.focused, "start button lacks keyboard focus");
    }
    async function checkControl(name, locator) {
      const field = await locator.evaluate(controlCenter, true);
      result[name] = { ...field, enabled: await locator.isEnabled() };
      if (!field.clear || field.ratio !== 1 || !result[name].enabled)
        errors.push(`${name} hidden, disabled or clipped`);
    }
    await checkWidths(initialWidth);
    await capture("initial", await page.evaluateHandle(scrollAreas));
    const limit = await page.locator("*").count();
    async function checkFocus(key) {
      await page.keyboard.press(key);
      const active = page.locator(":focus");
      if (!(await active.count())) {
        errors.push(`${key}: no focused element`);
        return;
      }
      const center = await active.evaluate(controlCenter);
      if (!center.clear) errors.push(`${key}: focused ${center.element} obscured by ${center.hit}`);
      if (await task.and(active).count()) result.taskFocused = true;
    }
    for (let i = 1; i <= limit; i++) {
      await checkFocus("Tab");
      if (await rail.evaluate((el) => el === document.activeElement)) {
        result.railFocused = true;
        await checkFocus("ArrowRight");
        await checkWidths(Math.min(maxWidth, initialWidth + 8));
        await checkFocus("ArrowLeft");
        await checkWidths(initialWidth);
      }
      if (await button.evaluate((el) => el === document.activeElement)) {
        result.tabs = i;
        break;
      }
    }
    await capture("keyboard", await page.evaluateHandle(scrollAreas));
    assert.ok(result.railFocused, "Tab did not reach sidebar separator");
    if (!result.taskFocused) errors.push("Tab did not reach task field");
    assert.ok(result.tabs, "Tab did not reach start");
    await checkFocus("Shift+Tab");
    assert.equal(
      await button.evaluate((el) => el === document.activeElement),
      false,
      "focus trapped",
    );
    await checkFocus("Tab");
    assert.ok(
      await button.evaluate((el) => el.matches(":focus-visible")),
      "Tab did not return to start",
    );
    await page.getByRole("button", { name: "サイドバーを隠す" }).click();
    const show = page.getByRole("button", { name: "サイドバーを表示" });
    await show.waitFor();
    await checkWidths(0);
    await capture("collapsed", await page.evaluateHandle(scrollAreas));
    await show.click();
    await sidebar.waitFor();
    await checkWidths(initialWidth);
    await page.keyboard.press(`${shortcut}+n`);
    await task.and(page.locator(":focus")).waitFor();
    await checkControl("newTask", task);
    // A blank draft now fits. Exercise bottom reachability with a scrolling draft.
    await task.fill("レイアウト確認\n".repeat(40));
    assert.ok(
      await task.evaluate((el) => el.scrollHeight > el.clientHeight),
      "draft did not scroll",
    );
    const areas = await page.evaluateHandle(scrollAreas);
    await scrollToEnd(areas);
    await capture("bottom", areas);
    await task.fill("");
    await page.keyboard.press(`${shortcut}+k`);
    await page.getByRole("dialog", { name: "コマンドパレット", exact: true }).waitFor();
    const search = page.getByRole("combobox", {
      name: "コマンドやスレッドを検索",
    });
    await search.and(page.locator(":focus")).waitFor();
    await checkControl("search", search);
    await search.fill("新しいスレッド");
    await page.getByRole("option", { name: /新しいスレッド/ }).waitFor();
    await snapshot("search");
    await page.keyboard.press("Escape");
    await search.waitFor({ state: "hidden" });
    await task.and(page.locator(":focus")).waitFor();
    await page.keyboard.press(`${shortcut}+,`);
    const settings = page.getByRole("dialog", { name: "設定", exact: true });
    const menu = settings.getByRole("navigation", { name: "設定メニュー" });
    await settings.waitFor();
    await checkControl("settingsFocus", settings.locator(":focus"));
    const decision = settings.locator("summary").filter({ hasText: "Gemini Decision 2" });
    for (const [id, name, content] of [
      ["providers", "プロバイダー", "プロバイダー接続"],
      ["team", "チーム", "担当AIと依頼"],
      ["routing", "ルーティング", /Gemini Decision 2/],
      ["budget", "予算", "実行回数（1〜8）"],
      ["desktop", "デスクトップ", /^PC操作 ・/],
      ["forge", "Forge", "Forge Harness"],
      ["appearance", "外観", "色とテーマ"],
      ["shortcuts", "キーボードショートカット", "ショートカット"],
    ]) {
      const item = menu.getByRole("button", { name, exact: true });
      if (id !== "providers") await item.click();
      const heading = settings.getByRole("heading", {
        name,
        level: 1,
        exact: true,
      });
      await heading.waitFor();
      assert.equal(await item.getAttribute("aria-current"), "page");
      if (id !== "providers") await checkControl(`${id}Focus`, heading.and(page.locator(":focus")));
      await settings.getByText(content, { exact: true }).waitFor();
      assert.equal(await decision.count(), id === "routing" ? 1 : 0);
      const frame = await snapshot(id);
      const panels = await settings.evaluateHandle(scrollAreas);
      frame.scroll = await readScroll(panels, false);
      if (frame.scroll.some((s) => s.top !== 0)) errors.push(`${id}: unexpected initial scroll`);
      if (frame.scroll.length) {
        await scrollToEnd(panels);
        const bottom = await snapshot(`${id}-bottom`);
        bottom.scroll = await readScroll(panels, true);
      }
      if (id === "routing") await checkControl("lastControl", decision);
      await panels.dispose();
    }
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
    await task.and(page.locator(":focus")).waitFor();
    await capture("restored", await page.evaluateHandle(scrollAreas));
    await page.keyboard.press(`${shortcut}+b`);
    await show.waitFor();
    await checkWidths(0);
    const stack = page.locator("[data-chat-composer-stack]");
    const available = await stack.evaluate((el) => {
      const lane = el.parentElement;
      const style = getComputedStyle(lane);
      return lane.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    });
    assert.equal((await stack.boundingBox()).width, Math.min(available, 46 * 16));
    for (const [mode, cap] of [
      ["wide", 72 * 16],
      ["full", available],
      ["comfortable", 46 * 16],
    ]) {
      await page.keyboard.press(`${shortcut}+,`);
      await menu.getByRole("button", { name: "外観", exact: true }).click();
      await settings.getByRole("combobox", { name: "チャット幅" }).selectOption(mode);
      await settings.getByRole("button", { name: "チャットに戻る" }).click();
      await settings.waitFor({ state: "hidden" });
      await task.and(page.locator(":focus")).waitFor();
      await capture(mode, await page.evaluateHandle(scrollAreas));
      assert.equal((await stack.boundingBox()).width, Math.min(available, cap), mode);
    }
    await page.keyboard.press(`${shortcut}+b`);
    await sidebar.waitFor();
    await checkWidths(initialWidth);
    const state = await page.evaluate(() => window.th2.send({ type: "state" }));
    assert.equal(state.project, "");
    assert.equal(state.sessions.length, 0);
    assert.deepEqual(Object.values(state.health), Array(4).fill("未確認"));
  } finally {
    try {
      if (app) {
        await app.close();
        result.network = chromiumNetwork(readFileSync(log, "utf8"), null);
        checkChromium(result.network, false);
        assert.equal(result.network.externalURLs, 0, "external Chromium request");
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
}

const results = [];
for (const theme of ["light", "dark"]) {
  for (const width of [820, 1370]) {
    const result = { theme, width, height: 760, frames: [], errors: [] };
    results.push(result);
    try {
      await run(result);
    } catch (error) {
      result.errors.push(error.message);
    }
  }
}
writeFileSync(join(output, "measurements.json"), JSON.stringify(results, null, 2), { flag: "wx" });
assert.deepEqual(
  results.flatMap((r) => r.errors.map((e) => `${r.theme} ${r.width} ${e}`)),
  [],
);
console.log("UX layout PASS (legacy renderer only)", output);

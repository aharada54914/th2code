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
const repo = realpathSync(dirname(root));
const label = "この配役で実行を開始";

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
assert.ok(
	existsSync(join(root, "dist/main.cjs")),
	"Missing production dist/main.cjs",
);

function scrollAreas() {
	return [...document.querySelectorAll("*")].filter(
		(el) =>
			el.clientHeight &&
			el.scrollHeight > el.clientHeight &&
			(el === document.scrollingElement ||
				/^(auto|scroll)$/.test(getComputedStyle(el).overflowY)),
	);
}

async function measure(button) {
	const rect = button.getBoundingClientRect();
	const range = document.createRange();
	range.selectNodeContents(button);
	const text = range.getBoundingClientRect();
	const describe = (el) =>
		el &&
		el.localName +
			(el.id ? `#${el.id}` : `.${[...el.classList].slice(0, 2).join(".")}`);
	const overflow = [];
	for (const el of document.querySelectorAll("*")) {
		if (!el.clientWidth || el.scrollWidth <= el.clientWidth) continue;
		const style = getComputedStyle(el);
		if (
			el === document.scrollingElement ||
			style.overflowX !== "visible" ||
			el === button
		) {
			overflow.push({
				element: describe(el),
				client: el.clientWidth,
				scroll: el.scrollWidth,
			});
		}
	}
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
		theme: matchMedia("(prefers-color-scheme: dark)").matches
			? "dark"
			: "light",
		rect: rect.toJSON(),
		text: text.toJSON(),
		ratio,
		blocked,
		overflow,
		visible: button.checkVisibility({
			opacityProperty: true,
			visibilityProperty: true,
		}),
		enabled: !button.matches(':disabled, [aria-disabled="true"]'),
		focused: button.matches(":focus-visible"),
	};
}

async function controlCenter(el, measureRatio = false) {
	await new Promise((done) =>
		requestAnimationFrame(() => requestAnimationFrame(done)),
	);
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
	const hit = document.elementFromPoint(
		rect.left + rect.width / 2,
		rect.top + rect.height / 2,
	);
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
		for (const key of [
			"DISPLAY",
			"XAUTHORITY",
			"WAYLAND_DISPLAY",
			"XDG_RUNTIME_DIR",
		])
			if (process.env[key]) env[key] = process.env[key];
	}
	return env;
}

function reachedBottom(scroll) {
	return (
		scroll.length > 0 && scroll.every((s) => s.top > 0 && s.top === s.after)
	);
}

async function run(result) {
	const { width, height, theme, errors } = result;
	const home = mkdtempSync(join(tmpdir(), "th2-layout-"));
	const log = join(home, "chromium.json");
	let app;
	try {
		app = await electron.launch({
			chromiumSandbox: true,
			args: [`--log-net-log=${log}`, `--user-data-dir=${home}`, root],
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
		await page.getByText("接続中", { exact: true }).first().waitFor();
		await page.evaluate(() => document.fonts.ready.then(() => true));
		const areas = await page.evaluateHandle(scrollAreas);
		const task = page.getByRole("textbox", { name: "依頼内容", exact: true });
		const lastControl = page
			.locator('[aria-labelledby="pane-team"] .pane-body summary')
			.filter({ hasText: "Gemini Decision 2" })
			.first();
		async function capture(phase) {
			await page.evaluate(async () => {
				await document.fonts.ready;
				await new Promise((done) =>
					requestAnimationFrame(() => requestAnimationFrame(done)),
				);
			});
			const screenshot = `${theme}-${width}x${height}-${phase}.png`;
			writeFileSync(
				join(output, screenshot),
				await page.screenshot({ scale: "css" }),
				{ flag: "wx" },
			);
			const scroll = await areas.evaluate((els) =>
				els.map((el) => ({
					top: el.scrollTop,
					max: el.scrollHeight - el.clientHeight,
				})),
			);
			const m = await button.evaluate(measure);
			result.frames.push({ phase, screenshot, scroll, ...m });
			const { rect, text } = m;
			const check = (ok, reason) => {
				if (!ok) errors.push(`${phase}: ${reason}`);
			};
			check(
				m.width === width && m.height === height && m.theme === theme,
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
				"start label clipped",
			);
			check(!m.blocked, "start button obstructed");
			check(!m.overflow.length, "horizontal overflow");
			if (phase === "initial")
				check(
					scroll.every((s) => s.top === 0),
					"unexpected initial scroll",
				);
			if (phase === "bottom") {
				const after = await areas.evaluate(async (els) => {
					for (const el of els)
						el.scrollBy({ top: el.scrollHeight, behavior: "instant" });
					await new Promise((done) =>
						requestAnimationFrame(() => requestAnimationFrame(done)),
					);
					return els.map((el) => el.scrollTop);
				});
				scroll.forEach((s, i) => {
					s.after = after[i];
				});
				check(reachedBottom(scroll), "scroll did not reach bottom");
				for (const [name, locator] of [
					["lastField", task],
					["lastControl", lastControl],
				]) {
					const field = await locator.evaluate(controlCenter, true);
					result[name] = { ...field, enabled: await locator.isEnabled() };
					check(
						field.clear && field.ratio === 1 && result[name].enabled,
						`${name} hidden, disabled or clipped`,
					);
				}
			}
			if (phase === "keyboard")
				check(m.focused, "start button lacks keyboard focus");
		}
		await capture("initial");
		await areas.evaluate((els) => {
			for (const el of els)
				el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
		});
		await capture("bottom");
		const limit = await page.locator("*").count();
		async function checkFocus(key) {
			await page.keyboard.press(key);
			const active = page.locator(":focus");
			if (!(await active.count())) {
				errors.push(`${key}: no focused element`);
				return;
			}
			const center = await active.evaluate(controlCenter);
			if (!center.clear)
				errors.push(
					`${key}: focused ${center.element} obscured by ${center.hit}`,
				);
			if (await task.evaluate((el) => el === document.activeElement))
				result.taskFocused = true;
		}
		for (let i = 1; i <= limit; i++) {
			await checkFocus("Tab");
			if (await button.evaluate((el) => el === document.activeElement)) {
				result.tabs = i;
				break;
			}
		}
		await capture("keyboard");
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
				assert.equal(
					result.network.externalURLs,
					0,
					"external Chromium request",
				);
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
writeFileSync(
	join(output, "measurements.json"),
	JSON.stringify(results, null, 2),
	{ flag: "wx" },
);
assert.deepEqual(
	results.flatMap((r) => r.errors.map((e) => `${r.theme} ${r.width} ${e}`)),
	[],
);
console.log("UX layout PASS", output);

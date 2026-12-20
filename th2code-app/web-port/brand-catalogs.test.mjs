import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseExpressionAt } from "acorn";
import { brandText, createCatalogMapper } from "./brand-catalogs.mjs";
import { brandSource } from "./branding.mjs";
import { privacySource } from "./privacy.mjs";

const web = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const { hashSource } = createRequire(web.resolve("gt-react"))("generaltranslation/id");
const key = (source, dataFormat = "MESSAGE_TREE") => hashSource({ source, dataFormat });

test("表示名を置き換えても URL・権利表記・サービス名・内部識別子は変えない", () => {
  assert.equal(
    brandText("T3 Code home / T3 team / T3Code"),
    "TH2code home / TH2code team / TH2code",
  );
  for (const spelling of ["T3code", "T3 code", "T3  Code", "T3\u00a0code", "T3CODE"]) {
    assert.equal(brandText(spelling + " home"), "TH2code home");
  }
  assert.equal(
    brandText("T3-Code-Startseite, T3-Tools, T3 Codes", true),
    "TH2code-Startseite, TH2code-Tools, TH2codes",
  );
  assert.equal(
    brandText("使用T3 Code进行开发、T3の設定、T3가"),
    "使用TH2code进行开发、TH2codeの設定、TH2code가",
  );
  for (const literal of [
    "T3 Tools Inc.",
    "T3 Connect",
    "T3 Chat",
    "T3-Mode-Limit",
    "[!T3-INSIGHT-n-3]",
    "T3 analytics",
    "T3 telemetry",
    "T3 relay",
    "T3-xxx",
    "const { workflow, step, agent, ask, stop } = T3;",
    "T3CODE_KEY",
    "T3_CODE_FLAG",
    "t3-code://open",
    "t3.codes",
    "T3Code.dev",
    "t3.json",
    "https://github.com/org/T3Code?q=T3",
    "C:\\Temp\\T3Code",
    "TH2code",
  ]) {
    assert.equal(brandText(literal), literal);
    assert.equal(brandText(literal, true), literal);
  }
});

test("GT の形式に合わせてキーを再計算し、入れ子の訳文と変数を維持する", () => {
  const plural = [["count", "plural", { other: [["count"], " T3 threads"] }]];
  const jsx = ["Restart T3 Code on ", { i: 1, v: "v" }, "."];
  const mapper = createCatalogMapper({ [key(plural)]: plural, [key(jsx, "JSX")]: jsx }, new Set());
  const dictionary = mapper({
    [key(plural)]: [["count", "plural", { other: ["T3 スレッド ", ["count"], " 件"] }]],
    [key(jsx, "JSX")]: [{ i: 1, v: "v" }, " で T3 Code を再起動してください。"],
  });
  const updated = [["count", "plural", { other: [["count"], " TH2code threads"] }]];
  const restarted = ["Restart TH2code on ", { i: 1, v: "v" }, "."];
  assert.deepEqual(dictionary, {
    [key(updated)]: [["count", "plural", { other: ["TH2code スレッド ", ["count"], " 件"] }]],
    [key(restarted, "JSX")]: [{ i: 1, v: "v" }, " で TH2code を再起動してください。"],
  });
});

test("未対応のキーと改名による衝突で訳文を失わない", () => {
  assert.throws(() => createCatalogMapper({ unknown: "T3 Code" }, new Set()), /Cannot reproduce/);
  const collision = { [key("T3")]: "T3", [key("T3 Code")]: "T3 Code" };
  assert.throws(() => createCatalogMapper(collision, new Set()), /Duplicate branded/);
  const mapped = createCatalogMapper(collision, new Set([key("T3")]));
  assert.deepEqual(mapped(collision), { [key("TH2code")]: "TH2code" });
});

test("サイドバーの表示と計測に同じロゴを使い、ツールの検索キーも表示名に合わせる", () => {
  const transformed = (file) => {
    const path = fileURLToPath(new URL("../../" + file, import.meta.url));
    return brandSource(path.replaceAll("\\", "/"), readFileSync(path, "utf8"));
  };
  const sidebar = transformed("apps/web/src/components/sidebar/SidebarChrome.tsx");
  assert.equal(sidebar.match(/<BrandName \/>/g)?.length, 2);
  assert.doesNotMatch(sidebar, /SidebarBrandMark/);
  const tools = transformed("packages/client-runtime/src/work-log/t3ToolSentences.ts");
  assert.ok(tools.includes("Create\\nCreating\\nCreated\\nTH2code threads"));
  assert.doesNotMatch(tools, /\\nT3 /);
});

test("組み込み全言語でホームを引け、元の ID で除外した通知や旧名が残らない", () => {
  const dir = new URL("../../apps/web/src/i18n/", import.meta.url);
  const path = fileURLToPath(new URL("initializeI18n.ts", dir));
  const source = privacySource(path, readFileSync(path, "utf8"));
  const prefix = "const catalogs = ";
  const catalogs = parseExpressionAt(source, source.indexOf(prefix) + prefix.length, {
    ecmaVersion: "latest",
  });
  const files = readdirSync(new URL("translations/", dir))
    .filter((name) => name.endsWith(".json") && name !== "en.json")
    .sort();
  assert.deepEqual(catalogs.properties.map((p) => p.key.value + ".json").sort(), files);
  for (const { key: locale, value } of catalogs.properties) {
    const data = source.slice(value.body.start, value.body.end);
    const messages = JSON.parse(data);
    const example = key(
      "For example, th2code or th2code/ produces th2code/add-search. Leave empty for no prefix.",
    );
    assert.match(messages[example], /th2code\/add-search/, locale.value);
    const home = messages[key("TH2code home")];
    assert.match(home, /TH2code/, locale.value);
    if (locale.value === "ja") assert.equal(home, "TH2code ホーム");
    if (locale.value === "de") assert.match(messages.f932a5c20cca3fa7, /TH2code/);
    // Only the existing checkout filename is valid in visible copy.
    assert.doesNotMatch(data, /\bT3\b|\bt3\b(?!\.json\b)/, locale.value);
    assert.doesNotMatch(data, /\bt3code\b|TH2code[ -]Code/i, locale.value);
    for (const id of [
      key("T3 Code home"),
      "a9f2a7ce37dd18ec",
      "b1452506ac0b94fd",
      "42134b796d771b20",
      "7b70b87449bbc2ac",
      key("Update your TH2code servers to browse pull requests."),
      "b089e0792d542bed",
      "02e1b594e2acb6ed",
      "a0027242afc82925",
      "a5660eb857f3a3e2",
      "f3bab99c3035d8e4",
      "6d39b0ef101b8992",
      key("Agents send no feedback to the TH2code team."),
      key(
        "Agents also report TH2code problems they hit on their own, such as a TH2code tool that failed.",
      ),
    ])
      assert.ok(!Object.hasOwn(messages, id), locale.value + " " + id);
  }
});

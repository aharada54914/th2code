import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatMarkdown } from "../renderer/chat/ChatMarkdown.tsx";

function render(text: string) {
  return renderToStaticMarkup(createElement(ChatMarkdown, { text }));
}

test("HTML, destinations and image payloads cannot create active elements or resource hints", () => {
  const html = render(
    [
      "[**表示**](javascript:alert(1)) [ファイル](file:///private) <https://example.invalid>",
      "![説明](https://image.invalid) [![画像](data:image/svg+xml,bad)](https://target.invalid)",
      "",
      '<img src="https://tracker.invalid" onerror="alert(1)">',
      "",
      "<script>alert(1)</script><iframe srcdoc='bad'></iframe>",
    ].join("\n"),
  );
  assert.match(html, /<a><strong>表示<\/strong><\/a>/);
  assert.match(html, /画像：説明/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(
    html,
    /<(?:script|img|iframe|link|svg|object|style)\b|<[^>]*\s(?:href|src|srcdoc|onerror)=/i,
  );
  assert.doesNotMatch(html, /javascript:|file:|data:image|image\.invalid|target\.invalid/);
});

test("code fences escape both language metadata and body", () => {
  const html = render('~~~ts" autofocus\n</code><img src=x> &\n~~~');
  assert.match(html, /data-language="ts&quot;"/);
  assert.match(html, /aria-label="コードをコピー"/);
  assert.match(html, /<pre><code>&lt;\/code&gt;&lt;img src=x&gt; &amp;<\/code><\/pre>/);
  assert.doesNotMatch(html, /<img|autofocus/i);
});

test("nested formatting, tasks and aligned table cells preserve inert content", () => {
  const html = render(
    [
      "## 見出し",
      "",
      "> *引用*",
      "",
      "3. 項目",
      "   - [x] ~~完了~~",
      "",
      "| 列 | 値 |",
      "| --- | ---: |",
      "| `名前` | [値](https://example.invalid) |",
    ].join("\n"),
  );
  assert.match(html, /<h2>見出し<\/h2>/);
  assert.match(html, /<blockquote><p><em>引用<\/em>/);
  assert.match(html, /<ol start="3">.*<ul>.*disabled="" checked="".*<del>完了<\/del>/s);
  assert.match(html, /<th>列<\/th>/);
  assert.match(html, /<td><code>名前<\/code><\/td><td style="text-align:right"><a>値<\/a>/);
});

test("oversize, deep, dense and expanding inputs retain escaped plaintext", () => {
  for (const payload of [
    "長".repeat(100000),
    "> ".repeat(100) + "end",
    "[".repeat(5000),
    "a|".repeat(200) + "\n" + "---|".repeat(200) + "\n" + "a\n".repeat(200),
    "- ".repeat(70) + "end",
  ]) {
    const html = render("# <img>\n" + payload);
    assert.match(html, /whitespace-pre-wrap"># &lt;img&gt;\n/);
    assert.doesNotMatch(html, /<img|<h1|<table/);
    assert.ok(html.includes(payload.replaceAll(">", "&gt;")));
  }
});

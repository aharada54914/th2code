import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { createMarkdownRenderer } from "./markdownRenderer";

// Visible in the markup, so every URL attribute must pass through it.
const urlTransform = (url: string) => `${url}#seen`;

describe("createMarkdownRenderer", () => {
  const renderer = createMarkdownRenderer({
    markdown: { math: false, breaks: false, escapeHtml: false, insights: false, extensions: {} },
    components: {},
    urlTransform,
  });
  const render = (text: string) => renderer.element(renderer.parse(text));
  const renderAndRemember = (text: string) => {
    const entry = renderer.parse(text);
    renderer.remember(entry);
    return renderer.element(entry);
  };

  it("passes every URL attribute through the transform", () => {
    const html = renderToStaticMarkup(
      render('![shot](./shot.png) and [a link](https://example.com "t") and <img src="b.png">'),
    );
    expect(html).toContain('src="./shot.png#seen"');
    expect(html).toContain('href="https://example.com#seen"');
    expect(html).toContain('src="b.png#seen"');
  });

  it("keeps untagged blocks separate from default and streamed speech ranges", () => {
    const text = "- Reply";
    const plain = renderer.parse(text, null);
    renderer.remember(plain);
    expect(renderToStaticMarkup(renderer.element(plain))).not.toContain("data-speech-");

    const start = renderer.parse(text);
    renderer.remember(start);
    const initial = renderToStaticMarkup(renderer.element(start));
    expect(initial).toContain('data-speech-start="0"');
    expect(initial).toContain('data-speech-end="7"');
    expect(renderer.parse(text, 0)).toBe(start);
    const later = renderToStaticMarkup(renderer.element(renderer.parse(text, 12)));
    expect(later).toContain('data-speech-start="12"');
    expect(later).toContain('data-speech-end="19"');
    expect(renderer.parse(text, null)).toBe(plain);
  });

  it("reuses a remembered message's element", () => {
    const element = renderAndRemember("# Title\n\nText with `code` and **bold**.");
    expect(render("# Title\n\nText with `code` and **bold**.")).toBe(element);
  });
});

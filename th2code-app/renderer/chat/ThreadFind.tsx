import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { Button } from "~/ui/button";
import { Input } from "~/ui/input";

const MATCH = "t3-thread-find";
const ACTIVE = "t3-thread-find-active";

// Local copy of packages/shared/src/threadSearch.ts and threadFindBlockTags.ts.
// A typed straight apostrophe or double quote finds a curly one: iOS keyboards type "’" and "“”".
const FOLDABLE_CHARACTER = /[ς‘’“”]/;
const foldCharacters = (text: string) =>
  FOLDABLE_CHARACTER.test(text)
    ? text.replace(/ς/g, "σ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    : text;

function foldThreadSearchCase(text: string): string {
  const lowered = foldCharacters(text.toLowerCase());
  if (lowered.length === text.length) return lowered;

  let folded = "";
  for (const character of text) {
    // Lowercasing İ adds a combining dot. Drop that expansion to preserve source offsets.
    const loweredCharacter = foldCharacters(character.toLowerCase()).replace("i\u0307", "i");
    folded += loweredCharacter.length === character.length ? loweredCharacter : character;
  }
  return folded;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A decomposed match must end on a whole character: ᄒ+ᅡ (하) is also how ᄒ+ᅡ+ᆫ (한) starts.
const WHOLE_CHARACTER_END = "(?![\\p{M}\\u1160-\\u11FF\\uD7B0-\\uD7FF])";
// As in composed text, a match never ends on a letter that the next mark (U+0300 and up) composes with.
const splitsCharacter = (text: string, end: number) =>
  text.charCodeAt(end) >= 0x300 && text.slice(end - 1, end + 1).normalize("NFC").length === 1;

interface CompiledThreadSearchQuery {
  readonly query: string;
  readonly folded: string;
  readonly pattern: RegExp | null;
}

// Callers scan every row or message segment with the same active query.
let cachedQuery: CompiledThreadSearchQuery | null = null;

function compileThreadSearchQuery(query: string): CompiledThreadSearchQuery {
  if (cachedQuery !== null && cachedQuery.query === query) return cachedQuery;
  // An accent stored as its own mark after the letter (NFD) looks the same, so match both forms.
  const forms = [
    ...new Set([query, query.normalize("NFC"), query.normalize("NFD")].map(foldThreadSearchCase)),
  ];
  const folded = forms[0]!;
  const words = folded.split(/\s+/);
  let pattern: RegExp | null = null;
  if (words.length > 1 || forms.length > 1) {
    // A leading run starts only where whitespace starts, so a miss scans each run once, not from every offset in it.
    const anchor = words[0] === "" ? "(?<!\\s)" : "";
    const alternatives = forms.map((form) => form.split(/\s+/).map(escapeRegExp).join("\\s+"));
    const decomposed = forms.indexOf(foldThreadSearchCase(query.normalize("NFD")));
    if (forms.length > 1) alternatives[decomposed] += WHOLE_CHARACTER_END;
    pattern = new RegExp(`${anchor}(?:${alternatives.join("|")})`, "gu");
  }
  cachedQuery = { query, folded, pattern };
  return cachedQuery;
}

// Whitespace in the query matches any run of whitespace, as search snippets collapse it.
function scanThreadSearchOccurrences(
  text: string,
  query: string,
  offsets?: number[],
  lengths?: number[],
): number {
  if (text.length === 0 || query.length === 0) return 0;

  const foldedText = foldThreadSearchCase(text);
  const { folded: foldedQuery, pattern } = compileThreadSearchQuery(query);
  if (pattern !== null) {
    let count = 0;
    pattern.lastIndex = 0;
    for (let match = pattern.exec(foldedText); match !== null; match = pattern.exec(foldedText)) {
      if (match[0].length === 0) {
        pattern.lastIndex += 1;
        continue;
      }
      if (splitsCharacter(foldedText, pattern.lastIndex)) {
        // Resume inside the rejected hit: a valid match can overlap it.
        pattern.lastIndex = match.index + (foldedText.codePointAt(match.index)! > 0xffff ? 2 : 1);
        continue;
      }
      offsets?.push(match.index);
      lengths?.push(match[0].length);
      count += 1;
    }
    return count;
  }

  let count = 0;
  let cursor = 0;
  while (cursor <= foldedText.length - foldedQuery.length) {
    const offset = foldedText.indexOf(foldedQuery, cursor);
    if (offset === -1) break;
    if (!splitsCharacter(foldedText, offset + foldedQuery.length)) {
      offsets?.push(offset);
      lengths?.push(foldedQuery.length);
      count += 1;
    }
    cursor = offset + foldedQuery.length;
  }
  return count;
}

/** Each match's offset in `text`; `lengths` receives each match's length alongside. */
function findThreadSearchOccurrences(text: string, query: string, lengths?: number[]): number[] {
  const offsets: number[] = [];
  scanThreadSearchOccurrences(text, query, offsets, lengths);
  return offsets;
}

const THREAD_FIND_BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
]);

// Keep inline Markdown in one run while separating blocks and collapsed details.
function collectThreadFindRanges(root: HTMLElement, query: string) {
  const ranges: Range[] = [];
  let text = "";
  const nodes: { node: Text; start: number; end: number }[] = [];
  function flush() {
    if (!nodes.length) return;
    const lengths: number[] = [];
    const offsets = findThreadSearchOccurrences(text, query, lengths);
    let cursor = 0;
    for (const [index, offset] of offsets.entries()) {
      const end = offset + lengths[index];
      while (nodes[cursor].end <= offset) cursor++;
      const first = nodes[cursor];
      while (nodes[cursor].end < end) cursor++;
      const last = nodes[cursor];
      const range = new Range();
      range.setStart(first.node, offset - first.start);
      range.setEnd(last.node, end - last.start);
      ranges.push(range);
    }
    text = "";
    nodes.length = 0;
  }
  function visit(node: Node) {
    if (node instanceof Text) {
      nodes.push({ node, start: text.length, end: text.length + node.length });
      text += node.data;
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (
      node.matches("button, .sr-only, [aria-hidden=true], [hidden], [role=toolbar]") ||
      !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    ) {
      flush();
      return;
    }
    const block = THREAD_FIND_BLOCK_TAGS.has(node.localName) || node.classList.contains("block");
    if (block) flush();
    if (node instanceof HTMLDetailsElement && !node.open) {
      const summary = node.querySelector("summary");
      if (summary) visit(summary);
    } else {
      for (const child of node.childNodes) visit(child);
    }
    if (block) flush();
  }
  visit(root);
  flush();
  return ranges;
}

function reveal(range: Range, log: HTMLElement) {
  // A long code block or diff can scroll independently of the timeline.
  for (let el = range.startContainer.parentElement; el; el = el.parentElement) {
    const vertical = el.scrollHeight > el.clientHeight;
    const horizontal = el.scrollWidth > el.clientWidth;
    if (vertical || horizontal) {
      const rect = range.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      if (vertical) el.scrollTop += rect.top - box.top + (rect.height - el.clientHeight) / 2;
      if (horizontal && (rect.left < box.left || rect.right > box.right)) {
        el.scrollLeft += rect.left - box.left + (rect.width - el.clientWidth) / 2;
      }
    }
    if (el === log) break;
  }
}

function dialogActive() {
  return (
    document.querySelector(
      'dialog[open], [aria-modal="true"], [role="dialog"]:not([aria-hidden="true"]), [role="alertdialog"]',
    ) !== null
  );
}

export function ThreadFind({ log }: { log: RefObject<HTMLDivElement | null> }) {
  const input = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Range[]>([]);
  const [index, setIndex] = useState(0);
  const term = open ? query.trim() : "";
  const navigate = useRef(false);

  const close = useCallback(() => {
    setOpen(false);
    const target = previousFocus.current;
    (target?.isConnected ? target : log.current)?.focus({ preventScroll: true });
  }, [log]);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const find =
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "f";
      if ((!find && !(open && event.key === "Escape")) || dialogActive()) return;
      event.preventDefault();
      event.stopPropagation();
      if (!find) {
        close();
      } else if (open) {
        input.current?.focus();
        input.current?.select();
      } else {
        previousFocus.current =
          document.activeElement instanceof HTMLElement && document.activeElement !== document.body
            ? document.activeElement
            : log.current;
        setOpen(true);
      }
    }
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, [open, log, close]);

  useLayoutEffect(() => {
    if (!open) return;
    input.current?.focus();
    input.current?.select();
  }, [open]);

  useLayoutEffect(() => {
    const root = log.current;
    if (!root || !term) {
      setMatches([]);
      return;
    }
    function refresh() {
      if (!root) return;
      const ranges = collectThreadFindRanges(root, term);
      const highlight = new Highlight();
      for (const range of ranges) highlight.add(range);
      CSS.highlights.set(MATCH, highlight);
      setMatches(ranges);
      setIndex((current) => Math.max(0, Math.min(current, ranges.length - 1)));
    }
    navigate.current = true;
    setIndex(0);
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributeFilter: ["open", "hidden", "class"],
    });
    return () => {
      observer.disconnect();
      CSS.highlights.delete(MATCH);
      cachedQuery = null;
    };
  }, [term, log]);

  useLayoutEffect(() => {
    const range = matches[index];
    if (!range) {
      navigate.current = false;
      return;
    }
    const active = new Highlight(range);
    active.priority = 1;
    CSS.highlights.set(ACTIVE, active);
    if (navigate.current && log.current) reveal(range, log.current);
    navigate.current = false;
    return () => {
      CSS.highlights.delete(ACTIVE);
    };
  }, [matches, index, log]);

  if (!open) return null;
  const count = matches.length;
  const label = !term ? "" : count ? `${index + 1}/${count}` : "0/0";
  function step(delta: number) {
    if (!count || dialogActive()) return;
    const next = (index + delta + count) % count;
    if (log.current) reveal(matches[next], log.current);
    setIndex(next);
  }

  return (
    <div
      data-thread-find-bar
      className="absolute top-3 right-3 z-40 w-[min(var(--thread-details-panel-width),calc(100%-1.5rem))] transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none"
    >
      <div
        data-slot="input-group"
        role="search"
        aria-label="会話内を検索"
        onContextMenu={(event) => event.stopPropagation()}
        className="dropdown-glass relative inline-flex h-9 w-full min-w-0 items-center rounded-2xl border text-base text-foreground transition-shadow has-[input:focus-visible]:border-[color-mix(in_srgb,var(--contrast-foreground)_18%,transparent)] sm:text-sm *:[[data-slot=input-control]]:contents **:[input]:ps-[calc(var(--radius-2xl)-1px)] **:[input]:pe-1.5"
      >
        <Input
          ref={input}
          unstyled
          nativeInput
          type="search"
          size="sm"
          value={query}
          aria-label="会話内を検索"
          placeholder="会話内を検索"
          maxLength={200}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229 ||
              event.key !== "Enter" ||
              dialogActive()
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            step(event.shiftKey ? -1 : 1);
          }}
        />
        <div
          data-slot="input-group-addon"
          data-align="inline-end"
          className="order-last flex h-auto items-center justify-center gap-0.5 pe-1 leading-none select-none [&_button]:rounded-full [&_svg]:-mx-0.5"
        >
          <span aria-live="polite" className="sr-only">
            {label}
          </span>
          <span
            aria-hidden
            className={cn(
              "min-w-10 text-center text-xs tabular-nums",
              term && !count ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {label}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="前の一致"
            disabled={!count}
            onClick={() => step(-1)}
          >
            <ChevronUpIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="次の一致"
            disabled={!count}
            onClick={() => step(1)}
          >
            <ChevronDownIcon />
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label="検索を閉じる" onClick={close}>
            <XIcon />
          </Button>
        </div>
      </div>
    </div>
  );
}

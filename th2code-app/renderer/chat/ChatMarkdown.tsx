import { CheckIcon, CopyIcon } from "lucide-react";
import { lexer, type MarkedToken, type Token, type Tokens } from "marked";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "../ui/button.tsx";

function MarkdownCodeBlock({ code, language }: { code: string; language: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (status === "idle") return;
    const timer = setTimeout(() => setStatus("idle"), 2000);
    return () => clearTimeout(timer);
  }, [status]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  const label = status === "copied" ? "コピーしました" : "コードをコピー";
  return (
    <div
      dir="ltr"
      className="chat-markdown-codeblock my-[0.65rem] text-start overflow-hidden rounded-lg border border-border/70 bg-secondary leading-snug dark:border-transparent dark:bg-input/32"
      data-language={language}
      data-wrap="false"
    >
      <div className="chat-markdown-codeblock-header flex items-center justify-between gap-2 pt-1.5 pr-1.5 pb-0 pl-3 select-none">
        <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-2xs">
          <span className="truncate">{language}</span>
        </span>
        <div className="flex items-center gap-0.5">
          {status === "failed" && (
            <span role="status" className="text-xs">
              コピーできませんでした
            </span>
          )}
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            onClick={copy}
            aria-label={label}
            title={label}
          >
            {status === "copied" ? (
              <CheckIcon className="size-3" />
            ) : (
              <CopyIcon className="size-3" />
            )}
          </Button>
        </div>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

// The GFM lexer pads short table rows to the header width before returning tokens.
function withinBudget(text: string) {
  if (text.length > 32768) return false;
  const lines = text.split(/\r\n?|\n/);
  if (lines.length > 1500) return false;
  let markers = 0;
  for (const line of lines) {
    const pipes = line.split("|").length - 1;
    if (pipes * lines.length > 16384) return false;
    markers += line.match(/[>*_~[\]<!`\\()-]/g)?.length ?? 0;
    if (markers > 2048 || /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])[ \t])){33}/.test(line)) {
      return false;
    }
  }
  return true;
}

function markdown(text: string): ReactNode {
  const plain = <div className="whitespace-pre-wrap">{text}</div>;
  if (!withinBudget(text)) return plain;
  let remaining = 6000;

  function render(tokens: Token[], depth = 0): ReactNode {
    remaining -= tokens.length;
    if (remaining < 0 || depth > 48) throw new RangeError("Markdown budget exceeded");
    const children = (nested: Token[]) => render(nested, depth + 1);
    function cells(row: Tokens.TableCell[]) {
      return row.map((cell, index) => {
        const Cell = cell.header ? "th" : "td";
        return (
          <Cell key={index} style={{ textAlign: cell.align ?? undefined }}>
            {children(cell.tokens)}
          </Cell>
        );
      });
    }

    // Only built-in tokens are produced by the standalone lexer, with no extensions.
    return (tokens as MarkedToken[]).map((token, index) => {
      switch (token.type) {
        case "space":
        case "def":
          return null;
        case "heading": {
          const Heading = (["h1", "h2", "h3", "h4", "h5", "h6"] as const)[token.depth - 1];
          return <Heading key={index}>{children(token.tokens)}</Heading>;
        }
        case "paragraph":
          return <p key={index}>{children(token.tokens)}</p>;
        case "blockquote":
          return <blockquote key={index}>{children(token.tokens)}</blockquote>;
        case "list":
          return token.ordered ? (
            <ol key={index} start={token.start === "" ? undefined : token.start}>
              {children(token.items)}
            </ol>
          ) : (
            <ul key={index}>{children(token.items)}</ul>
          );
        case "list_item":
          return (
            <li key={index} className={token.task ? "task-list-item" : undefined}>
              {children(token.tokens)}
            </li>
          );
        case "checkbox":
          return <input key={index} type="checkbox" disabled checked={token.checked} />;
        case "hr":
          return <hr key={index} />;
        case "br":
          return <br key={index} />;
        case "strong":
          return <strong key={index}>{children(token.tokens)}</strong>;
        case "em":
          return <em key={index}>{children(token.tokens)}</em>;
        case "del":
          return <del key={index}>{children(token.tokens)}</del>;
        case "codespan":
          return <code key={index}>{token.text}</code>;
        case "code":
          return (
            <MarkdownCodeBlock
              key={index}
              language={token.lang?.split(/\s+/, 1)[0] || "text"}
              code={token.text}
            />
          );
        case "table":
          return (
            <div key={index} className="chat-markdown-table-container">
              <div className="w-full max-w-full overflow-x-auto">
                <table>
                  <thead>
                    <tr>{cells(token.header)}</tr>
                  </thead>
                  <tbody>
                    {token.rows.map((row, i) => (
                      <tr key={i}>{cells(row)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        case "link":
          // biome-ignore lint/a11y/useValidAnchor: Markdown destinations must stay inert.
          return <a key={index}>{children(token.tokens)}</a>;
        case "image":
          return (
            <span key={index} className="text-muted-foreground">
              【画像{token.text && `：${token.text}`}】
            </span>
          );
        case "html":
          return token.raw;
        case "escape":
          return token.text;
        case "text":
          return token.tokens ? (
            <Fragment key={index}>{children(token.tokens)}</Fragment>
          ) : (
            token.text
          );
        default:
          throw new Error("Unknown Markdown token");
      }
    });
  }

  try {
    return render(lexer(text, { gfm: true }));
  } catch {
    return plain;
  }
}

export function ChatMarkdown({ text }: { text: string }) {
  const content = useMemo(() => markdown(text), [text]);
  return (
    <div className="chat-markdown w-full min-w-0 [overflow-wrap:anywhere] [word-break:break-word] text-sm leading-relaxed text-foreground/[calc(90%+var(--appearance-contrast-boost)/10)]">
      {content}
    </div>
  );
}

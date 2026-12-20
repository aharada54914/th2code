import { createElement } from "react";
import icon from "../brand/icon.svg?inline";
import glyph from "../brand/glyph.svg?inline";
import { APP_BASE_NAME } from "./links.js";

// Keep the source component interface for existing timeline and provider rows.
export function T3AppIcon({ className }) {
  return createElement("img", { src: icon, alt: "", className, draggable: false });
}

export function T3Wordmark({ className, ...props }) {
  return createElement("span", {
    ...props,
    className,
    style: {
      display: "inline-block",
      backgroundColor: "currentColor",
      mask: `url("${glyph}") center / contain no-repeat`,
    },
  });
}

export function BrandName() {
  return createElement(
    "span",
    {
      className: "inline-flex min-w-0 items-center gap-1.5 text-sm font-semibold tracking-tight",
      translate: "no",
    },
    createElement(T3AppIcon, { className: "size-5 shrink-0" }),
    APP_BASE_NAME,
  );
}

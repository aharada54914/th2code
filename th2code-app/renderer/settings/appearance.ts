import { useLayoutEffect, useSyncExternalStore } from "react";
import { z } from "zod";

const key = "th2code:appearance";
const schema = z.object({
  theme: z.enum(["system", "light", "dark"]).catch("system"),
  contrast: z.number().int().min(80).max(120).catch(100),
  size: z.number().int().min(13).max(20).catch(16),
  font: z.enum(["system", "sans", "serif"]).catch("system"),
  width: z.enum(["comfortable", "wide", "full"]).catch("comfortable"),
});
export const defaults = schema.parse({});
type Preferences = z.infer<typeof schema>;
function read() {
  try {
    return schema.parse(JSON.parse(localStorage.getItem(key) ?? "{}"));
  } catch {
    return defaults;
  }
}
let current = read();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function update(patch: Partial<Preferences>) {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(key, JSON.stringify(current));
  } catch {
    /* Keep preferences in memory when storage is unavailable. */
  }
  for (const notify of listeners) notify();
}
const snapshot = () => current;
export function usePreferences() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function useAppearance() {
  const { theme, contrast, size, font, width } = usePreferences();
  useLayoutEffect(() => {
    const root = document.documentElement;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    function applyTheme() {
      const dark = theme === "dark" || (theme === "system" && system.matches);
      root.classList.toggle("dark", dark);
      root.style.colorScheme = dark ? "dark" : "light";
    }
    applyTheme();
    root.dataset.chatWidth = width;
    root.style.setProperty("--appearance-contrast-base", Math.min(contrast, 100) + "%");
    root.style.setProperty("--appearance-contrast-boost", Math.max(contrast - 100, 0) + "%");
    root.style.setProperty(
      "--appearance-contrast-border-boost",
      Math.max(contrast - 100, 0) / 4 + "%",
    );
    root.style.fontSize = size + "px";
    if (font === "system") root.style.removeProperty("--font-sans");
    else
      root.style.setProperty(
        "--font-sans",
        font === "serif"
          ? '"Hiragino Mincho ProN", "Yu Mincho", serif'
          : '"Hiragino Sans", "Yu Gothic", sans-serif',
      );
    if (theme === "system") system.addEventListener("change", applyTheme);
    return () => system.removeEventListener("change", applyTheme);
  }, [theme, contrast, size, font, width]);
}

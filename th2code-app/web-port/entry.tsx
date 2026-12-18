import "~/i18n/initializeI18n";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import * as Schema from "effect/Schema";
import { useMessages } from "gt-react";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";

import { applyAppearanceContrast } from "~/appearanceContrast";
import { applyAppearanceFontVariables, TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "~/appearanceFonts";
import { startMainAppLocationTracking } from "~/components/sidebar/mainAppLocation";
import {
  subscribeComposerDraftModelReconciliation,
  subscribeDraftThreadPromotion,
} from "~/composerDraftStore";
import { startDefaultThemeAdoption } from "~/hooks/useDefaultTheme";
import { startEnvironmentThemeRepaint } from "~/hooks/useEnvironmentTheme";
import { readLocalStorageValue, subscribeLocalStorageKey } from "~/hooks/useLocalStorage";
import { getClientSettings, subscribeClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { syncBrowserChromeTheme } from "~/hooks/useTheme";
import { I18nProvider } from "~/i18n/I18nProvider";
import { startI18n, whenLocaleReady } from "~/i18n/runtime";
import { trackKeyboardLayout } from "~/keyboardLayout";
import { syncDocumentPinchZoomAttribute } from "~/lib/pinchZoom";
import {
  syncDocumentElectronPlatformClasses,
  syncDocumentWindowControlsOverlayClass,
} from "~/lib/windowControlsOverlay";
import { startWorkspaceFocus } from "~/lib/workspaceFocus";
import { getRouter, type AppRouter } from "~/router";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { installChatRouteCommands } from "~/shortcuts/chatRouteCommands";
import { installCommandPaletteCommands } from "~/shortcuts/commandPaletteCommands";
import {
  blockConfirmationShortcut,
  dispatchMenuAction,
  registerCommands,
} from "~/shortcuts/dispatcher";
import { environmentShell } from "~/state/shell";
import { environmentThreadShells, threadEnvironment } from "~/state/threads";
import { startLocalSession } from "./session";

function LocalCommands({ router }: { router: AppRouter }) {
  const messages = useStableCallback(useMessages());
  useEffect(() => {
    const stopChat = installChatRouteCommands(router, messages);
    const stopPalette = installCommandPaletteCommands(router, { messages });
    const mac = isMacPlatform(navigator.platform);
    const stopSettings = registerCommands(
      {},
      {
        capture: true,
        when: (event) =>
          !event.isComposing &&
          !event.altKey &&
          !event.shiftKey &&
          (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
          (event.key === "," || event.code === "Comma"),
        onKeyDown(event) {
          if (blockConfirmationShortcut(event)) return;
          event.preventDefault();
          if (!event.repeat) dispatchMenuAction("open-settings");
        },
      },
    );
    return () => {
      stopSettings();
      stopPalette();
      stopChat();
    };
  }, [router, messages]);
  return null;
}

/** Writes appearance settings onto the document, touching only the groups that changed. */
function startClientAppearance(): void {
  const root = document.documentElement;
  let applied: ClientSettings | null = null;
  let appliedSeparateFonts: boolean | null = null;
  const apply = () => {
    const settings = getClientSettings();
    const previous = applied;
    applied = settings;
    const separateFonts = readLocalStorageValue(
      TYPOGRAPHY_ADVANCED_STORAGE_KEY,
      false,
      Schema.Boolean,
    );
    const previousSeparateFonts = appliedSeparateFonts;
    appliedSeparateFonts = separateFonts;
    if (previous?.diffColorScheme !== settings.diffColorScheme) {
      root.dataset.diffColorScheme = settings.diffColorScheme;
    }
    if (previous?.chatWidth !== settings.chatWidth) {
      root.dataset.chatWidth = settings.chatWidth;
    }
    if (previous?.htmlPreviewWidth !== settings.htmlPreviewWidth) {
      root.dataset.htmlPreviewWidth = settings.htmlPreviewWidth;
    }
    if (previous?.appearanceContrast !== settings.appearanceContrast) {
      applyAppearanceContrast(root, settings.appearanceContrast);
    }
    if (previous?.glassOpacity !== settings.glassOpacity) {
      root.style.setProperty("--glass-opacity", `${settings.glassOpacity}%`);
      if (settings.glassOpacity === 100) {
        root.style.setProperty("--glass-blur", "0px");
      } else {
        root.style.removeProperty("--glass-blur");
      }
    }
    if (
      previous?.fontFamilySans !== settings.fontFamilySans ||
      previous.fontFamilyCode !== settings.fontFamilyCode ||
      previous.fontFamilyComposer !== settings.fontFamilyComposer ||
      previous.fontSizeInterface !== settings.fontSizeInterface ||
      previous.fontSizePrompt !== settings.fontSizePrompt ||
      previous.fontSizeCode !== settings.fontSizeCode ||
      previous.fontSmoothing !== settings.fontSmoothing ||
      previousSeparateFonts !== separateFonts
    ) {
      applyAppearanceFontVariables(root, {
        sans: settings.fontFamilySans,
        code: settings.fontFamilyCode,
        composer: settings.fontFamilyComposer,
        sizeInterface: settings.fontSizeInterface,
        sizePrompt: settings.fontSizePrompt,
        sizeCode: settings.fontSizeCode,
        smoothing: settings.fontSmoothing,
        separate: separateFonts,
      });
    }
  };
  subscribeClientSettings(apply);
  subscribeLocalStorageKey(TYPOGRAPHY_ADVANCED_STORAGE_KEY, apply);
  apply();
}

function startBrowserChromeThemeSync(router: AppRouter): void {
  const resync = () => window.requestAnimationFrame(syncBrowserChromeTheme);
  router.subscribe("onRendered", resync);
  router.subscribe("onResolved", resync);
}

async function startDesktop() {
  await startLocalSession();

  // IPC checks the exact file URL, including its hash.
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  trackKeyboardLayout();
  syncDocumentElectronPlatformClasses(navigator.platform);
  syncDocumentWindowControlsOverlayClass();
  syncDocumentPinchZoomAttribute();
  startClientAppearance();
  startI18n();
  startEnvironmentThemeRepaint();
  startDefaultThemeAdoption();
  startBrowserChromeThemeSync(router);
  subscribeDraftThreadPromotion({
    registry: appAtomRegistry,
    threadShellAtom: environmentThreadShells.quietThreadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
  });
  subscribeComposerDraftModelReconciliation({
    registry: appAtomRegistry,
    threadShellAtom: environmentThreadShells.threadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
    shellStateAtom: environmentShell.stateAtom,
    pendingThreadIdsAtom: threadEnvironment.pendingThreadIdsAtom,
  });
  startMainAppLocationTracking(router);
  startWorkspaceFocus(router);

  await router.load();
  await whenLocaleReady();
  const root = document.getElementById("root");
  if (!root) throw new Error("Missing desktop root");
  const painted = (window as Window & { __th2Painted?: () => void }).__th2Painted;
  if (painted) {
    const observer = new MutationObserver(() => {
      if (!root.querySelector("button")) return;
      observer.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(painted));
    });
    observer.observe(root, { childList: true, subtree: true });
  }
  createRoot(root).render(
    <StrictMode>
      <I18nProvider>
        <AppAtomRegistryProvider>
          <LocalCommands router={router} />
          <RouterProvider router={router} />
        </AppAtomRegistryProvider>
      </I18nProvider>
    </StrictMode>,
  );
}

export const startup = startDesktop().catch((error: unknown) => {
  const root = document.getElementById("root");
  if (root) root.textContent = "th2code を起動できませんでした。";
  throw error;
});

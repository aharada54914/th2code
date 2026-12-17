// Only reviewed local identifiers. Protocols and service identifiers share the prefix.
const paletteKeys = [
  "t3code:themes:v1",
  "t3code:theme-follow-system",
  "t3code:theme-appearance-mode",
  "t3code:theme-halves:v1",
  "t3code:environment-themes:v1",
];
const keysByFile = {
  "apps/web/index.html": [...paletteKeys, "t3code:theme"],
  "apps/web/src/appearanceFonts.ts": ["t3code:typography-advanced"],
  "apps/web/src/assets/projectFaviconCache.ts": ["t3code:project-favicons"],
  "apps/web/src/browserFaviconStore.ts": ["t3code:browser-favicons:v1"],
  "apps/web/src/browserHistoryStore.ts": ["t3code:browser-history:v1"],
  "apps/web/src/clientPersistenceStorage.ts": ["t3code:client-settings:v1"],
  "apps/web/src/closedViewStore.ts": ["t3code:closed-views:v2"],
  "apps/web/src/components/ChatView.logic.ts": ["t3code:last-invoked-script-by-project"],
  "apps/web/src/components/ChatView.tsx": [
    "t3code:resume-compaction-dismissed:",
    "t3code:fallback-notice-dismissed:",
    "t3code:preview-panel-width:",
  ],
  "apps/web/src/components/DiffPanel.tsx": [
    "t3code.diffFileTreeOpen",
    "t3code:diff-file-tree-width",
  ],
  "apps/web/src/components/GitHubStarPrompt.tsx": [
    "t3code:github-star-prompt:sent",
    "t3code:github-star-prompt:dismissed",
  ],
  "apps/web/src/components/PermissionUpdateNotice.ts": ["t3code:permission-update:v1:"],
  "apps/web/src/components/Sidebar.tsx": [
    "t3code:sidebar:settled-expanded",
    "t3code:sidebar:snoozed-expanded",
    "t3code:sidebar:working-expanded",
  ],
  "apps/web/src/components/chat/ThreadDetailsUsage.tsx": [
    "t3code:thread-details:collapsed-limits:",
  ],
  "apps/web/src/components/chat/minimapAudioSync.ts": ["t3code.minimapSystemAudio"],
  "apps/web/src/components/diffs/useHideTestFiles.ts": ["t3code.diffHideTestFiles"],
  "apps/web/src/components/files/FileExplorerPane.tsx": ["t3code.fileExplorerWidth"],
  "apps/web/src/components/files/FilePreviewPanel.tsx": [
    "t3code.fileExplorerOpen",
    "t3code.renderMarkdown",
    "t3code.renderBrowserFile",
    "t3code.renderTable",
    "t3code.renderMermaid",
  ],
  "apps/web/src/components/files/fileTreeExpansion.ts": ["t3code.fileTreeExpandedDirectories"],
  "apps/web/src/components/issue/IssuesPage.tsx": ["t3code:issue-panel-width"],
  "apps/web/src/components/onboarding/DesktopSignInStep.tsx": [
    "t3code:desktop-welcome-sign-in-skipped:v1",
  ],
  "apps/web/src/components/preview/previewActionBus.ts": ["t3code:preview-action"],
  "apps/web/src/components/promptLinks/HostedPromptLinkLanding.tsx": ["t3code:prompt-link-opener"],
  "apps/web/src/components/pullRequest/PullRequestCodeTab.tsx": [
    "t3code.pullRequestFileTreeOpen",
    "t3code:diff-file-tree-width",
  ],
  "apps/web/src/components/pullRequest/PullRequestSummaryTab.tsx": [
    "t3code:pull-request-comment-filter:v1",
  ],
  "apps/web/src/components/pullRequest/PullRequestsPage.tsx": ["t3code:pull-request-panel-width"],
  "apps/web/src/components/pullRequest/ThreadPullRequestsPanel.tsx": [
    "t3code.linkedPullRequestsSort",
  ],
  "apps/web/src/components/pullRequest/pullRequestReviewStore.ts": [
    "t3code:pull-request-review-drafts:v1",
  ],
  "apps/web/src/components/settings/SettingsPanels.logic.ts": [
    "t3code:last-enabled-project-grouping-mode",
  ],
  "apps/web/src/components/sidebar/SidebarHostPressureWarning.tsx": [
    "t3code:host-pressure-dismissals",
  ],
  "apps/web/src/components/sidebar/SidebarThreadGroup.tsx": ["t3code:sidebar:collapsed-groups"],
  "apps/web/src/components/sidebar/SidebarUpdatePill.tsx": ["t3code:dismissed-manual-update"],
  "apps/web/src/components/sidebar/mainAppLocation.ts": ["t3code:dismissed-app-modal-entries"],
  "apps/web/src/components/sidebar/updateEverythingRun.tsx": ["t3code:update-everything-result:v1"],
  "apps/web/src/components/usage/usagePagePreferences.ts": ["t3code:usage-page-preferences:v1"],
  "apps/web/src/composerDraftStore.ts": ["t3code:composer-drafts:v1"],
  "apps/web/src/connection/storage.ts": [
    "t3code:connection-runtime",
    "t3code:github-routing:",
    "t3code:github-routing-changed",
  ],
  "apps/web/src/connection/threadTriageOutboxStore.ts": ["t3code:thread-triage-outbox"],
  "apps/web/src/diffPanelStore.ts": ["t3code:diff-panel-state:v1"],
  "apps/web/src/editorPreferences.ts": ["t3code:last-editor"],
  "apps/web/src/hooks/useDefaultTheme.ts": [
    "t3code:default-theme-applied:v2:",
    "t3code:default-appearance-applied:v1:",
  ],
  "apps/web/src/hooks/useHandleNewThread.ts": ["t3code:last-used-project:v1"],
  "apps/web/src/hooks/useHiddenNavigationEntries.ts": ["t3code.hiddenNavigationEntries"],
  "apps/web/src/hooks/useLocalStorage.ts": ["t3code:local_storage_change"],
  "apps/web/src/hooks/usePreviewPanelInlineSize.ts": ["t3code:preview-panel-width"],
  "apps/web/src/hooks/useResizeImageAttachments.ts": ["t3code.resizeImageAttachments"],
  "apps/web/src/hooks/useTheme.ts": ["t3code:theme"],
  "apps/web/src/lib/bootError.ts": ["t3code:boot-failed-at"],
  "apps/web/src/lib/chunkReloadGuard.ts": ["t3code:chunk-load-reloaded"],
  "apps/web/src/lib/desktopSnapShot.ts": ["t3code:focus-composer"],
  "apps/web/src/lib/snapShotSetupResume.ts": ["t3code:snap-shot-setup-resume:v1"],
  "apps/web/src/onboarding/welcomeState.ts": ["t3code:welcome-import-selection:"],
  "apps/web/src/promptStashStore.ts": ["t3code:prompt-stash:v2", "t3code:prompt-stash:v1"],
  "apps/web/src/providerInstances.ts": ["t3code_no_provider"],
  "apps/web/src/remoteOpen.ts": ["t3code:remote-open-hint-seen"],
  "apps/web/src/rightPanelStore.ts": ["t3code:right-panel-state:v2"],
  "apps/web/src/searchQueryHistoryStore.ts": ["t3code:thread-search-history:v1"],
  "apps/web/src/speech/voiceConsent.ts": [
    "t3code:voice-audio-grant:v1",
    "t3code:voice-cleanup-grant:v1",
    "t3code:voice-raw-audio:v1",
  ],
  "apps/web/src/terminalUiStateStore.ts": ["t3code:terminal-state:v1"],
  "apps/web/src/themePalette.ts": paletteKeys,
  "apps/web/src/threadDetailsExpandedStore.ts": ["t3code:thread-details-expanded:v1:"],
  "apps/web/src/uiStateStore.ts": [
    "t3code:ui-state:v1",
    "t3code:renderer-state:v8",
    "t3code:renderer-state:v7",
    "t3code:renderer-state:v6",
    "t3code:renderer-state:v5",
    "t3code:renderer-state:v4",
    "t3code:renderer-state:v3",
  ],
  "apps/web/src/versionSkew.ts": ["t3code:version-mismatch-dismissals:v1"],
  "apps/web/src/worktreeRepositoryChoiceStore.ts": ["t3code:worktree-repository-choices:v1"],
  "packages/client-runtime/src/unconfirmedSideChatFork.ts": ["t3code.side-chat-unconfirmed-fork."],
};

export function namespaceSource(path, source) {
  const file = path.replaceAll("\\", "/").match(/(?:^|\/)((?:apps\/web|packages)\/.*)$/)?.[1];
  if (file === "apps/web/src/i18n/initializeI18n.ts") {
    // privacySource inlines compact JSON. Drop the obsolete Hermes login message in every locale.
    return source.replace(/([{,])"42134b796d771b20":"(?:[^"\\]|\\.)*"(,?)/g, (_, prefix, comma) =>
      prefix === "{" ? "{" : comma,
    );
  }
  const keys = keysByFile[file];
  if (!keys) return source;
  return source.replace(/(["'`])(t3code[:._][\w.:-]+)(?=\1|\$\{)/g, (match, quote, key) =>
    keys.includes(key) ? quote + "th2code" + key.slice(6) : match,
  );
}

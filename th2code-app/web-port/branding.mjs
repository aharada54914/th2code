import { brandText } from "./brand-catalogs.mjs";

// Operate on reviewed build inputs only. Never rewrite user text, file names or the running DOM.
export function brandSource(file, source) {
  const name = file.match(/\/(apps\/web|packages\/[^/]+)\/src\/(.+)$/);
  if (!name) return source;
  function replace(from, to) {
    const match = source.match(from);
    if (!match || source.indexOf(match[0]) !== source.lastIndexOf(match[0])) {
      throw Error("Unexpected branding input " + file + " for " + from);
    }
    source = source.replace(from, to);
  }
  switch (name[1] + "/" + name[2]) {
    case "apps/web/i18n/initializeI18n.ts":
      // Translations and their source-derived keys were already changed together.
      return source;
    case "apps/web/components/sidebar/SidebarChrome.tsx":
      replace(/import \{ T3Wordmark \}/, "import { BrandName }");
      // The hidden width probe must use the exact same content as the visible link.
      replace(/<SidebarBrandMark onBackdrop=\{false\} \/>/, "<BrandName />");
      replace(/<SidebarBrandMark onBackdrop=\{onBackdrop\} \/>/, "<BrandName />");
      replace(/function SidebarBrandMark\([^]*?\n\}\n/, "");
      break;
    case "apps/web/components/ui/standalone-page.tsx":
      replace(/import \{ T3Wordmark \}/, "import { BrandName }");
      replace(
        /<span [^>]*role="img" aria-label="T3 Code">[^]*?\n        <\/span>/,
        "<BrandName />",
      );
      break;
    case "apps/web/components/settings/AboutVersionTitle.tsx":
      replace(
        /<span className="inline-flex items-baseline gap-2">/,
        '<span className="inline-flex items-center gap-2"><BrandName />',
      );
      source = 'import { BrandName } from "../T3Wordmark";\n' + source;
      break;
    case "apps/web/components/settings/SettingsFontPreviews.tsx":
      // ANSI escapes leave no word boundary between the terminal color and the prompt.
      replace(/36mt3code/, "36mTH2code");
      break;
    case "packages/contracts/settings.ts":
      replace(/~\/\.codex-t3\/personal/, "~/.codex-th2code/personal");
      replace(/branchNamePrefix: (.*?Effect\.succeed\()"t3"/, 'branchNamePrefix: $1"th2code"');
      break;
    case "packages/source-control-bitbucket/shared/definition.ts":
      replace(/\.git t3code-pr-/, ".git th2code-pr-");
      break;
    case "packages/client-runtime/work-log/t3ToolSentences.ts":
      // The multiline lookup keys must match the translated tool definitions.
      source = source.replaceAll("\\nT3 ", "\\nTH2code ");
      break;
    case "packages/client-runtime/threadRowPreviewThreads.ts":
      replace(/"t3\/mobile-workflows"/, '"th2code/mobile-workflows"');
      replace(/"preview-project-app", "t3code", "T3"/, '"preview-project-app", "TH2code", "TH2"');
      break;
    case "packages/client-runtime/mcpApps/host.ts":
      replace(/hostInfo: \{ name: "t3-code"/, 'hostInfo: { name: "TH2code"');
      break;
    case "apps/web/components/chat/McpAppFrame.tsx":
      replace(/userAgent: `t3-code\//, "userAgent: `TH2code/");
      break;
    case "packages/shared/themeCss.ts":
      replace(/set `t3-code`, the stock T3 Code theme, or/, "select the stock TH2code theme or");
      break;
    case "packages/shared/themePalettes.ts":
      replace(/label: "T3 Chat"/, 'label: "TH2code Rose"');
      break;
    case "packages/source-control-github/shared/definition.ts":
      // The upstream GitHub App belongs to its publisher. Only offer GH CLI and tokens here.
      replace(/\/\*\* Signing in through the T3 Code for GitHub app[^]*?\n\};\n/, "");
      replace(/    appSignIn: APP_SIGN_IN,\n/, "");
      break;
  }
  return brandText(source);
}

export function integrationSource(path, source) {
  if (!path.endsWith("/apps/web/src/components/settings/LabsSettingsPanel.tsx")) return source;
  const end = "</SettingsPageContainer>";
  if (source.split(end).length !== 2 || source.includes("<LocalIntegrations")) {
    throw new Error("Unexpected LabsSettingsPanel layout");
  }
  return (
    'import { LocalIntegrations } from "../../../../../th2code-app/web-port/integrations";\n' +
    source.replace(end, `  <LocalIntegrations />\n    ${end}`)
  );
}

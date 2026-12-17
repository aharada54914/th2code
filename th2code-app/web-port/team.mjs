import * as NodeURL from "node:url";

const { fileURLToPath } = NodeURL;

export function teamSource(path, source) {
  if (!path.endsWith("/apps/web/src/components/settings/ProviderSettingsPanel.tsx")) return source;
  const anchor = "      <UsageProviderSettings";
  if (source.split(anchor).length !== 2) throw Error("Unexpected provider settings layout");
  const file = fileURLToPath(new URL("./team.tsx", import.meta.url));
  return (
    `import { LocalTeamSettings } from ${JSON.stringify(file)};\n` +
    source.replace(
      anchor,
      `      {environmentId === "th2-local" && <LocalTeamSettings />}\n\n${anchor}`,
    )
  );
}

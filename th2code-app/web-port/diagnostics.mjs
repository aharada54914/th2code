import * as NodeURL from "node:url";

const { fileURLToPath } = NodeURL;

const adapter = JSON.stringify(fileURLToPath(new URL("./diagnostics.ts", import.meta.url)));

// Run after settingsSource has removed telemetry and export controls.
export function diagnosticsSource(path, source) {
  if (!path.endsWith("/apps/web/src/components/settings/DiagnosticsSettings.tsx")) return source;

  function replace(start, end, value) {
    const i = source.indexOf(start);
    const j = end ? source.indexOf(end, i + start.length) : i + start.length;
    if (i < 0 || j < 0 || source.indexOf(start, i + 1) !== -1) {
      throw Error(`Unexpected upstream diagnostics source: ${start} … ${end}`);
    }
    source = source.slice(0, i) + value + source.slice(j);
  }

  replace(
    'import { serverEnvironment } from "../../state/server";',
    "",
    `import { useLocalDiagnostics } from ${adapter};`,
  );
  replace("function RelativeTimeNoWrap(", "export function StatBlock(", "");
  replace("function EmptyRows(", "function DiagnosticsLastChecked(", "");
  replace(
    "  const canMaintainEnvironment =",
    "\n}\n",
    `
  const { available, data, isPending, refresh } = useLocalDiagnostics(environmentId);
  return (
    <SettingsPageContainer width="expanded" className="gap-10">
      <SettingsSection
        title={gt\`Local session diagnostics\`}
        headerAction={available ? (
          <div className="flex items-center gap-1.5">
            {data ? <DiagnosticsLastChecked checkedAt={data.checkedAt} /> : null}
            <DiagnosticsRefreshButton isPending={isPending}
              label={gt\`Refresh local diagnostics\`} onClick={refresh} />
          </div>
        ) : null}
      >
        {data ? (
          <StatsGrid>
            <StatBlock label={gt\`Sessions\`} value={countFormat.format(data.sessions)} />
            <StatBlock label={gt\`Events\`} value={countFormat.format(data.events)} />
            <StatBlock label={gt\`Pending questions\`} value={countFormat.format(data.asks)} />
            <StatBlock label={gt\`Pending retries\`} value={countFormat.format(data.retries)} />
          </StatsGrid>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {!available ? gt\`Connect the local environment to see diagnostics.\`
              : isPending ? gt\`Checking\` : gt\`Could not read local session data.\`}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          <T>Process metrics, traces and server logs are unavailable in th2code.</T>
        </p>
      </SettingsSection>
    </SettingsPageContainer>
  );`,
  );
  return source;
}

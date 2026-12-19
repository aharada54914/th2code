import { shortcuts } from "../workspaceClient";
import {
  ExecutionEnvironmentCapabilities,
  ProviderDriverKind,
  ProviderInstanceId,
  type AuthSessionState,
  type EnvironmentId,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { APP_VERSION } from "~/branding";
import type { Connection, State } from "../../contract";
import { localDefaults } from "../preferences";

const capabilities = Schema.decodeSync(ExecutionEnvironmentCapabilities)({});

function platformOs(platform: string) {
  if (platform.startsWith("Mac")) return "darwin";
  if (platform.startsWith("Win")) return "windows";
  if (platform.startsWith("Linux")) return "linux";
  return "unknown";
}

export function localConfig(
  state: State,
  environmentId: EnvironmentId,
  auth: AuthSessionState["auth"],
): ServerConfig {
  const checkedAt = new Date().toISOString();
  const providers: ServerProvider[] = [];
  for (const connection of Object.keys(state.models) as Connection[]) {
    const models = state.models[connection] ?? [];
    const enabled =
      models.length > 0 && (connection !== "antigravity" || state.agyRunnable === true);
    providers.push({
      instanceId: ProviderInstanceId.make(connection),
      driver: ProviderDriverKind.make(
        connection === "gemini-secondary" ? "gemini-api" : connection,
      ),
      displayName: connection,
      enabled,
      installed: models.length > 0,
      version: null,
      checkedAt,
      status: enabled ? "ready" : "disabled",
      auth: { status: "unknown" },
      message: state.health[connection]?.trim() || undefined,
      models: models.map((slug) => ({
        slug,
        name: slug,
        isCustom: false,
        capabilities: null,
      })),
      slashCommands: [],
      skills: state.localSkills ?? [],
      supportsTextGeneration: false,
      supportsConversationRollback: false,
      supportedRuntimeModes: ["approval-required"],
    });
  }
  return {
    environment: {
      environmentId,
      label: "th2code",
      serverVersion: APP_VERSION,
      capabilities,
      platform: {
        os: platformOs(navigator.platform),
        arch: "other",
      },
    },
    auth,
    cwd: state.project || ".",
    providers,
    keybindingsConfigPath: "th2://local/keybindings",
    keybindings: shortcuts(),
    issues: [],
    availableEditors: [],
    settings: localDefaults,
    observability: {
      logsDirectoryPath: "th2://local",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
      otlpLogsEnabled: false,
    },
  };
}

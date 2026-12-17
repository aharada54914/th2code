import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "../contract.ts";

// Adapted from T3 Code b17ba2161bf324f4abfc40773a7cdd3207779347,
// apps/server/src/provider/antigravityAuthSupport.ts:231–234, 502–503, 585–610
// (MIT, THIRD-PARTY.txt). The host owns and removes the temporary cwd.
export function agyProfile(c: Context): {
	args: string[];
	env: NodeJS.ProcessEnv;
} {
	if (
		process.platform !== "darwin" ||
		c.env.TH2CODE_AGY_BIN?.trim() ||
		c.env.AGY_BIN?.trim()
	) {
		return {
			args: ["acp", "--sandbox", "--include-default-customizations=false"],
			env: c.env,
		};
	}

	const profile = mkdtempSync(join(c.cwd, ".agy-"));
	const appData = "antigravity-acp";
	mkdirSync(join(profile, appData), { mode: 0o700 });
	const env: NodeJS.ProcessEnv = {
		...c.env,
		GEMINI_HOME: profile,
		AGY_CLI_DISABLE_AUTO_UPDATE: "true",
		TMPDIR: c.cwd,
	};
	if (process.env.USER) env.USER = process.env.USER;
	return {
		args: [
			"acp",
			"--gemini-dir",
			profile,
			"--app-data-dir",
			appData,
			"--sandbox",
			"--disable-telemetry",
			"--include-default-customizations=false",
			"--log-file",
			"/dev/null",
		],
		env,
	};
}

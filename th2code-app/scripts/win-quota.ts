// Windows 11 quota and auto-route check against the installed Codex, Claude Code
// and Antigravity CLIs. Output never carries model IDs, keys, paths or accounts.
// Decision 2 is called only when GEMINI_API_KEY is set; otherwise routing uses a
// local fixed scorer and nothing is sent to Google.
// Usage: node scripts/prepare-job.mjs, then npx tsx scripts/win-quota.ts [--any-os]
import { homedir, hostname, release, userInfo } from "node:os";
import type { Member, Provider, Target } from "../contract.ts";
import { modelTiers } from "../contract.ts";
import { score } from "../adapters/decision.ts";
import { autoPool, cleanup, context } from "../host/engine.ts";
import { registry } from "../host/providers.ts";
import { readQuotas } from "../host/quota.ts";
import { autoRoute, tierOf } from "../host/triage.ts";

const PROVIDERS = ["codex", "claude-code", "antigravity"] as const;
const RESERVE = 10;
const PER_PROVIDER_POOL = 5;
const TASK =
	"Rename a local variable in one TypeScript function and update its two call sites.";

const key = process.env.GEMINI_API_KEY?.trim() ?? "";
const secrets = [
	key,
	process.env.TH2_GEMINI_SECONDARY_KEY?.trim() ?? "",
	homedir(),
	process.env.USERPROFILE ?? "",
	process.env.HOME ?? "",
	userInfo().username,
	hostname(),
].filter((s) => s.length >= 3);
delete process.env.GEMINI_API_KEY;
delete process.env.TH2_GEMINI_SECONDARY_KEY;

const modelIds = new Set<string>();
const aliases = new Map<string, string>();
const keyOf = (t: { connectionId: string; modelId: string }) =>
	t.connectionId + "/" + t.modelId;
const alias = (k: string) => aliases.get(k) ?? "[model]";

function redact(text: string) {
	let out = text;
	for (const id of [...modelIds].sort((a, b) => b.length - a.length))
		out = out.split(id).join("[model]");
	for (const s of secrets) out = out.split(s).join("[redacted]");
	return out
		.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]")
		.replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, "[uuid]")
		.replace(/\bAIza[\w-]{20,}/g, "[key]")
		.replace(/\b(?:sk|pk|rk)-[\w-]{12,}/g, "[key]")
		.replace(/\b[\w-]{32,}\b/g, "[token]")
		.replace(/[A-Za-z]:\\[^\s"']*/g, "[path]")
		.replace(/(?:\/[\w.-]+){2,}/g, "[path]");
}
const say = (line: string) => console.log(redact(line));
const pct = (v: number) => Math.round(v * 10) / 10 + "%";
const errText = (e: unknown) =>
	redact(e instanceof Error ? e.message : String(e)).slice(0, 160);

let failed = false;
function check(name: string, ok: boolean, detail = "") {
	if (!ok) failed = true;
	say((ok ? "ok   " : "FAIL ") + name + (detail ? ": " + detail : ""));
}

// --- Platform ---
const build = Number(release().split(".")[2] ?? 0);
const windows11 = process.platform === "win32" && build >= 22000;
say(
	"platform " +
		process.platform +
		" build " +
		(process.platform === "win32" ? build : "n/a") +
		(windows11 ? " (Windows 11)" : ""),
);
if (!windows11 && !process.argv.includes("--any-os")) {
	say("BLOCKED not Windows 11. Pass --any-os to run elsewhere (result is not Windows evidence).");
	process.exit(2);
}

const signal = AbortSignal.timeout(180_000);

// --- Models via the same adapters and environment the host probe uses ---
const efforts = new Map<string, string[]>();
const discovered = await Promise.allSettled(
	PROVIDERS.map(async (provider) => {
		const c = context(
			provider,
			AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
		);
		c.reportEfforts = (model, list) => {
			if (typeof model === "string" && Array.isArray(list))
				efforts.set(
					provider + "/" + model,
					list.filter((e) => typeof e === "string" && /^[a-z]{1,16}$/.test(e)),
				);
		};
		try {
			const list = await registry[provider].models(c);
			return list.filter(
				(id) => typeof id === "string" && id.length > 0 && id.length < 180,
			);
		} finally {
			cleanup(c);
		}
	}),
);

const byProvider = new Map<Provider, Target[]>();
PROVIDERS.forEach((provider, i) => {
	const r = discovered[i];
	const ids = r.status === "fulfilled" ? r.value : [];
	const targets = ids.map((modelId) => ({ provider, connectionId: provider, modelId }));
	targets.forEach((t, n) => {
		modelIds.add(t.modelId);
		const tiers = modelTiers(t.modelId);
		aliases.set(keyOf(t), provider + "#" + (n + 1) + "[" + (tiers.join("/") || "?") + "]");
	});
	byProvider.set(provider, targets);
	check(
		provider + " installed CLI reports models",
		targets.length > 0,
		r.status === "rejected" ? "missing (" + errText(r.reason) + ")" : targets.length + " models",
	);
});

// --- readQuotas: aggregate per provider ---
const all = [...byProvider.values()].flat();
let quotas: Record<string, number> = {};
try {
	quotas = all.length ? await readQuotas(all, signal) : {};
} catch (e) {
	check("readQuotas", false, errText(e));
}
const known = new Set(all.map(keyOf));
check(
	"readQuotas values are 0..100 for requested models only",
	Object.entries(quotas).every(
		([k, v]) => known.has(k) && Number.isFinite(v) && v >= 0 && v <= 100,
	),
);
for (const provider of PROVIDERS) {
	const targets = byProvider.get(provider) ?? [];
	if (!targets.length) {
		say("quota " + provider + ": missing");
		continue;
	}
	const values = targets.map((t) => quotas[keyOf(t)]).filter((v) => v !== undefined);
	const reserved = values.filter((v) => v < RESERVE).length;
	say(
		"quota " +
			provider +
			": " +
			(values.length
				? pct(Math.min(...values)) +
					" lowest, " +
					pct(Math.max(...values)) +
					" highest, " +
					values.length +
					"/" +
					targets.length +
					" models known, " +
					reserved +
					" under " +
					RESERVE +
					"%"
				: "unknown (0/" + targets.length + " models known)"),
	);
}

// --- Route surface ---
type Routed = Awaited<ReturnType<typeof autoRoute>>;
const supported = (t: Target) => efforts.get(keyOf(t)) ?? [];
const member = (role: Member["role"], target: Target): Member => ({
	role,
	target,
	paths: [],
	seconds: 60,
});

function verifyRoute(
	label: string,
	routed: Routed,
	pool: Target[],
	seen: Record<string, number>,
	size: number,
) {
	const allowed = new Set(pool.map(keyOf));
	check(
		label + " pool quotas equal what readQuotas returned",
		routed.report.pool.length === pool.length &&
			routed.report.pool.every((p) => p.quota === seen[keyOf(p)]),
	);
	check(label + " assigns every member", routed.report.assignments.length === size);
	for (const a of routed.report.assignments) {
		const k = keyOf(a);
		const target = routed.team[a.agent]?.target;
		check(
			label + " #" + a.agent + " " + a.role,
			allowed.has(k) &&
				a.quota === seen[k] &&
				a.quota !== 0 &&
				Number.isFinite(a.score) &&
				a.score >= 0 &&
				a.score <= 1 &&
				a.tier === tierOf(a.score) &&
				target !== undefined &&
				keyOf(target) === k &&
				target.effort === a.effort,
			"score " +
				a.score.toFixed(2) +
				" -> " +
				a.tier +
				" -> " +
				alias(k) +
				" effort " +
				(a.effort ?? "default") +
				" quota " +
				(a.quota === undefined ? "unknown" : pct(a.quota)),
		);
	}
}

async function route(
	label: string,
	routeKey: string,
	roles: Member["role"][],
	pool: Target[],
	evaluate: typeof score,
) {
	let seen: Record<string, number> = {};
	try {
		const routed = await autoRoute({
			key: routeKey,
			task: TASK,
			team: roles.map((r) => member(r, pool[0])),
			pool,
			media: false,
			signal,
			quotas: async (t, s) => (seen = await readQuotas(t, s)),
			supported,
			evaluate,
		});
		verifyRoute(label, routed, pool, seen, roles.length);
	} catch (e) {
		check(label, false, errText(e));
	}
}

const pool = PROVIDERS.flatMap((p) =>
	(byProvider.get(p) ?? []).slice(0, PER_PROVIDER_POOL),
);
const poolOk = autoPool.safeParse(pool).success;
check(
	"auto pool accepted by host schema",
	poolOk,
	pool.length +
		" candidates from " +
		PROVIDERS.filter((p) => byProvider.get(p)?.length).length +
		"/3 providers",
);
if (poolOk) {
	const fixed = [0.9, 0.5, 0.1];
	let call = 0;
	await route(
		"route (local fixed scores, no Decision 2)",
		"local-fixed",
		["lead", "implement", "test"],
		pool,
		async () => fixed[call++ % fixed.length],
	);
}

// Reserve boundary on the real autoRoute with synthetic quotas: the tier match
// must win at exactly RESERVE% and lose to an off-tier spare just below it.
const match: Target = { provider: "codex", connectionId: "codex", modelId: "reserve-opus" };
const spare: Target = { provider: "codex", connectionId: "codex", modelId: "reserve-sonnet" };
for (const [quota, want] of [
	[RESERVE, match],
	[RESERVE - 1, spare],
] as const) {
	try {
		const r = await autoRoute({
			key: "local-fixed",
			task: TASK,
			team: [member("lead", match)],
			pool: [match, spare],
			media: false,
			signal,
			quotas: async () => ({ [keyOf(match)]: quota, [keyOf(spare)]: 90 }),
			evaluate: async () => 0.9,
		});
		const got = r.report.assignments[0];
		check(
			"reserve: tier match at " + quota + "% " + (want === match ? "is used" : "is held back"),
			got !== undefined && keyOf(got) === keyOf(want),
			"picked " + (got?.modelId === match.modelId ? "tier match" : "off-tier spare"),
		);
	} catch (e) {
		check("reserve boundary at " + quota + "%", false, errText(e));
	}
}

if (process.platform !== "darwin" && byProvider.get("antigravity")?.length)
	say("note host/main.ts runs antigravity on macOS only; routes above call autoRoute directly");

// --- Optional live Decision 2 ---
if (!key) say("skip Decision 2 probe: GEMINI_API_KEY not set");
else if (!poolOk) check("Decision 2 probe", false, "no valid pool");
else await route("route (live Decision 2)", key, ["lead", "implement"], pool, score);

say(failed ? "RESULT FAIL" : "RESULT PASS");
process.exit(failed ? 1 : 0);

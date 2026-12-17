import { registry } from "../host/providers.ts";
import { context, cleanup, providers } from "../host/engine.ts";
import type { Provider } from "../contract.ts";
const p = process.argv[2] as Provider;
if (!providers.includes(p) || process.argv[3] !== "models-only")
	throw Error(
		"対象プロバイダーと models-only を指定してください。推論なし、送信ファイルなし。",
	);
const c = context(p, AbortSignal.timeout(30000));
try {
	console.log(
		JSON.stringify({ provider: p, models: await registry[p].models(c) }),
	);
} catch {
	console.error("一覧取得失敗");
	process.exitCode = 1;
} finally {
	cleanup(c);
}

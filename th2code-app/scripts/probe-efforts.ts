// Decision 2: 本物の claude / codex adapter.models を本番と同じ context()（環境変数の許可リスト・一時 cwd）で起動し、
// 公開モデル名と対応 effort だけを出力する。turn/start や -p 本文送信は行わない（実推論なし）。
// 鍵・アカウント情報・CLI の生応答・stderr は出力しない。
import { claude } from "../adapters/claude.ts";
import { codex } from "../adapters/codex.ts";
import { cleanup, context } from "../host/engine.ts";
import type { Adapter, Provider } from "../contract.ts";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._:\-[\]]{0,178}$/;
const EFFORT = /^[a-z]{1,16}$/;
// アダプターの定型エラー文のみ表示。それ以外は種別名だけ。
const FIXED = /^(Codex|Claude)[^\n:：]{0,60}$/;

async function probe(provider: Provider, adapter: Adapter) {
  const c = context(provider, AbortSignal.timeout(30000));
  const reported = new Map<string, string[]>();
  c.reportEfforts = (model, list) => {
    if (typeof model === "string" && Array.isArray(list))
      reported.set(
        model,
        [...new Set(list)].filter((e) => typeof e === "string" && EFFORT.test(e)),
      );
  };
  const started = performance.now();
  try {
    const list = await adapter.models(c);
    const names = list.filter((m) => typeof m === "string" && NAME.test(m));
    return {
      provider,
      status: names.length ? "OK" : "NO_MODELS",
      ms: Math.round(performance.now() - started),
      omitted: list.length - names.length,
      models: names.map((model) => ({
        model,
        efforts: reported.get(model) ?? [],
      })),
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    return {
      provider,
      status: "FAILED",
      ms: Math.round(performance.now() - started),
      error: FIXED.test(message)
        ? message
        : (e instanceof Error ? e.name : "unknown") + "（詳細非表示）",
    };
  } finally {
    cleanup(c);
  }
}

const results = [await probe("claude-code", claude), await probe("codex", codex)];
console.log(
  JSON.stringify({ script: "scripts/probe-efforts.ts", inference: false, results }, null, 2),
);
process.exitCode = results.every((r) => r.status === "OK") ? 0 : 1;

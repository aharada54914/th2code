import { withinBudget } from "./guards.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Budget, Member } from "../contract.ts";

export const budgetSchema = z.strictObject({
  maxTurns: z.number().int().min(1).max(256).default(256),
  maxRuns: z.number().int().min(1).max(8),
  maxSeconds: z.number().int().min(1).max(14400),
  maxTokens: z.number().int().min(1).max(1_000_000_000).optional(),
  strict: z.boolean().optional(),
});

// One explicit request owns all child attempts and the parent's final turn.
// Reservations are worst-case timeouts, never refunded after a failed call.
export class RequestBudget {
  readonly id = randomUUID();
  readonly controller = new AbortController();
  readonly limits: z.output<typeof budgetSchema>;
  private turns = 0;
  private runs = 0;
  private seconds = 0;
  private tokens = 0;
  private unknown = false;
  constructor(limits?: Budget) {
    this.limits = budgetSchema.parse(limits ?? { maxRuns: 8, maxSeconds: 14400 });
    if (this.limits.strict)
      throw Error("厳格なトークン上限を保証できる接続がないため実行できません");
  }
  reserveTurn() {
    this.controller.signal.throwIfAborted();
    if (this.turns >= this.limits.maxTurns) {
      this.controller.abort(Error("合計ターン数の上限に到達"));
      this.controller.signal.throwIfAborted();
    }
    return `予約済み ${++this.turns}/${this.limits.maxTurns}ターン`;
  }
  reserve(batch: Member[]) {
    this.controller.signal.throwIfAborted();
    const count = this.runs + batch.length;
    const seconds = this.seconds + batch.reduce((n, m) => n + m.seconds, 0);
    const turns = this.turns + batch.length;
    if (
      !withinBudget(
        turns,
        count,
        seconds,
        this.limits.maxTurns,
        this.limits.maxRuns,
        this.limits.maxSeconds,
      )
    )
      throw Error(
        `合算予算超過（必要な予約 ${count}回・${seconds}秒・${turns}ターン、上限 ${this.limits.maxRuns}回・${this.limits.maxSeconds}秒・${this.limits.maxTurns}ターン）`,
      );
    this.turns = turns;
    this.runs = count;
    this.seconds = seconds;
    return `予約済み ${count}/${this.limits.maxRuns}回・${seconds}/${this.limits.maxSeconds}秒・${turns}/${this.limits.maxTurns}ターン・トークン監視 ${this.limits.maxTokens ?? "なし"}`;
  }
  meter() {
    let last: number | undefined;
    let invalid = false;
    const report = (total: number) => {
      if (invalid) return;
      const delta = total - (last ?? 0);
      if (!Number.isSafeInteger(total) || delta < 0 || !Number.isSafeInteger(this.tokens + delta)) {
        invalid = true;
        this.unknown = true;
      } else {
        this.tokens += delta;
        last = total;
      }
      const limit = this.limits.maxTokens;
      if (limit !== undefined && (this.unknown || this.tokens >= limit))
        this.controller.abort(
          Error(
            this.unknown
              ? "トークン使用量不明のため停止"
              : `合算トークン監視値に到達（${this.tokens}/${limit}）`,
          ),
        );
    };
    return {
      report,
      finish: () => {
        if (last === undefined) report(NaN);
        return `トークン ${invalid ? "不明" : last}・累計 ${this.unknown ? "不明" : this.tokens}`;
      },
    };
  }
}

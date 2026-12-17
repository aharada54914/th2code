import { useEffect, useState, useSyncExternalStore } from "react";
import { SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectPopup,
  SelectItem,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import type { Bridge, State } from "../contract";
import {
  budgetDraft,
  defaultBudget,
  teamDraft,
  teamModels,
  levelsFor,
  type TeamDraft,
} from "./commands";

function Choice({
  name,
  value,
  items,
  change,
}: {
  name: string;
  value: string;
  items: readonly { value: string; label: string }[];
  change: (value: string) => void;
}) {
  return (
    <Select<string>
      items={items}
      value={value}
      onValueChange={(v) => {
        if (v !== null) change(v);
      }}
    >
      <SelectTrigger size="sm" aria-label={name}>
        <SelectValue>
          {items.find((i) => i.value === value)?.label ?? "選び直してください"}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {items.map((i) => (
          <SelectItem key={i.value} value={i.value}>
            {i.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function quota(value?: number) {
  return value === undefined
    ? "残り不明"
    : `残り ${value}%${value < 10 ? "（自動選択対象外）" : ""}`;
}

export function LocalTeamSettings() {
  const budget = useSyncExternalStore(budgetDraft.subscribe, budgetDraft.get);
  const plan = useSyncExternalStore(teamDraft.subscribe, teamDraft.get);
  const [state, setState] = useState<State>();
  useEffect(() => {
    const bridge = (window as Window & { th2?: Bridge }).th2;
    let pending = true;
    const receive = (event: Event) => {
      pending = false;
      setState((event as CustomEvent<State>).detail);
    };
    window.addEventListener("th2:state", receive);
    void bridge
      ?.send({ type: "state" })
      .then((snapshot) => {
        if (pending) setState(snapshot);
      })
      .catch(() => {});
    return () => {
      pending = false;
      window.removeEventListener("th2:state", receive);
    };
  }, []);

  const models = state && teamModels(state);
  const options = Array.from(models ?? [], ([value, t]) => ({
    value,
    label: t.connectionId + " / " + t.modelId,
  }));
  const emptyDecision = {
    enabled: false,
    auto: false,
    pool: [],
    light: "",
    documents: "",
    media: false,
  };
  const update = (patch: Partial<TeamDraft>) => {
    if (plan) teamDraft.set({ ...plan, ...patch });
  };
  const report = state?.routing;
  return (
    <SettingsSection
      title="担当AIと Decision 2"
      description="担当設定は次の新規依頼だけに適用します。オフのときはチャットで選んだモデルだけを使います。"
      headerAction={
        <Switch
          aria-label="次の依頼の担当AIを設定"
          checked={!!plan}
          disabled={!plan && !state?.project}
          onCheckedChange={(on) =>
            teamDraft.set(
              on && state
                ? {
                    project: state.project,
                    members: [{ role: "lead", model: "" }],
                    ...emptyDecision,
                  }
                : null,
            )
          }
        />
      }
    >
      <fieldset className="space-y-2 p-3 text-sm">
        <legend>依頼ごとの合計予算（追加質問にも適用・アプリ終了まで）</legend>
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              ["maxRuns", "実行回数（1〜8）"],
              ["maxTurns", "ターン数（1〜256）"],
              ["maxSeconds", "秒数（1〜14400）"],
              ["maxTokens", "トークン数（空欄で監視なし・最大10億）"],
            ] as const
          ).map(([key, label]) => (
            <label key={key}>
              {label}
              <Input
                inputMode="numeric"
                value={budget[key]}
                onChange={(e) => budgetDraft.set({ ...budget, [key]: e.target.value })}
              />
            </label>
          ))}
        </div>
        <label className="flex items-center gap-2">
          <Checkbox
            checked={budget.strict}
            onCheckedChange={(strict) => budgetDraft.set({ ...budget, strict })}
          />
          厳格なトークン上限（現在は保証できる接続がないため実行不可）
        </label>
        <Button size="xs" variant="outline" onClick={() => budgetDraft.set(defaultBudget)}>
          予算を初期値に戻す
        </Button>
      </fieldset>
      {state?.project && !plan && !state.decision && (
        <p className="p-3 text-sm">チャットで選択したモデルのみ</p>
      )}
      {!state?.project && <p className="p-3 text-sm">プロジェクトを選択してください。</p>}
      {plan && state && plan.project !== state.project && (
        <p role="alert">プロジェクトが変わりました。一度オフにしてください。</p>
      )}
      {plan && state && plan.project === state.project && (
        <div className="space-y-4 p-4 text-sm">
          {plan.members.map((row, index) => {
            const title = index ? "子 " + index : "親";
            const selected = models?.get(row.model);
            const levels = selected ? levelsFor(state, selected) : [];
            const edit = (patch: Partial<typeof row>) =>
              update({
                members: plan.members.map((m, i) => (i === index ? { ...m, ...patch } : m)),
              });
            return (
              <fieldset key={index} className="space-y-2">
                <legend>{title}</legend>
                {index > 0 && (
                  <Choice
                    name={title + "の役割"}
                    value={row.role}
                    items={[
                      { value: "custom", label: "相談" },
                      { value: "review", label: "レビュー" },
                      { value: "implement", label: "実装（編集可）" },
                      { value: "test", label: "テスト（追記可）" },
                    ]}
                    change={(role) => {
                      if (
                        role === "custom" ||
                        role === "review" ||
                        role === "implement" ||
                        role === "test"
                      )
                        edit({ role });
                    }}
                  />
                )}
                <label>
                  {row.role === "implement" || row.role === "test" ? "編集対象" : "参照対象"}
                  （相対パスを1行に1件{index ? "" : "・子の対象も含める"}）
                  <Textarea
                    rows={2}
                    value={row.pathsText ?? ""}
                    onChange={(e) => edit({ pathsText: e.target.value })}
                  />
                </label>
                <label>
                  制限秒数（1〜1800）
                  <Input
                    inputMode="numeric"
                    value={row.seconds ?? String(Math.min(600, Number(budget.maxSeconds) || 600))}
                    onChange={(e) => edit({ seconds: e.target.value })}
                  />
                </label>
                <Choice
                  name={title + "のモデル"}
                  value={row.model}
                  items={[
                    { value: "", label: index ? "モデルを選択" : "チャットで選択したモデル" },
                    ...options,
                  ]}
                  change={(model) => edit({ model, effort: undefined })}
                />
                {!plan.auto && (index > 0 || !plan.light) && levels.length > 0 && (
                  <Choice
                    name={title + "の推論レベル"}
                    value={row.effort ?? ""}
                    items={[
                      { value: "", label: "推論レベル（公式既定）" },
                      ...levels.map((value) => ({ value, label: value })),
                    ]}
                    change={(v) => edit({ effort: levels.find((level) => level === v) })}
                  />
                )}
                {index > 0 && (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => update({ members: plan.members.filter((_, i) => i !== index) })}
                  >
                    {title}を削除
                  </Button>
                )}
              </fieldset>
            );
          })}
          <Button
            size="sm"
            variant="outline"
            disabled={plan.members.length >= 4}
            onClick={() => update({ members: [...plan.members, { role: "custom", model: "" }] })}
          >
            相談役の子を追加
          </Button>
          <label className="flex items-center gap-2">
            <Checkbox
              checked={plan.enabled}
              onCheckedChange={(on) => update(on ? { enabled: true } : emptyDecision)}
            />
            今回の判定のために依頼文、役割、指定した資料と添付を Google に送信することに同意する
          </label>
          {plan.enabled && (
            <>
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={plan.auto}
                  onCheckedChange={(auto) => update({ auto, pool: [], light: "" })}
                />
                親と子のモデルと推論レベルを自動選択する
              </label>
              {plan.auto ? (
                <fieldset className="space-y-2">
                  <legend>今回の候補（{plan.pool.length}/16）</legend>
                  <p className="text-xs text-muted-foreground">
                    判定時の残りが10%未満なら除外し、20%未満なら low、50%未満なら medium
                    を上限にします。残りが不明な候補も対象です。
                  </p>
                  {plan.pool.some((key) => !models?.has(key)) && (
                    <p role="alert">
                      利用できない候補があります。選択を解除して選び直してください。
                    </p>
                  )}
                  {options.map(({ value, label }) => {
                    const checked = plan.pool.includes(value);
                    const last = report?.pool.find(
                      (t) => JSON.stringify([t.connectionId, t.modelId]) === value,
                    );
                    return (
                      <label key={value} className="flex items-center gap-2">
                        <Checkbox
                          checked={checked}
                          disabled={!checked && plan.pool.length >= 16}
                          onCheckedChange={(on) =>
                            update({
                              pool: on
                                ? [...plan.pool, value]
                                : plan.pool.filter((k) => k !== value),
                            })
                          }
                        />
                        {label}（前回の判定で{quota(last?.quota)}）
                      </label>
                    );
                  })}
                  <Button size="xs" variant="outline" onClick={() => update({ pool: [] })}>
                    選択をすべて解除
                  </Button>
                </fieldset>
              ) : (
                <Choice
                  name="軽量モデル"
                  value={plan.light}
                  items={[{ value: "", label: "軽量モデルに切り替えない" }, ...options]}
                  change={(light) => update({ light })}
                />
              )}
              <label>
                資料候補（--- だけの行で区切り、最大8件、各8000文字）
                <Textarea
                  rows={3}
                  value={plan.documents}
                  onChange={(e) => update({ documents: e.target.value })}
                />
              </label>
              <label className="flex items-center gap-2">
                <Checkbox checked={plan.media} onCheckedChange={(media) => update({ media })} />
                開始時に添付を選択（親は Gemini 第1接続のみ）
              </label>
            </>
          )}
        </div>
      )}
      {state?.decision && (
        <p className="p-3 text-sm" role="status">
          {state.decision}
        </p>
      )}
      {report && (
        <div className="space-y-2 p-3 text-sm">
          <h3>前回の判定結果</h3>
          {report.assignments.map((a) => (
            <p key={a.agent}>
              #{a.agent} {a.role} · {a.tier}（{a.score}） · {a.connectionId} / {a.modelId} ·{" "}
              {a.effort ?? "公式既定"} · {quota(a.quota)} · {a.reason}
            </p>
          ))}
          <details>
            <summary>候補と利用枠の残り</summary>
            {report.pool.map((t) => (
              <p key={JSON.stringify([t.connectionId, t.modelId])}>
                {t.connectionId} / {t.modelId} · {quota(t.quota)}
              </p>
            ))}
          </details>
        </div>
      )}
    </SettingsSection>
  );
}

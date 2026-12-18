import { useEffect, useState } from "react";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import type { Bridge, Command, State } from "../contract";

function running(state?: State) {
  return ["選択中", "操作確認中", "試行中", "実行中", "停止中"].includes(state?.desktop ?? "");
}

export function LocalIntegrations() {
  const bridge = (window as Window & { th2?: Bridge }).th2;
  const [state, setState] = useState<State>();
  const [task, setTask] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(new Set<string>());

  // Session polling doesn't publish desktop progress. Read only on mount and while active.
  useEffect(() => {
    if (!bridge) return;
    const api = bridge;
    const readError = "状態を取得できません。再試行します。";
    let timer: number | undefined;
    let version = 0;
    function update(next: State) {
      version++;
      window.clearTimeout(timer);
      setState(next);
      setError((previous) => (previous === readError ? "" : previous));
      if (running(next) || next.forge === "取得中") timer = window.setTimeout(read, 1000);
    }
    async function read() {
      const before = version;
      try {
        const next = await api.send({ type: "state" });
        if (version === before) update(next);
      } catch {
        if (version === before) {
          setError(readError);
          timer = window.setTimeout(read, 3000);
        }
      }
    }
    const receive = (event: Event) => update((event as CustomEvent<State>).detail);
    window.addEventListener("th2:state", receive);
    void read();
    return () => {
      version++;
      window.clearTimeout(timer);
      window.removeEventListener("th2:state", receive);
    };
  }, [bridge]);

  if (!bridge) return null;
  async function run(key: string, command: Command) {
    if (!bridge || busy.has(key)) return;
    setBusy((previous) => new Set(previous).add(key));
    setError("");
    try {
      const detail = await bridge.send(command);
      window.dispatchEvent(new CustomEvent("th2:state", { detail }));
    } catch {
      setError("操作に失敗しました。設定と実行ファイルを確認してください。");
    } finally {
      setBusy((previous) => {
        const next = new Set(previous);
        next.delete(key);
        return next;
      });
    }
  }

  const active = running(state) || busy.has("desktop");
  const report = state?.desktopReport;
  const forgeOn =
    (!!state?.forge && state.forge !== "無効") || (busy.has("forge") && !busy.has("forge-off"));
  return (
    <SettingsSection
      title="ローカル連携"
      description="起動時はすべてオフです。信頼できる実行ファイルだけを選択してください。"
    >
      {(["freefall", "localdive"] as const).map((source) => {
        const name = source === "freefall" ? "Freefall" : "localdive";
        const enabled = state?.desktopOptIn?.[source] === true;
        return (
          <SettingsRow
            key={source}
            title={name}
            description={
              source === "freefall"
                ? "画面確認時のみ画像を取得し、ハッシュを表示します。推論や入力は行いません。"
                : "画面確認では画像のみ取得します。プレビューでも画面を取得し、ローカルで推論します。操作内容はプロセス引数に表示されます。"
            }
            control={
              <Switch
                aria-label={`${name} を有効にする`}
                checked={enabled}
                disabled={!state || busy.has(source)}
                onCheckedChange={(value) =>
                  void run(source, {
                    type: "setDesktopOptIn",
                    source,
                    enabled: value,
                  })
                }
              />
            }
          >
            {enabled && (
              <div className="flex flex-col gap-2">
                <div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={active}
                    onClick={() => void run("desktop", { type: "observeDesktop", source })}
                  >
                    {name} を選択して画面を確認
                  </Button>
                </div>
                {source === "localdive" && (
                  <>
                    <Input
                      aria-label="操作内容"
                      placeholder="操作内容"
                      maxLength={2000}
                      value={task}
                      onValueChange={setTask}
                      disabled={active}
                    />
                    <div className="flex flex-wrap gap-2">
                      {[true, false].map((dryRun) => (
                        <Button
                          key={String(dryRun)}
                          size="sm"
                          variant="outline"
                          disabled={active || !task.trim()}
                          onClick={() =>
                            void run("desktop", {
                              type: "desktop",
                              task,
                              dryRun,
                            })
                          }
                        >
                          {dryRun ? "選択してプレビュー" : "選択して実際に操作"}
                        </Button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </SettingsRow>
        );
      })}
      <SettingsRow
        title="PC操作"
        description="有効にしただけでは画面を取得しません。オフにするとそのツールの操作を停止します。"
        status={<span role="status">{state?.desktop ?? "未起動"}</span>}
        control={
          active && (
            <Button
              size="sm"
              variant="destructive"
              disabled={busy.has("stop")}
              onClick={() => void run("stop", { type: "stopDesktop" })}
            >
              PC操作を停止
            </Button>
          )
        }
      >
        {report?.source && (
          <div>
            直近の接続先　{report.source}　{Math.floor(report.elapsedMs / 1000)} 秒 / 120 秒
            {report.digest && <span>　SHA-256 {report.digest.slice(0, 12)}…</span>}
          </div>
        )}
        {!!state?.desktopActions?.length && (
          <div role="status">直近の手順　{state.desktopActions.join(" → ")}</div>
        )}
      </SettingsRow>
      <SettingsRow
        title="Forge Harness"
        description={
          <span role="status" className="whitespace-pre-wrap break-words">
            {state?.project ? state.forge : "プロジェクトを選択してください。"}
          </span>
        }
        control={
          <div className="flex items-center gap-2">
            {forgeOn && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy.has("forge") || busy.has("forge-off")}
                onClick={() => void run("forge", { type: "forge", enabled: true })}
              >
                状態を更新
              </Button>
            )}
            <Switch
              aria-label="Forge Harness を使う"
              checked={forgeOn}
              disabled={!state?.project || busy.has("forge-off") || (!forgeOn && busy.has("forge"))}
              onCheckedChange={(enabled) =>
                void run(enabled ? "forge" : "forge-off", {
                  type: "forge",
                  enabled,
                })
              }
            />
          </div>
        }
      />
      {error && <div role="alert">{error}</div>}
    </SettingsSection>
  );
}

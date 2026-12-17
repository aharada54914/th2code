import {
  ArrowLeftIcon,
  BotIcon,
  ChevronRightIcon,
  GitBranchIcon,
  KeyboardIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  RotateCcwIcon,
  SearchIcon,
  SunIcon,
  UsersIcon,
  WalletIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Button } from "~/ui/button";
import { defaults, update, usePreferences } from "./appearance";
export { useAppearance } from "./appearance";

const pages = {
  providers: ["プロバイダー", BotIcon, "接続 認証 モデル API Codex Claude Gemini"],
  team: ["チーム", UsersIcon, "親 子 担当 役割 エージェント"],
  routing: ["ルーティング", GitBranchIcon, "振り分け 自動選択 推論 モデル"],
  budget: ["予算", WalletIcon, "料金 コスト トークン 上限 制限時間"],
  desktop: ["デスクトップ", MonitorIcon, "画面 操作 接続"],
  forge: ["Forge", WrenchIcon, "SDD 連携"],
  appearance: [
    "外観",
    PaletteIcon,
    "テーマ システム ライト ダーク 配色 コントラスト 文字サイズ フォント チャット幅 theme font dark light contrast width",
  ],
  keyboard: [
    "キーボードショートカット",
    KeyboardIcon,
    "キー 割り当て 新規 チャット コマンド パレット サイドバー 設定 送信 改行 Enter Shift Ctrl Cmd shortcut",
  ],
} as const;
export type SettingsPage = keyof typeof pages;
const groups = [
  ["エージェント", ["providers", "team", "routing", "budget"]],
  ["連携", ["desktop", "forge"]],
  ["アプリ", ["appearance", "keyboard"]],
] as const;

type Props = {
  page: SettingsPage;
  onPage: (page: SettingsPage) => void;
  onClose: () => void;
} & Record<Exclude<SettingsPage, "appearance" | "keyboard">, ReactNode>;

function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2.5">
      <div className="flex min-h-7 flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3 sm:px-4">
        <h2 className="flex min-h-7 items-center gap-2 text-base font-semibold text-foreground">
          {title}
        </h2>
      </div>
      <div>{children}</div>
    </section>
  );
}
function SettingsRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-slot="settings-row"
      className="group/settings-row @container/settings-row rounded-xl px-3 py-3 sm:px-4"
    >
      <div className="flex flex-col gap-3 @min-[32rem]/settings-row:grid @min-[32rem]/settings-row:grid-cols-[minmax(0,1fr)_auto] @min-[32rem]/settings-row:items-center @min-[32rem]/settings-row:gap-8">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-h-5 items-center gap-1.5">
            <h3 className="min-w-0 text-sm font-medium text-foreground">{title}</h3>
          </div>
          {description && (
            <p className="max-w-2xl text-pretty text-xs leading-normal text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        <div className="flex w-full min-w-0 shrink-0 items-center gap-2 @min-[32rem]/settings-row:w-auto @min-[32rem]/settings-row:justify-end">
          {children}
        </div>
      </div>
    </div>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="flex w-full items-center gap-3 sm:w-52">
      <output className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground">
        {value}
        {unit}
      </output>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={value + unit}
        className="settings-slider min-w-0 flex-1"
        min={min}
        max={max}
        value={value}
        style={
          {
            "--settings-slider-progress": (100 * (value - min)) / (max - min) + "%",
          } as CSSProperties
        }
        onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
      />
    </div>
  );
}
const themes = [
  ["system", "システム", MonitorIcon],
  ["light", "ライト", SunIcon],
  ["dark", "ダーク", MoonIcon],
] as const;
const selectClass =
  "h-8 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring sm:w-40";
function Appearance() {
  const prefs = usePreferences();
  return (
    <>
      <SettingsSection title="色とテーマ">
        <div className="grid grid-cols-3 gap-2 px-3 py-3 sm:px-4" role="group" aria-label="テーマ">
          {themes.map(([id, name, Icon]) => (
            <button
              key={id}
              type="button"
              aria-pressed={prefs.theme === id}
              onClick={() => update({ theme: id })}
              className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border p-2 text-xs font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-primary/5 sm:p-3"
            >
              <span
                className={cn(
                  "flex h-16 w-full overflow-hidden rounded-md border sm:h-20",
                  id === "system"
                    ? "bg-linear-to-r from-zinc-50 from-50% to-zinc-900 to-50%"
                    : id === "light"
                      ? "bg-zinc-50"
                      : "bg-zinc-900",
                )}
              >
                <span className="w-1/4 border-e border-zinc-500/20 bg-zinc-500/10" />
                <span className="flex flex-1 flex-col gap-1 p-2 sm:p-3">
                  <span className="h-2 w-2/3 rounded bg-zinc-500/60" />
                  <span className="h-1 w-full rounded bg-zinc-500/30" />
                  <span className="mt-auto h-3 rounded border border-zinc-500/40" />
                </span>
              </span>
              <span className="flex flex-wrap items-center justify-center gap-1">
                <Icon className="size-3.5" />
                {name}
              </span>
            </button>
          ))}
        </div>
        <SettingsRow title="コントラスト" description="文字や境界線の濃さを調整します。">
          <Slider
            label="コントラスト"
            value={prefs.contrast}
            min={80}
            max={120}
            unit="%"
            onChange={(contrast) => update({ contrast })}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="文字とレイアウト">
        <SettingsRow title="フォント">
          <select
            aria-label="フォント"
            className={selectClass}
            value={prefs.font}
            onChange={(e) => update({ font: e.currentTarget.value as typeof prefs.font })}
          >
            <option value="system">システム標準</option>
            <option value="sans">ゴシック体</option>
            <option value="serif">明朝体</option>
          </select>
        </SettingsRow>
        <SettingsRow title="文字サイズ" description="アプリ全体の文字と余白を調整します。">
          <Slider
            label="文字サイズ"
            value={prefs.size}
            min={13}
            max={20}
            unit="px"
            onChange={(size) => update({ size })}
          />
        </SettingsRow>
        <SettingsRow title="チャット幅" description="メッセージと入力欄の最大幅を選びます。">
          <select
            aria-label="チャット幅"
            className={selectClass}
            value={prefs.width}
            onChange={(e) => update({ width: e.currentTarget.value as typeof prefs.width })}
          >
            <option value="comfortable">標準</option>
            <option value="wide">広め</option>
            <option value="full">画面いっぱい</option>
          </select>
        </SettingsRow>
      </SettingsSection>
      <div className="px-3 sm:px-4">
        <Button variant="outline" size="sm" onClick={() => update(defaults)}>
          <RotateCcwIcon />
          外観を初期設定に戻す
        </Button>
      </div>
    </>
  );
}

function Keyboard() {
  const mod = /Mac/.test(navigator.platform) ? "⌘" : "Ctrl";
  return (
    <SettingsSection title="ショートカット">
      {[
        ["新しいチャット", mod, "N"],
        ["コマンドパレット", mod, "K"],
        ["サイドバーの表示切り替え", mod, "B"],
        ["設定を開く", mod, ","],
        ["メッセージを送信", "Enter"],
        ["改行", "Shift", "Enter"],
      ].map(([title, ...keys]) => (
        <SettingsRow key={title} title={title}>
          {keys.map((key) => (
            <kbd
              key={key}
              className="inline-flex h-6 min-w-6 items-center justify-center rounded-md border bg-muted px-1.5 font-mono text-xs"
            >
              {key}
            </kbd>
          ))}
        </SettingsRow>
      ))}
    </SettingsSection>
  );
}

export function Settings({ page, onPage, onClose, ...slots }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const terms = query.normalize("NFKC").trim().toLowerCase().split(/\s+/);
  const results = groups
    .map(([label, ids]) => ({
      label,
      ids: ids.filter((id) => {
        const text = [label, id, pages[id][0], pages[id][2]].join(" ").toLowerCase();
        return terms.every((term) => text.includes(term));
      }),
    }))
    .filter((group) => group.ids.length);
  useLayoutEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    if (expanded) search.current?.focus();
  }, [expanded]);
  function select(id: SettingsPage) {
    setExpanded(false);
    setQuery("");
    onPage(id);
    heading.current?.focus({ preventScroll: true });
  }
  return (
    <dialog
      ref={dialog}
      aria-label="設定"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden border-0 bg-background p-0 text-foreground open:flex"
    >
      <div className="relative flex min-h-0 flex-1">
        <nav
          aria-label="設定メニュー"
          className={cn(
            "flex w-60 shrink-0 flex-col border-e bg-sidebar text-sidebar-foreground max-md:w-14",
            expanded && "max-md:absolute max-md:inset-y-0 max-md:start-0 max-md:z-10 max-md:w-full",
          )}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto p-2">
            <Button variant="ghost" size="sm" onClick={onClose} aria-label="チャットに戻る">
              <ArrowLeftIcon />
              <span className="max-md:sr-only">チャットに戻る</span>
            </Button>
            {!expanded && (
              <div className="flex justify-center md:hidden">
                <Button
                  variant="ghost"
                  aria-label="設定を検索"
                  size="icon"
                  onClick={() => setExpanded(true)}
                >
                  <SearchIcon />
                </Button>
              </div>
            )}
            <div
              className={cn(
                "flex h-8 shrink-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:ring-2 focus-within:ring-ring",
                !expanded && "max-md:hidden",
              )}
            >
              <SearchIcon className="size-4 shrink-0 text-sidebar-muted-foreground/80" />
              <input
                ref={search}
                type="text"
                className="min-w-0 flex-1 bg-transparent outline-none"
                aria-label="設定を検索"
                placeholder="設定を検索"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  const first = results[0]?.ids[0];
                  if (e.key === "Enter" && first) {
                    e.preventDefault();
                    select(first);
                  }
                }}
              />
              {(query || expanded) && (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="検索を終了"
                  onClick={() => {
                    setQuery("");
                    setExpanded(false);
                    if (expanded) heading.current?.focus();
                    else search.current?.focus();
                  }}
                >
                  <XIcon className="size-3" />
                </Button>
              )}
            </div>
            {!results.length && (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                一致する設定はありません
              </p>
            )}
            <div className="flex flex-col gap-4">
              {results.map(({ label, ids }) => (
                <div
                  key={label}
                  className="flex flex-col gap-1 max-md:border-t max-md:border-sidebar-border max-md:pt-4 max-md:first:border-t-0 max-md:first:pt-0"
                >
                  <h3
                    className={cn(
                      "px-2 text-xs font-medium text-sidebar-muted-foreground/80",
                      !expanded && "max-md:sr-only",
                    )}
                  >
                    {label}
                  </h3>
                  <div role="group" aria-label={label} className="flex flex-col gap-1">
                    {ids.map((id) => {
                      const [name, Icon] = pages[id];
                      return (
                        <button
                          key={id}
                          type="button"
                          title={name}
                          aria-current={page === id ? "page" : undefined}
                          data-active={page === id}
                          onClick={() => select(id)}
                          className="flex h-8 w-full cursor-pointer items-center gap-[var(--sidebar-control-gap)] overflow-hidden rounded-[var(--control-radius)] px-[var(--sidebar-row-content-inset)] py-1.5 text-left text-sm hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-sidebar-row-active data-[active=true]:bg-sidebar-row-selected data-[active=true]:font-medium data-[active=true]:text-sidebar-foreground"
                        >
                          <Icon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
                          <span className={cn("truncate", !expanded && "max-md:sr-only")}>
                            {name}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </nav>
        <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", expanded && "max-md:invisible")}>
          <header className="flex h-12 shrink-0 items-center gap-3 border-b ps-5 pe-2">
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="shrink-0 text-muted-foreground">設定</span>
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <h1 ref={heading} tabIndex={-1} className="truncate font-medium outline-none">
                {pages[page][0]}
              </h1>
            </div>
            <div className="ms-auto flex shrink-0 items-center gap-1">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="設定を閉じる"
                title="設定を閉じる (Esc)"
                onClick={onClose}
              >
                <XIcon />
              </Button>
            </div>
          </header>
          <div key={page} className="min-h-0 flex flex-1 flex-col">
            <div className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto">
              <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-5 pt-6 pb-12 sm:px-6">
                {page === "appearance" ? (
                  <Appearance />
                ) : page === "keyboard" ? (
                  <Keyboard />
                ) : (
                  <div className="settings-body">{slots[page]}</div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}

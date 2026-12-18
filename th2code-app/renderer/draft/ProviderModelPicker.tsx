import { Combobox } from "@base-ui/react/combobox";
import { Popover } from "@base-ui/react/popover";
import {
  Check,
  ChevronDown,
  Orbit,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  Terminal,
} from "lucide-react";
import { useRef, useState } from "react";
import type { Connection } from "../../contract";
import { Button } from "~/ui/button";
import { Empty, EmptyDescription } from "~/ui/empty";

const icons = {
  codex: Terminal,
  "claude-code": Sun,
  "gemini-api": Sparkles,
  "gemini-secondary": Sparkles,
  antigravity: Orbit,
};

type PickerProps = {
  connections: Connection[];
  labels: Record<Connection, string>;
  provider: Connection;
  modelId: string;
  modelsFor: (connection: Connection) => string[];
  probing: (connection: Connection) => boolean;
  onProbe: (connection: Connection) => void;
  onSelect: (connection: Connection, model: string) => void;
  levels: string[];
  tierLabels: Record<string, string>;
  effort?: string;
  effortDisabled: boolean;
  onEffort: (level?: string) => void;
};

export function ProviderModelPicker(props: PickerProps) {
  const [open, setOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const Icon = icons[props.provider];
  const connected = props.connections.includes(props.provider);
  const label = connected ? props.labels[props.provider] : "接続を選択";
  const model =
    connected && props.modelsFor(props.provider).includes(props.modelId)
      ? props.modelId
      : "モデルを選択";

  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          render={
            <Button
              size="xs"
              variant="ghost-muted"
              className="min-w-0 max-w-48 shrink justify-between whitespace-nowrap sm:max-w-56"
            />
          }
          aria-label="親のモデル"
          title={label + " / " + model}
          data-chat-provider-model-picker="true"
        >
          <span className="flex min-w-0 flex-1 items-center gap-1">
            <span data-chat-provider-model-picker-icon className="contents">
              <Icon className="size-4" />
            </span>
            <span className="truncate">
              {label} / {model}
            </span>
          </span>
          <ChevronDown className="size-3" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="top" align="end" sideOffset={6} className="z-50">
            <Popover.Popup
              aria-label="プロバイダーとモデル"
              className="overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg outline-none"
              initialFocus={() => search.current}
            >
              <ModelPickerContent {...props} search={search} close={() => setOpen(false)} />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {props.levels.length > 0 && (
        <select
          className="h-7 max-w-full min-w-0 cursor-pointer rounded-md px-1.5 text-[0.8125rem] text-muted-foreground field-sizing-content hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-60"
          aria-label="親の推論レベル"
          disabled={props.effortDisabled}
          value={props.effort ?? ""}
          onChange={(e) => props.onEffort(props.levels.find((level) => level === e.target.value))}
        >
          <option value="">公式既定</option>
          {props.levels.map((level) => (
            <option value={level} key={level}>
              {props.tierLabels[level] ?? level}
            </option>
          ))}
        </select>
      )}
    </>
  );
}

export function ModelPickerContent(
  props: PickerProps & {
    search: React.RefObject<HTMLInputElement | null>;
    close: () => void;
  },
) {
  const [active, setActive] = useState(props.provider);
  const [query, setQuery] = useState("");
  const connected = props.connections.includes(active);
  const models = connected ? props.modelsFor(active) : [];
  const selected =
    active === props.provider && models.includes(props.modelId) ? props.modelId : null;
  const Icon = icons[active];
  const filtered = models.filter((id) => id.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div
      data-model-picker-content
      className="relative flex h-72 max-h-(--available-height) w-screen max-w-[min(22.5rem,var(--available-width))] flex-row overflow-hidden"
    >
      <div
        data-model-picker-sidebar
        className="flex w-11 shrink-0 flex-col overflow-y-auto bg-muted/30"
      >
        <div className="relative flex min-h-full flex-col gap-1 p-1">
          {props.connections.map((connection) => {
            const ProviderIcon = icons[connection];
            return (
              <button
                key={connection}
                type="button"
                data-model-picker-provider={connection}
                aria-label={props.labels[connection]}
                title={props.labels[connection]}
                aria-pressed={active === connection}
                className="relative isolate flex aspect-square w-full shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none aria-pressed:bg-foreground/10 aria-pressed:after:absolute aria-pressed:after:right-0 aria-pressed:after:h-5 aria-pressed:after:w-0.75 aria-pressed:after:rounded-full aria-pressed:after:bg-primary"
                onClick={() => {
                  setActive(connection);
                  setQuery("");
                  props.search.current?.focus();
                }}
              >
                <ProviderIcon className="size-5" />
                {connection === "gemini-secondary" && (
                  <span className="absolute right-1 bottom-0 text-xs">2</span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      <Combobox.Root<string>
        inline
        open
        autoHighlight
        items={models}
        filteredItems={filtered}
        filter={null}
        inputValue={query}
        onInputValueChange={setQuery}
        value={selected}
        onValueChange={(id) => {
          if (id === null || !models.includes(id)) return;
          if (id !== selected) props.onSelect(active, id);
          props.close();
        }}
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-l border-border/70 bg-muted/40">
          <label className="block min-w-0 shrink-0 cursor-text px-3 pt-2.5">
            <div className="relative -translate-y-px border-b border-border/70 pb-1.5 transition-colors focus-within:border-ring">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1.5 left-0 size-4 shrink-0 text-muted-foreground/55"
              />
              <Combobox.Input
                ref={props.search}
                aria-label="モデルを検索"
                placeholder="モデルを検索…"
                className="flex h-6.5 w-full bg-transparent ps-5 font-sans text-sm leading-6.5 outline-none"
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) {
                    e.preventBaseUIHandler();
                    e.stopPropagation();
                  } else if (e.key === "Escape") {
                    e.preventBaseUIHandler();
                    props.close();
                  } else if (e.key === "ArrowLeft" && !query) {
                    e.preventDefault();
                    e.currentTarget
                      .closest("[data-model-picker-content]")
                      ?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
                      ?.focus();
                  }
                }}
              />
            </div>
          </label>
          <Combobox.List className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
            {(id: string) => (
              <Combobox.Item
                key={id}
                value={id}
                title={id}
                className="group relative flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 outline-none hover:bg-foreground/[0.09] data-highlighted:bg-foreground/[0.09] data-highlighted:text-accent-foreground sm:min-h-7"
              >
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <div className="flex min-w-0 flex-1 items-center gap-2 text-left">
                  <span className="min-w-0 truncate text-sm font-normal leading-snug">{id}</span>
                  {id === selected && <Check className="size-3.5 shrink-0" aria-hidden />}
                </div>
              </Combobox.Item>
            )}
          </Combobox.List>
          {!filtered.length && (
            <Empty role="status" className="p-3 md:p-3">
              <EmptyDescription>
                {!connected
                  ? "接続を選択してください"
                  : models.length
                    ? "該当するモデルがありません"
                    : "「モデルを確認」で候補を取得できます"}
              </EmptyDescription>
            </Empty>
          )}
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/70 px-3 py-2 text-xs text-muted-foreground">
            <span className="truncate">{props.labels[active]}</span>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={!connected || props.probing(active)}
              onClick={() => props.onProbe(active)}
            >
              <RefreshCw />
              {props.probing(active) ? "確認中…" : "モデルを確認"}
            </Button>
          </div>
        </div>
      </Combobox.Root>
    </div>
  );
}

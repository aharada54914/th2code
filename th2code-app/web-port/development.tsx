import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Bot,
  ChevronRight,
  FileCode,
  Folder,
  GitBranch,
  Globe,
  History,
  Keyboard,
  Play,
  Plug,
  Square,
  Terminal,
  Workflow,
  Wrench,
} from "lucide-react";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import {
  DEFAULT_KEYBINDINGS,
  matchesKeybindingShortcut,
  compileResolvedKeybindingRule,
} from "@t3tools/shared/keybindings";
import { sanitizeNewRefName } from "@t3tools/shared/git";
import { normalizeTerminalOutput, terminalOutputPlainText } from "@t3tools/shared/terminalOutput";
import { findThreadSearchOccurrences } from "@t3tools/shared/threadSearch";
import {
  api,
  shortcuts,
  keysStorage,
  openDevelopment,
  readSkill,
  work,
  expandSkills,
} from "./workspaceClient";
import type { Step, WorkJob } from "../work";
import type { State } from "../contract";

const pages = [
  ["agent", "開発チャット", Bot],
  ["files", "ファイル", FileCode],
  ["skills", "スキル", BookOpen],
  ["terminal", "ターミナル", Terminal],
  ["git", "Git", GitBranch],
  ["tools", "MCP・ACP", Plug],
  ["workflow", "ワークフロー", Workflow],
  ["browser", "ブラウザー", Globe],
  ["history", "履歴検索", History],
  ["keys", "キー設定", Keyboard],
] as const;
type Page = (typeof pages)[number][0];
type Transfer = {
  page?: Page;
  project?: string;
  text?: string;
  files?: File[];
  provider?: string;
  model?: string;
};
const choice = "h-8 max-w-full rounded-md border border-input bg-background px-2 text-sm";
const line = "flex flex-wrap items-center gap-2";
const subtle = "text-xs text-muted-foreground";
const field = "min-h-24 font-mono text-sm";
const pre =
  "max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted/50 p-3 font-mono text-xs select-text";
// Follow the per-driver launch contracts in packages/provider-{kiro,fx}.
const acpPresets: Record<string, string[]> = {
  kiro: ["kiro-cli", "acp", "--agent-engine=v3", "--auth-method=cli"],
  fx: ["fx", "acp"],
  agy: ["agy", "acp", "--sandbox", "--disable-telemetry"],
};
const providers = [
  "codex",
  "claude",
  "agy",
  "gemini-api",
  "gemini-secondary",
  "gemini",
  "opencode",
  "pi",
  "cursor",
  "kiro",
  "fx",
  "acp",
];
const gitOps: Record<string, string[]> = {
  状態: ["status", "--short", "--branch"],
  作業差分: ["diff"],
  ステージ差分: ["diff", "--cached"],
  履歴: ["log", "-25", "--oneline", "--decorate"],
  ブランチ: ["branch", "-a"],
  作業ツリー: ["worktree", "list"],
  ステージ: ["add", "--", "$"],
  解除: ["restore", "--staged", "--", "$"],
  コミット: ["commit", "-m", "$"],
  新規ブランチ: ["switch", "-c", "$"],
  切替: ["switch", "--", "$"],
  取得: ["fetch"],
  Pull: ["pull", "--ff-only"],
  Push: ["push", "-u", "origin", "HEAD"],
  作業ツリー追加: ["worktree", "add", "--", "$"],
  作業ツリー削除: ["worktree", "remove", "--", "$"],
  退避: ["stash", "push", "-u"],
  退避一覧: ["stash", "list"],
  退避を戻す: ["stash", "apply"],
  コミットを戻す: ["revert", "--no-edit", "$"],
};
export function DevelopmentButton() {
  return (
    <Button
      variant="ghost-muted"
      className="mx-2 justify-start"
      title="Ctrl / ⌘ + Shift + J"
      onClick={() => openDevelopment()}
    >
      <Wrench />
      開発ツール
    </Button>
  );
}

export function KeyEditor() {
  const [keys, setKeys] = useState<Record<string, string>>(() =>
    JSON.parse(localStorage.getItem(keysStorage) ?? "{}"),
  );
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const rules = [...new Map(DEFAULT_KEYBINDINGS.map((item) => [item.command, item])).values()];
  const save = (reset = false) => {
    if (!reset) {
      for (const item of rules) {
        const key = keys[item.command];
        if (key !== undefined && !compileResolvedKeybindingRule({ ...item, key })) {
          setMessage("形式を確認してください　" + item.command);
          return;
        }
      }
    }
    if (reset) setKeys({});
    localStorage.setItem(keysStorage, JSON.stringify(reset ? {} : keys));
    void api()
      .send({ type: "state" })
      .then((detail) => window.dispatchEvent(new CustomEvent("th2:state", { detail })));
    setMessage("端末に保存しました");
  };
  return (
    <div className="space-y-3">
      <div className={line}>
        <Input
          className="max-w-xs"
          placeholder="コマンド名を検索"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button onClick={() => save()}>保存</Button>
        <Button variant="outline" onClick={() => save(true)}>
          既定に戻す
        </Button>
        <span role="status">{message}</span>
      </div>
      <p className={subtle}>
        mod は Mac の ⌘、他の環境では Ctrl
        です。空欄にすると既定に戻ります。未接続の操作は割り当てても使えません。
      </p>
      {rules
        .filter((r) => r.command.toLowerCase().includes(query.toLowerCase()))
        .map((r) => (
          <label key={r.command} className="grid grid-cols-2 items-center gap-3">
            <span className="truncate">{r.command}</span>
            <Input
              font="mono"
              placeholder={r.key}
              value={keys[r.command] ?? ""}
              onChange={(e) => {
                const copy = { ...keys };
                if (e.target.value) copy[r.command] = e.target.value;
                else delete copy[r.command];
                setKeys(copy);
                setMessage("");
              }}
            />
          </label>
        ))}
    </div>
  );
}

async function media(files: File[]) {
  if (files.reduce((n, f) => n + f.size, 0) > 8 * 1024 * 1024)
    throw Error("添付は合計 8 MiB までです");
  const images: NonNullable<Step["images"]> = [];
  const documents: string[] = [];
  for (const file of files) {
    if (/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(Error(file.name));
        reader.readAsDataURL(file);
      });
      images.push({ name: file.name, data });
    } else {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (text.includes("\0")) throw Error("UTF-8 テキストまたは画像を選択してください");
      documents.push(file.name + "\n" + text);
    }
  }
  return { images, documents };
}

export function Development() {
  const [show, setShow] = useState(false);
  const [page, setPage] = useState<Page>("agent");
  const [state, setState] = useState<State>();
  const [draft, setDraft] = useState<Transfer>({});
  const [error, setError] = useState("");
  useEffect(() => {
    const open = (event: Event) => {
      const transfer = (event as CustomEvent<Transfer>).detail;
      void api()
        .send({ type: "state" })
        .then((next) => {
          setError("");
          setState(next);
          setDraft(transfer);
          setPage(transfer.page ?? "agent");
          setShow(true);
          if (transfer.project && transfer.project !== next.project)
            setError("プロジェクトを選び直してください");
        })
        .catch((err) => setError(String(err)));
    };
    const key = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.keyCode === 229 ||
        e.repeat ||
        e.defaultPrevented ||
        document.querySelector('[role="dialog"]')
      )
        return;
      const command = shortcuts().find(
        (rule) =>
          (rule.command === "terminal.toggle" || rule.command === "projectSearch.toggle") &&
          matchesKeybindingShortcut(e, rule.shortcut, navigator.platform),
      )?.command;
      if (!command && (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.code !== "KeyJ"))
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      openDevelopment({
        page:
          command === "terminal.toggle"
            ? "terminal"
            : command === "projectSearch.toggle"
              ? "files"
              : "agent",
      });
    };
    const update = (e: Event) => setState((e as CustomEvent<State>).detail);
    window.addEventListener("th2:development", open);
    window.addEventListener("th2:state", update);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("th2:development", open);
      window.removeEventListener("th2:state", update);
      window.removeEventListener("keydown", key, true);
    };
  }, []);
  return (
    <Dialog open={show} onOpenChange={setShow}>
      <DialogPopup
        className="flex h-[86vh] w-[94vw] max-w-6xl flex-col overflow-hidden p-0"
        bottomStickOnMobile={false}
      >
        <div className="flex items-center gap-4 border-b px-5 py-3 pr-14">
          <DialogTitle className="shrink-0">開発ツール</DialogTitle>
          <span
            className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
            title={state?.project}
          >
            {state?.project}
          </span>
          <Button
            variant="outline"
            onClick={() =>
              void api()
                .send({ type: "project" })
                .then((detail) => {
                  setDraft({});
                  setState(detail);
                  window.dispatchEvent(new CustomEvent("th2:state", { detail }));
                })
                .catch((e) => setError(String(e)))
            }
          >
            <Folder />
            開く
          </Button>
        </div>
        {error && (
          <p className="px-4 text-destructive" role="alert">
            {error}
          </p>
        )}
        <div className="flex min-h-0 flex-1">
          <nav className="flex w-44 shrink-0 flex-col gap-1 overflow-auto border-r bg-muted/30 p-2">
            {pages.map(([id, title, Icon]) => (
              <Button
                key={id}
                variant={page === id ? "secondary" : "ghost-muted"}
                className="justify-start"
                aria-pressed={page === id}
                onClick={() => {
                  setPage(id);
                  setError("");
                }}
              >
                <Icon />
                {title}
              </Button>
            ))}
          </nav>
          <main className="min-w-0 flex-1 overflow-auto p-5 text-sm">
            {state && (
              <Tools key={state.project} {...{ page, setPage, state, draft, show, setError }} />
            )}
          </main>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

function Tools({
  page,
  setPage,
  state,
  draft,
  show,
  setError,
}: {
  page: Page;
  setPage: (page: Page) => void;
  state: State;
  draft: Transfer;
  show: boolean;
  setError: (error: string) => void;
}) {
  const root = state.project;
  const [jobs, setJobs] = useState<WorkJob[]>([]);
  const [jobId, setJobId] = useState("");
  const [stdin, setStdin] = useState("");
  const [text, setText] = useState("");
  const [images, setImages] = useState<File[]>([]);
  const [agent, setAgent] = useState("codex");
  const [model, setModel] = useState("");
  const routeKey = "th2code.development:" + root;
  const [route, setRoute] = useState(() => sessionStorage.getItem(routeKey) === "on");
  const [include, setInclude] = useState(true);
  const [shell, setShell] = useState("");
  const [gitArg, setGitArg] = useState("");
  const [path, setPath] = useState("");
  const [contents, setContents] = useState("");
  const [original, setOriginal] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const [folder, setFolder] = useState("");
  const [skill, setSkill] = useState("");
  const [search, setSearch] = useState("");
  const [url, setUrl] = useState("http://127.0.0.1:3000");
  useEffect(() => {
    if (page !== "files" || !root) return;
    let active = true;
    void work(root, { op: "browse", value: "" })
      .then((r) => {
        if (active) {
          setFiles(r.files ?? []);
          setFolder("");
          setQuery("");
        }
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [page, root, setError]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [mcp, setMcp] = useState("{}");
  const [useMcp, setUseMcp] = useState(false);
  const [tool, setTool] = useState("");
  const [acp, setAcp] = useState('["opencode","acp"]');
  const [flow, setFlow] = useState("");
  const flowKey = "th2code.tasks.v1:" + root;
  const [flows, setFlows] = useState<[string, string][]>(() =>
    JSON.parse(localStorage.getItem(flowKey) ?? "[]"),
  );
  const [title, setTitle] = useState("");
  const [answer, setAnswer] = useState("");
  const job = jobs.find((row) => row.id === jobId) ?? jobs[0];
  const rawOutput = job?.output;
  const output = useMemo(() => {
    if (!rawOutput) return "";
    // Apply terminal cursor motion before removing styling. Preserve the full job history limit.
    return terminalOutputPlainText(normalizeTerminalOutput(rawOutput, 256000).text);
  }, [rawOutput]);
  const serial = useRef(0);
  useEffect(() => {
    if (!show || !root) return;
    let dead = false;
    let timer: number;
    async function sync() {
      try {
        const result = await work(root, { op: "jobs" });
        if (!dead) setJobs(result.jobs ?? []);
      } catch (e) {
        if (!dead) setError(String(e));
      }
      if (!dead) timer = window.setTimeout(sync, page === "history" || !job?.running ? 1700 : 450);
    }
    void sync();
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [root, show, page, job?.running, setError]);
  useEffect(() => {
    if (!draft.project || draft.project !== root) return;
    setText(draft.text ?? "");
    setImages(draft.files ?? []);
    setModel(draft.model ?? "");
    const name =
      draft.provider === "claude-code"
        ? "claude"
        : draft.provider === "antigravity"
          ? "agy"
          : draft.provider;
    if (name && providers.includes(name)) setAgent(name);
    else setError("使用する接続先を選んでください");
  }, [draft, root, setError]);
  function task(action: () => Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(true);
    setNote("");
    void action()
      .catch((err) => setError(String(err)))
      .finally(() => setBusy(false));
  }
  async function run(steps: Step[]) {
    const launched = await work(root, { op: "run", steps });
    setJobId(launched.id ?? "");
    setJobs((await work(root, { op: "jobs" })).jobs ?? []);
  }
  async function browse(dir: string) {
    const next = ++serial.current;
    const list = await work(root, { op: "browse", value: dir });
    if (next === serial.current) {
      setFiles(list.files ?? []);
      setFolder(dir);
      setQuery("");
    }
  }
  async function load(file: string) {
    const value = (await work(root, { op: "read", value: file })).text ?? "";
    setPath(file);
    setOriginal(value);
    setContents(value);
  }
  const add = (value: string) => {
    setText((old) => [old, value].filter(Boolean).join("\n\n"));
    setPage("agent");
  };
  const saveFlows = (rows: [string, string][]) => {
    localStorage.setItem(flowKey, JSON.stringify(rows));
    setFlows(rows);
  };
  const startAgent = async () => {
    if (!text.trim() && !images.length) throw Error("依頼文を入力してください");
    if (
      (agent === "gemini-api" || agent === "gemini-secondary") &&
      !state.models[agent]?.includes(model)
    )
      throw Error("Providers で接続確認後にモデルを選択してください");
    const data = await media(images);
    const instructions = include
      ? (await work(root, { op: "instructions", value: path })).text
      : "";
    const expanded = text.includes("$") ? await expandSkills(root, text) : "";
    const input = [instructions, answer, expanded, ...data.documents, text]
      .filter(Boolean)
      .join("\n\n");
    const options = {
      model,
      images: data.images,
      input,
      ...(useMcp ? { servers: JSON.parse(mcp) } : {}),
    };
    if (agent === "acp" || acpPresets[agent]) {
      const [command, ...args] = acpPresets[agent] ?? JSON.parse(acp);
      await run([{ kind: "acp", command, args, ...options }]);
    } else await run([{ kind: "agent", command: agent, ...options }]);
    setImages((latest) => (latest === images ? [] : latest));
    setText((latest) => (latest === text ? "" : latest));
    setAnswer((latest) => (latest === answer ? "" : latest));
  };
  if (page === "keys") return <KeyEditor />;
  if (!root) return <p>「開く」から作業するフォルダーを選択してください。</p>;
  const lines =
    page !== "history"
      ? []
      : state.sessions
          .filter((s) => s.project === root)
          .map((s) =>
            [s.task, ...state.events.filter((e) => e.sessionId === s.id).map((e) => e.text)].join(
              "\n",
            ),
          );
  const jobsPanel = (
    <section className="mt-4 space-y-2 border-t pt-3">
      <div className={line}>
        <b>実行結果</b>
        <select
          aria-label="ジョブ"
          className={choice + " max-w-xs"}
          value={job?.id ?? ""}
          onChange={(e) => setJobId(e.target.value)}
        >
          {jobs.map((j, i) => (
            <option key={j.id} value={j.id}>
              {jobs.length - i} · {j.title}
            </option>
          ))}
        </select>
        {job?.running ? (
          <Button
            variant="outline"
            onClick={() =>
              task(async () => {
                await work(root, { op: "stop", id: job.id });
              })
            }
          >
            <Square />
            停止
          </Button>
        ) : (
          job && <span>exit {job.code}</span>
        )}
        {output && (
          <Button
            variant="outline"
            onClick={() => {
              setAnswer("参考資料（前の出力）\n" + output);
              setPage("agent");
            }}
          >
            追加質問
          </Button>
        )}
      </div>
      {job && (
        <pre className={pre} aria-label="出力">
          {output || "…"}
        </pre>
      )}
      {job?.running && (
        <div className={line}>
          <Input
            placeholder="実行中のシェルに入力"
            value={stdin}
            onChange={(e) => setStdin(e.target.value)}
          />
          <Button
            onClick={() =>
              task(async () => {
                await work(root, { op: "input", id: job.id, text: stdin });
                setStdin("");
              })
            }
          >
            入力
          </Button>
        </div>
      )}
    </section>
  );
  return (
    <div className="space-y-3">
      <div className={line}>
        <h2 className="font-semibold">{pages.find((p) => p[0] === page)?.[1]}</h2>
        {busy && <span>確認中…</span>}
        <span role="status">{note}</span>
      </div>
      {page === "agent" && (
        <>
          <div className={line}>
            <select
              aria-label="プロバイダー"
              className={choice}
              value={agent}
              onChange={(e) => {
                setAgent(e.target.value);
                setModel("");
              }}
            >
              {providers.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
            <Input
              className="max-w-xs"
              list="th2-models"
              placeholder="モデル（空欄は CLI 既定）"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
            <datalist id="th2-models">
              {state.models[
                (agent === "claude"
                  ? "claude-code"
                  : agent === "agy"
                    ? "antigravity"
                    : agent) as keyof State["models"]
              ]?.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </datalist>
          </div>
          <p className={subtle}>
            選択した CLI・API に依頼します。CLI はファイル変更や外部通信が可能です。親子
            AI・Decision 2・合計予算は通常チャットで利用できます。
          </p>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={route}
              onChange={(e) => {
                sessionStorage.setItem(routeKey, e.target.checked ? "on" : "off");
                setRoute(e.target.checked);
              }}
            />
            このプロジェクトの通常入力欄から開発チャットに下書きを渡す（今回の起動中）
          </label>
          {answer && (
            <details>
              <summary>引き継ぐ出力</summary>
              <pre className={pre}>{answer}</pre>
              <Button onClick={() => setAnswer("")}>外す</Button>
            </details>
          )}
          <Textarea
            className="min-h-36"
            placeholder="変更したい内容を入力。$スキル名 も利用できます"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className={line}>
            <label>
              <input
                type="checkbox"
                checked={include}
                onChange={(e) => setInclude(e.target.checked)}
              />{" "}
              AGENTS.md を含める
            </label>
            <Button variant="outline" onClick={() => setPage("skills")}>
              スキル
            </Button>
            <Button variant="outline" onClick={() => setPage("tools")}>
              MCP・ACP
            </Button>
            <Button variant="outline" onClick={() => setPage("files")}>
              ファイル
            </Button>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 hover:bg-muted">
            <FileCode /> 添付を追加
            <input
              className="sr-only"
              type="file"
              multiple
              aria-label="ファイルを添付"
              onChange={(e) => {
                setImages([...images, ...Array.from(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
          </label>
          <span className={subtle}>　画像・UTF-8 文書　合計 8 MiB まで</span>
          {images.map((f, i) => (
            <Button
              variant="outline"
              key={i}
              onClick={() => setImages(images.filter((_, k) => k !== i))}
            >
              {f.name} ×
            </Button>
          ))}
          <div>
            <Button disabled={busy} onClick={() => task(startAgent)}>
              <Play />
              確認して実行
            </Button>
          </div>
        </>
      )}
      {page === "files" && (
        <>
          <div className={line}>
            <Button variant="outline" onClick={() => task(() => browse(""))}>
              ルート
            </Button>
            {folder && (
              <Button
                variant="outline"
                onClick={() => task(() => browse(folder.split("/").slice(0, -1).join("/")))}
              >
                ↑ {folder}
              </Button>
            )}
            <Input
              className="max-w-xs"
              placeholder="名前・本文を検索"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Button
              disabled={!query}
              onClick={() =>
                task(async () =>
                  setFiles((await work(root, { op: "search", value: query })).files ?? []),
                )
              }
            >
              検索
            </Button>
          </div>
          <div className="grid max-h-48 grid-cols-2 overflow-auto">
            {files.map((f) => (
              <Button
                key={f}
                title={f}
                variant="ghost-muted"
                className="justify-start"
                disabled={!f.endsWith("/") && contents !== (original ?? "")}
                onClick={() => task(() => (f.endsWith("/") ? browse(f.slice(0, -1)) : load(f)))}
              >
                {f.endsWith("/") ? <Folder /> : <FileCode />}
                <span className="truncate">{f}</span>
              </Button>
            ))}
          </div>
          <Input
            font="mono"
            placeholder="プロジェクトからの相対パス"
            value={path}
            onChange={(e) => {
              setPath(e.target.value);
              setOriginal(null);
            }}
          />
          <Textarea
            spellCheck={false}
            className="min-h-48 font-mono text-xs"
            aria-label="ファイル本文"
            value={contents}
            onChange={(e) => setContents(e.target.value)}
          />
          <div className={line}>
            <Button
              disabled={!path || busy}
              onClick={() =>
                task(async () => {
                  await work(root, {
                    op: "write",
                    value: path,
                    text: contents,
                    previous: original,
                  });
                  setOriginal(contents);
                  setNote("保存しました");
                  await browse(folder);
                })
              }
            >
              {original === null ? "新規作成" : "保存"}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setPath("");
                setContents("");
                setOriginal(null);
              }}
            >
              クリア
            </Button>
            <Button variant="outline" disabled={!path} onClick={() => task(() => load(path))}>
              読込
            </Button>
            <Button
              variant="outline"
              disabled={original === null}
              onClick={() =>
                task(async () => {
                  await work(root, { op: "delete", value: path });
                  setOriginal(null);
                  setContents("");
                  await browse(folder);
                })
              }
            >
              削除
            </Button>
            <Button
              variant="outline"
              onClick={() =>
                task(async () => {
                  const file = (await work(root, { op: "undo", value: "" })).text;
                  setNote("元に戻しました　" + file);
                  setContents("");
                  setOriginal(null);
                  setPath("");
                  await browse(folder);
                })
              }
            >
              元に戻す
            </Button>
            <Button
              variant="outline"
              disabled={!contents}
              onClick={() => add(path + "\n" + contents)}
            >
              チャットへ
            </Button>
          </div>
        </>
      )}
      {page === "skills" && (
        <>
          <Button
            variant="outline"
            onClick={() =>
              task(async () => {
                await work(root, { op: "skills" });
                const detail = await api().send({ type: "state" });
                window.dispatchEvent(new CustomEvent("th2:state", { detail }));
              })
            }
          >
            再検出
          </Button>
          <p className={subtle}>
            プロジェクトとホームの .agents / .claude / .codex / .gemini 配下の skills を確認します。
          </p>
          {state.localSkills?.map((s) => (
            <div key={s.path} className="border-b pb-2">
              <Button
                variant="ghost-muted"
                title={s.path}
                onClick={() => task(async () => setSkill(await readSkill(root, s.path)))}
              >
                <BookOpen />
                {s.name}
                <ChevronRight />
              </Button>
              <p className={subtle}>{s.description}</p>
            </div>
          ))}
          {skill && (
            <>
              <pre className={pre}>{skill}</pre>
              <Button onClick={() => add(skill)}>本文を挿入</Button>
            </>
          )}
        </>
      )}
      {page === "terminal" && (
        <>
          <Textarea
            className={field}
            value={shell}
            spellCheck={false}
            placeholder="シェルコマンドまたはテストを入力"
            onChange={(e) => setShell(e.target.value)}
          />
          <Button
            disabled={busy || !shell.trim()}
            onClick={() => task(() => run([{ kind: "shell", command: shell }]))}
          >
            <Play />
            実行
          </Button>
        </>
      )}
      {page === "git" && (
        <>
          <Input
            placeholder="対象パス・ブランチ名・コミット文・コミット ID"
            value={gitArg}
            onChange={(e) => setGitArg(e.target.value)}
          />
          <div className={line}>
            {Object.entries(gitOps).map(([label, parts]) => (
              <Button
                variant="outline"
                key={label}
                disabled={
                  busy || (parts.includes("$") && (!gitArg.trim() || gitArg.trim().startsWith("-")))
                }
                onClick={() =>
                  task(() =>
                    run([
                      {
                        kind: "git",
                        command: parts[0]!,
                        args: parts
                          .slice(1)
                          .map((x) =>
                            x === "$"
                              ? label === "新規ブランチ"
                                ? sanitizeNewRefName(gitArg)
                                : gitArg
                              : x,
                          ),
                      },
                    ]),
                  )
                }
              >
                {label}
              </Button>
            ))}
          </div>
          <p className={subtle}>
            変更を退避すると、未追跡ファイルを含む作業ツリーを Git
            に保存し、作業前の状態に戻します。追加した作業ツリーは「開く」で選択できます。
          </p>
        </>
      )}
      {page === "tools" && (
        <>
          <p>ローカル MCP サーバー</p>
          <p className={subtle}>
            例　{JSON.stringify({ docs: { command: "docs-mcp", args: [] } })}
            　秘密値は入力しないでください。
          </p>
          <Textarea
            className={field}
            aria-label="MCP 設定"
            value={mcp}
            onChange={(e) => setMcp(e.target.value)}
          />
          <label>
            <input type="checkbox" checked={useMcp} onChange={(e) => setUseMcp(e.target.checked)} />{" "}
            開発チャットに追加する
          </label>
          <Input
            placeholder='空欄で一覧、実行は {"name":"...","arguments":{}}'
            value={tool}
            onChange={(e) => setTool(e.target.value)}
          />
          <Button
            onClick={() =>
              task(async () => {
                const entries = Object.values(JSON.parse(mcp) as NonNullable<Step["servers"]>);
                if (entries.length !== 1) throw Error("テストするサーバーを1件指定してください");
                await run([
                  {
                    kind: "mcp",
                    command: entries[0]!.command,
                    args: entries[0]!.args,
                    input: tool,
                  },
                ]);
              })
            }
          >
            {tool ? "ツール実行" : "ツール一覧"}
          </Button>
          <p>ACP エージェントの起動コマンド（JSON 配列）</p>
          <Input value={acp} font="mono" onChange={(e) => setAcp(e.target.value)} />
          <Button
            variant="outline"
            onClick={() => {
              setAgent("acp");
              setModel("");
              setPage("agent");
            }}
          >
            ACP で依頼
          </Button>
        </>
      )}
      {page === "workflow" && (
        <>
          <Input value={title} placeholder="名前" onChange={(e) => setTitle(e.target.value)} />
          <p className={subtle}>
            1行に1ステップ。シェルコマンドか、@codex 依頼文
            の形式で入力します。途中で失敗すると後続を停止します。保存する内容に秘密値を含めないでください。
          </p>
          <Textarea
            className={field}
            placeholder={"npm run build\nnpm test"}
            value={flow}
            onChange={(e) => setFlow(e.target.value)}
          />
          <div className={line}>
            <Button
              disabled={!flow.trim() || busy}
              onClick={() =>
                task(() =>
                  run(
                    flow
                      .split("\n")
                      .filter((s) => s.trim())
                      .map((command): Step => {
                        const m = /^@(codex|claude|opencode|pi|gemini|cursor)\s+(.+)$/.exec(
                          command,
                        );
                        return m
                          ? { kind: "agent", command: m[1]!, input: m[2]! }
                          : { kind: "shell", command };
                      }),
                  ),
                )
              }
            >
              順に実行
            </Button>
            <Button
              variant="outline"
              disabled={!title || !flow}
              onClick={() =>
                saveFlows([...flows.filter(([name]) => name !== title), [title, flow]])
              }
            >
              端末に保存
            </Button>
          </div>
          {flows.map(([name, body]) => (
            <div key={name} className={line}>
              <Button
                variant="outline"
                onClick={() => {
                  setTitle(name);
                  setFlow(body);
                }}
              >
                {name}
              </Button>
              <Button
                variant="ghost-muted"
                onClick={() => saveFlows(flows.filter(([n]) => n !== name))}
              >
                削除
              </Button>
            </div>
          ))}
        </>
      )}
      {page === "browser" && (
        <>
          <p className={subtle}>
            開発サーバーをターミナルで起動してから URL
            を入力します。プレビューは独立したウィンドウで開き、同じ接続先だけに通信できます。
          </p>
          <Input value={url} onChange={(e) => setUrl(e.target.value)} />
          <Button
            onClick={() =>
              task(async () => {
                await work(root, { op: "browser", value: url });
              })
            }
          >
            プレビュー
          </Button>
        </>
      )}
      {page === "history" && (
        <>
          <Input
            type="search"
            placeholder="このプロジェクトの会話と実行結果を検索"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {[...jobs.map((j) => j.title + "\n" + j.output), ...lines].map((row, i) => {
            const lengths: number[] = [];
            const first = search ? findThreadSearchOccurrences(row, search, lengths)[0] : 0;
            if (first === undefined) return null;
            const end = first + (lengths[0] ?? 0);
            return (
              <details key={i} className="border-b py-2">
                <summary className="cursor-pointer whitespace-pre-wrap break-all">
                  {row.slice(Math.max(0, first - 70), first)}
                  <mark>{row.slice(first, end)}</mark>
                  {row.slice(end, end + 100)}
                </summary>
                <pre className={pre}>{row}</pre>
                <Button onClick={() => add(row)}>チャットへ</Button>
              </details>
            );
          })}
        </>
      )}
      {jobs.length > 0 &&
        ["agent", "terminal", "git", "tools", "workflow"].includes(page) &&
        jobsPanel}
    </div>
  );
}

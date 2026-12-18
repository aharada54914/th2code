import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import {
  Engine,
  assertRoute,
  secondaryKeyAvailable,
  context,
  command,
  cleanup,
  guardExternal,
  hostKey,
} from "./engine.ts";
import { Voice } from "./voice.ts";
import { Desktop } from "./desktop.ts";
import { triage, loadMedia, autoRoute, failureRates } from "./triage.ts";
import { readQuotas } from "./quota.ts";
import { Store } from "./store.ts";
import { Forge, forgeExecutable, needsNode } from "./forge.ts";
import { AgySignInRequiredError } from "../adapters/agy.ts";
import { agyRunnable } from "../adapters/agy-profile.ts";
import { registry } from "./providers.ts";
import type { State, Connection } from "../contract.ts";
declare const TEST_PROJECT: string;
function probeError(err: unknown) {
  try {
    const message = String(err);
    guardExternal(message);
    return message.slice(0, 220);
  } catch {
    return "接続失敗・設定を確認";
  }
}
// Native errors can include absolute paths. Keep their messages and causes out of IPC.
function decisionError(error: unknown, stopped: boolean) {
  if (stopped) return Error("判定を停止しました");
  if (error instanceof Error && "code" in error) return Error("添付読込または判定に失敗しました");
  return error;
}
const agyRequirement = "Antigravity の実行は macOS と Windows x64 に対応しています。";

type Dialogs = {
  pick: (folder: boolean, title?: string) => Promise<string | undefined>;
  media: (title: string) => Promise<string[]>;
  confirm: (title: string, detail: string) => Promise<boolean>;
};

export function createHost(profile: string, { pick, media, confirm }: Dialogs) {
  // Store marks unfinished runs interrupted on open. Acquire the profile first.
  // A separate SQLite connection leaves sessions.db readable to other tools.
  const lock = new NodeSqlite.DatabaseSync(NodePath.join(profile, "sessions.lock"));
  let db: Store;
  try {
    lock.exec("BEGIN IMMEDIATE");
    db = new Store(NodePath.join(profile, "sessions.db"));
  } catch (error) {
    lock.close();
    throw error;
  }
  const voice = new Voice();
  const engine = new Engine(db, registry, 60000, (t) => supportedEfforts(t));
  if (TEST_PROJECT) db.selectProject(TEST_PROJECT, true);
  let project = TEST_PROJECT || db.projects()[0] || "",
    forge = "無効",
    forgePath = "",
    forgeNode = "",
    epoch = 0;
  const harness = new Forge();
  const desktop = new Desktop();
  let decision = "",
    routing: State["routing"],
    judging: AbortController | undefined;
  // 新しい順の成功・失敗だけを読み、接続・モデル別の直近失敗率に使う。
  const recentFailures = () =>
    failureRates(
      db.db
        .prepare(
          "SELECT sessions.members AS members, runs.agent AS agent, runs.status AS status FROM runs JOIN sessions ON sessions.id = runs.sessionId WHERE runs.status IN ('succeeded','failed') ORDER BY runs.rowid DESC LIMIT 400",
        )
        .all() as { members: unknown; agent: unknown; status: unknown }[],
    );
  const models: State["models"] = {
    codex: [],
    "claude-code": [],
    "gemini-api": [],
    antigravity: [],
  };
  const health: State["health"] = {
    codex: "未確認",
    "claude-code": "未確認",
    "gemini-api": "未確認",
    antigravity: "未確認",
  };
  const efforts: NonNullable<State["efforts"]> = {};
  const supportedEfforts = (t: { connectionId: string; modelId: string }) =>
    efforts[t.connectionId as Connection]?.[t.modelId] ?? [];
  if (secondaryKeyAvailable()) {
    models["gemini-secondary"] = [];
    health["gemini-secondary"] = "未確認";
  }
  const probes = new Map<Connection, AbortController>();
  const state = (): State => ({
    sessions: db
      .sessions()
      .map((s) =>
        engine.active.has(s.id) &&
        ["succeeded", "failed", "cancelled", "interrupted"].includes(s.status)
          ? { ...s, status: "running" }
          : s,
      ),
    events: db.events(),
    retries: [...engine.retries.values()].map((p) => p.card),
    asks: [...engine.pending.values()].map((p) => p.card),
    models,
    efforts,
    health,
    agyRunnable,
    project,
    projects: db.projects(),
    forge,
    decision,
    routing,
    desktopOptIn: desktop.optIn,
    desktop: desktop.status,
    desktopReport: desktop.report,
    desktopActions: desktop.actions,
  });
  async function dispatch(raw: unknown, action?: string | null, wav?: Uint8Array) {
    if (raw === null) {
      if (action === "startVoice") return voice.start();
      if (action === "cancelVoice") return voice.stop();
      if (action === "transcribe" && wav instanceof Uint8Array) return voice.finish(wav);
    }
    const cmd = command.parse(raw);
    const pool = cmd.type === "start" ? cmd.decision?.auto : undefined;
    switch (cmd.type) {
      case "setDesktopOptIn":
        desktop.setOptIn(cmd.source, cmd.enabled);
        break;
      case "observeDesktop":
      case "desktop": {
        if (cmd.type === "observeDesktop") {
          await desktop.selectEnabled(cmd.source, () => pick(false));
        } else {
          guardExternal(cmd.task);
          await desktop.selectEnabled(
            "localdive",
            () => pick(false),
            cmd,
            (path) => confirm("実際に PC を操作します", cmd.task + "\n" + path),
          );
        }
        break;
      }
      case "stopDesktop":
        desktop.stop();
        break;
      case "stopDecision":
        judging?.abort();
        break;
      case "project":
      case "selectProject": {
        const path = cmd.type === "project" ? await pick(true) : cmd.path;
        if (!path) return { ...state(), projectCancelled: true };
        if (path === project) break;
        db.selectProject(path, cmd.type === "project");
        judging?.abort();
        decision = "";
        routing = undefined;
        epoch++;
        harness.disconnect();
        project = path;
        forgePath = forgeNode = "";
        forge = "無効";
        break;
      }
      case "forge": {
        const token = ++epoch;
        harness.disconnect();
        forge = "無効";
        if (!cmd.enabled) forgePath = forgeNode = "";
        if (cmd.enabled && project) {
          try {
            const path =
              forgePath || (await pick(false, "信頼する Forge CLI または bin/forge.mjs を選択"));
            if (!path || token !== epoch) break;
            const cli = forgeExecutable(path);
            const node = needsNode(cli)
              ? forgeNode || (await pick(false, "信頼する外部 Node.js（node / node.exe）を選択"))
              : "";
            if (token !== epoch || (needsNode(cli) && !node)) break;
            forgePath = cli;
            forgeNode = node ?? "";
            forge = "取得中";
            const out = await harness.read(project, cli, forgeNode);
            if (token === epoch) forge = out;
          } catch (e) {
            if (token === epoch) forge = "取得失敗 " + String(e);
          }
        }
        break;
      }
      case "disconnect":
      case "probe": {
        judging?.abort();
        const p = cmd.provider;
        const id = cmd.connectionId ?? p;
        assertRoute(p, id);
        probes.get(id)?.abort();
        models[id] = [];
        delete efforts[id];
        health[id] = "未接続";
        if (cmd.type === "disconnect") {
          for (const s of db.sessions())
            if (s.members.some((m) => m.target.connectionId === id)) engine.stop(s.id);
          break;
        }
        health[id] = "取得中";
        const controller = new AbortController();
        probes.set(id, controller);
        const c = context(p, AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]), id);
        const reported = new Map<string, string[]>();
        c.reportEfforts = (model, list) => {
          if (typeof model === "string" && Array.isArray(list))
            reported.set(
              model,
              [...new Set(list)].filter((e) => typeof e === "string" && /^[a-z]{1,16}$/.test(e)),
            );
        };
        try {
          const list = await registry[p].models(c);
          c.signal.throwIfAborted();
          guardExternal(...list);
          const candidates = list.filter(
            (id) => typeof id === "string" && id.length > 0 && id.length < 180,
          );
          const table: Record<string, string[]> = {};
          for (const m of candidates) {
            const e = reported.get(m);
            if (e?.length) {
              guardExternal(...e);
              table[m] = e;
            }
          }
          models[id] = candidates;
          efforts[id] = table;
          health[id] = models[id].length
            ? p === "antigravity"
              ? agyRunnable
                ? "ACP 接続済み・公式 CLI の権限で実行"
                : "ACP 接続済み・候補のみ。" + agyRequirement
              : "候補取得済み・利用権未確認"
            : "候補なし";
        } catch (err) {
          if (!controller.signal.aborted)
            health[id] =
              p === "gemini-api"
                ? id === "gemini-secondary"
                  ? "第2接続のキーまたは接続を確認"
                  : "GEMINI_API_KEY または接続を確認"
                : p === "antigravity"
                  ? err instanceof AgySignInRequiredError
                    ? err.message
                    : "ACP 接続失敗・agy の導入とログインを確認"
                  : probeError(err);
        } finally {
          cleanup(c);
        }
        break;
      }
      case "retry":
        engine.decideRetry(cmd.id, cmd.retry);
        break;
      case "reply":
        engine.reply(cmd.id, cmd.option);
        break;
      case "stop":
        engine.stop(cmd.sessionId, cmd.agent);
        break;
      case "follow":
      case "start": {
        if (engine.active.size || judging) throw Error("実行中です");
        const old =
          cmd.type === "follow" ? db.sessions().find((s) => s.id === cmd.sessionId) : null;
        const team =
          cmd.type === "start"
            ? cmd.members
            : [{ ...old?.members[cmd.agent], role: "lead" as const }];
        if (cmd.type === "follow" && old?.project !== project)
          throw Error("プロジェクトが違います");
        if (!TEST_PROJECT && !agyRunnable && team.some((m) => m.target?.provider === "antigravity"))
          throw Error(agyRequirement);
        for (const m of team)
          if (!m.target || !models[m.target.connectionId as Connection]?.includes(m.target.modelId))
            throw Error("接続を確認しモデルを選択してください");
          else if (m.target.effort && !supportedEfforts(m.target).includes(m.target.effort))
            throw Error("このモデルでは指定した推論レベルへの対応を確認できません");
        if (!project && team.some((m) => m.paths?.length))
          throw Error("プロジェクトを選択してください");
        const task = cmd.type === "start" ? cmd.task : cmd.text;
        let extra: Awaited<ReturnType<typeof triage>> | undefined;
        routing = undefined;
        if (cmd.type === "start" && cmd.decision) {
          const opts = cmd.decision;
          const lead = cmd.members[0];
          const light = opts.light;
          const key = hostKey();
          if (!key) throw Error("Decision 2 には GEMINI_API_KEY が必要です");
          if (pool) {
            for (const t of pool) {
              assertRoute(t.provider, t.connectionId);
              if (
                (!agyRunnable && t.provider === "antigravity") ||
                !models[t.connectionId as Connection]?.includes(t.modelId)
              )
                throw Error("自動選択の候補に未確認のモデルがあります");
            }
            if (opts.media && !pool.some((t) => t.connectionId === "gemini-api"))
              throw Error("添付には Gemini 第1接続の候補を含めてください");
          }
          if (light) {
            assertRoute(light.provider, light.connectionId);
            if (
              (!agyRunnable && light.provider === "antigravity") ||
              !models[light.connectionId as Connection]?.includes(light.modelId)
            )
              throw Error("軽量モデルが利用できません");
          }
          if (
            opts.media &&
            !pool &&
            (lead.target.connectionId !== "gemini-api" ||
              (light && light.connectionId !== "gemini-api"))
          )
            throw Error("添付は Gemini 第1接続の親のみ対応しています");
          guardExternal(task, ...opts.documents);
          const controller = new AbortController();
          judging = controller;
          decision = "判定中";
          try {
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
            const paths = opts.media ? await media("Googleに送る添付を選択（合計8 MiBまで）") : [];
            signal.throwIfAborted();
            if (opts.media && !paths.length) throw Error("添付選択を取り消しました");
            const files = opts.media ? await loadMedia(paths) : [];
            guardExternal(...files.map((f) => Buffer.from(f.data, "base64")));
            let routed: Awaited<ReturnType<typeof autoRoute>> | undefined;
            if (pool) {
              routed = await autoRoute({
                key,
                task,
                team: cmd.members,
                pool,
                media: opts.media,
                signal,
                quotas: readQuotas,
                failures: recentFailures(),
                supported: supportedEfforts,
              });
              signal.throwIfAborted();
              const allowed = new Set(pool.map((t) => t.connectionId + "/" + t.modelId));
              for (const m of routed.team)
                if (!allowed.has(m.target.connectionId + "/" + m.target.modelId))
                  throw Error("自動選択された担当AIが候補に含まれていません");
            }
            const routedLead = routed?.team[0] ?? lead;
            // 自動振り分けなしの空判定は従来どおり triage が拒否する。
            extra =
              !pool || opts.documents.length || opts.media
                ? await triage(
                    key,
                    task,
                    routedLead,
                    { light, documents: opts.documents, media: opts.media },
                    files,
                    signal,
                    undefined,
                    supportedEfforts,
                  )
                : {
                    target: { ...routedLead.target },
                    media: [],
                    accepted: [],
                    summary: "",
                  };
            signal.throwIfAborted();
            const final = (routed?.team ?? cmd.members).map((m, i) =>
              i === 0 ? { ...m, target: extra!.target } : m,
            );
            // 非同期の判定・資料処理中に接続が更新され得るため、確定前に再確認する。
            for (const { target: t } of final)
              if (
                (!TEST_PROJECT && !agyRunnable && t.provider === "antigravity") ||
                !models[t.connectionId as Connection]?.includes(t.modelId) ||
                (t.effort && !supportedEfforts(t).includes(t.effort))
              )
                throw Error("判定中に選択モデルが利用できなくなりました");
            // すべての判定が成功した後にだけ配役を差し替える。パスと役割は保持する。
            cmd.members.splice(0, cmd.members.length, ...final);
            if (routed) routing = routed.report;
            decision = [routed?.summary, extra.summary].filter(Boolean).join(" ・ ");
          } catch (e) {
            decision = "判定中止・本実行なし";
            throw decisionError(e, controller.signal.aborted);
          } finally {
            judging = undefined;
          }
        } else decision = "";
        const before = engine.active.size;
        const result =
          cmd.type === "follow"
            ? engine.follow(project, cmd.sessionId, cmd.agent, cmd.text, cmd.budget)
            : engine.execute(
                project,
                task,
                team as import("../contract.ts").Member[],
                cmd.budget,
                extra && {
                  accepted: extra.accepted,
                  media: extra.media,
                  ...(pool ? { auto: pool } : {}),
                },
              );
        if (engine.active.size === before) await result;
        else result.catch(() => console.error("run interrupted"));
        break;
      }
    }
    return state();
  }
  function shutdown() {
    voice.stop();
    judging?.abort();
    const closing = desktop.shutdown();
    for (const id of engine.active.keys()) engine.stop(id);
    for (const a of probes.values()) a.abort();
    harness.disconnect();
    return closing;
  }
  function close() {
    db.db.close();
    lock.close();
  }
  return { dispatch, shutdown, close, allowAudio: () => voice.allowAudio() };
}

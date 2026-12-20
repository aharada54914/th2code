import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { triage } from "../host/triage.ts";
import type { Attachment, Decision, Member, Target } from "../contract.ts";

type Evaluate = NonNullable<Parameters<typeof triage>[6]>;
type Input = Parameters<Evaluate>[1];
type Call = { key: string; input: Input; signal: AbortSignal };

const KEY = "test-key";
const TASK = "README の誤字を直す";
const EPS = Number.EPSILON;

const codexLead: Target = {
  provider: "codex",
  connectionId: "codex",
  modelId: "gpt-heavy",
};
const codexLight: Target = {
  provider: "codex",
  connectionId: "codex",
  modelId: "gpt-light",
};
const geminiLead: Target = {
  provider: "gemini-api",
  connectionId: "gemini-api",
  modelId: "gemini-pro",
};
const geminiLight: Target = {
  provider: "gemini-api",
  connectionId: "gemini-api",
  modelId: "gemini-flash",
};

function member(target: Target): Member {
  return { role: "lead", target: { ...target }, paths: [], seconds: 60 };
}

function file(text: string, mimeType = "image/png"): Attachment {
  return { mimeType, data: Buffer.from(text).toString("base64") };
}

function scripted(values: unknown[]) {
  const calls: Call[] = [];
  const queue = [...values];
  const evaluate: Evaluate = async (key, input, signal) => {
    calls.push({ key, input, signal });
    if (!queue.length) throw Error("想定外の判定呼び出し");
    const value = queue.shift();
    if (value instanceof Error) throw value;
    return value as number;
  };
  return { calls, evaluate };
}

function run(
  options: Decision,
  evaluate: Evaluate,
  {
    lead = member(codexLead),
    files = [] as Attachment[],
    signal = new AbortController().signal,
    key = KEY,
    supported = OFFICIAL,
  }: {
    lead?: Member;
    files?: Attachment[];
    signal?: AbortSignal;
    key?: string;
    supported?: (t: Target) => readonly string[];
  } = {},
) {
  return triage(key, TASK, lead, options, files, signal, evaluate, supported);
}

/** 公式応答が low/high を提示した Codex・Claude 候補を模す。 */
const OFFICIAL = (t: Target) =>
  t.provider === "codex" || t.provider === "claude-code" ? ["low", "high"] : [];

describe("triage", () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;

  beforeEach(() => {
    fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      throw Error("ネットワークは無効です");
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    assert.equal(fetchCalls, 0, "ネットワークへアクセスしてはならない");
  });

  describe("難易度ルーティングの閾値", () => {
    test("0.5 ちょうどは高難度: lead を維持し effort=high", async () => {
      const { calls, evaluate } = scripted([0.5]);
      const result = await run({ light: codexLight, documents: [], media: false }, evaluate);
      assert.deepEqual(result.target, { ...codexLead, effort: "high" });
      assert.equal(
        result.summary,
        "難易度 0.50 ・ codex / gpt-heavy / high ・ 資料 0/0 ・ 添付 0/0",
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].key, KEY);
      assert.deepEqual(calls[0].input, {
        mode: "route",
        task: TASK,
        data: undefined,
        mime: undefined,
      });
    });

    test("0.5 未満は軽量: light へ切替え effort=low", async () => {
      const { evaluate } = scripted([0.5 - EPS]);
      const result = await run({ light: codexLight, documents: [], media: false }, evaluate);
      assert.deepEqual(result.target, { ...codexLight, effort: "low" });
    });

    test("境界値 0 と 1 は受理される", async () => {
      const low = await run(
        { light: codexLight, documents: [], media: false },
        scripted([0]).evaluate,
      );
      assert.deepEqual(low.target, { ...codexLight, effort: "low" });
      assert.match(low.summary, /^難易度 0\.00 /);
      const high = await run(
        { light: codexLight, documents: [], media: false },
        scripted([1]).evaluate,
      );
      assert.deepEqual(high.target, { ...codexLead, effort: "high" });
      assert.match(high.summary, /^難易度 1\.00 /);
    });

    test("claude-code の light でも effort=low が付く", async () => {
      const light: Target = {
        provider: "claude-code",
        connectionId: "claude-code",
        modelId: "haiku",
      };
      const result = await run({ light, documents: [], media: false }, scripted([0.1]).evaluate);
      assert.deepEqual(result.target, { ...light, effort: "low" });
    });

    test("既存の effort は判定結果で上書きされる", async () => {
      const lead = member({ ...codexLead, effort: "low" });
      const result = await run(
        { light: codexLight, documents: [], media: false },
        scripted([0.9]).evaluate,
        { lead },
      );
      assert.equal(result.target.effort, "high");
    });

    test("Gemini では effort を付けず公式既定のまま", async () => {
      const heavy = await run(
        { light: geminiLight, documents: [], media: false },
        scripted([0.9]).evaluate,
        {
          lead: member(geminiLead),
        },
      );
      assert.deepEqual(heavy.target, geminiLead);
      assert.equal("effort" in heavy.target, false);
      assert.match(heavy.summary, /gemini-api \/ gemini-pro \/ 公式既定/);

      const light = await run(
        { light: geminiLight, documents: [], media: false },
        scripted([0.2]).evaluate,
        {
          lead: member(geminiLead),
        },
      );
      assert.deepEqual(light.target, geminiLight);
    });

    test("light 未指定なら route 判定を呼ばず lead をそのまま使う", async () => {
      const { calls, evaluate } = scripted([0.9]);
      const result = await run({ documents: ["doc"], media: false }, evaluate);
      assert.deepEqual(result.target, codexLead);
      assert.deepEqual(
        calls.map((c) => c.input.mode),
        ["rag"],
      );
      assert.doesNotMatch(result.summary, /難易度/);
      assert.match(result.summary, /codex \/ gpt-heavy \/ 公式既定/);
    });

    test("入力の Member と light を変更しない", async () => {
      const lead = member(codexLead);
      const light = { ...codexLight };
      await run({ light, documents: [], media: false }, scripted([0.1]).evaluate, { lead });
      assert.deepEqual(lead.target, codexLead);
      assert.deepEqual(light, codexLight);
    });
  });

  describe("資料と添付の閾値", () => {
    test("資料は 0.7 以上のみ採用", async () => {
      const { calls, evaluate } = scripted([0.7, 0.7 - EPS, 1]);
      const result = await run({ documents: ["a", "b", "c"], media: false }, evaluate);
      assert.deepEqual(result.accepted, ["a", "c"]);
      assert.match(result.summary, /資料 2\/3/);
      assert.deepEqual(
        calls.map((c) => c.input),
        ["a", "b", "c"].map((data) => ({
          mode: "rag",
          task: TASK,
          data,
          mime: undefined,
        })),
      );
    });

    test("添付は 0.7 以上のみ採用し mime を渡す", async () => {
      const files = [file("one"), file("two", "application/pdf"), file("three", "audio/wav")];
      const { calls, evaluate } = scripted([0.7, 0.7 - EPS, 0.99]);
      const result = await run({ documents: [], media: true }, evaluate, {
        lead: member(geminiLead),
        files,
      });
      assert.deepEqual(result.media, [files[0], files[2]]);
      assert.match(result.summary, /添付 2\/3/);
      assert.deepEqual(
        calls.map((c) => c.input),
        files.map((f) => ({
          mode: "media",
          task: TASK,
          data: f.data,
          mime: f.mimeType,
        })),
      );
    });

    test("route → rag → media の順に判定する", async () => {
      const files = [file("img")];
      const { calls, evaluate } = scripted([0.2, 0.8, 0.3]);
      const result = await run({ light: geminiLight, documents: ["d"], media: true }, evaluate, {
        lead: member(geminiLead),
        files,
      });
      assert.deepEqual(
        calls.map((c) => c.input.mode),
        ["route", "rag", "media"],
      );
      assert.deepEqual(result.accepted, ["d"]);
      assert.deepEqual(result.media, []);
      assert.equal(
        result.summary,
        "難易度 0.20 ・ gemini-api / gemini-flash / 公式既定 ・ 資料 1/1 ・ 添付 0/1",
      );
    });
  });

  describe("不正な判定値", () => {
    for (const value of [
      NaN,
      Infinity,
      -Infinity,
      -EPS,
      1 + EPS,
      -0.01,
      1.01,
      "0.5",
      null,
      undefined,
    ]) {
      test(`route で ${String(value)} を拒否`, async () => {
        const { calls, evaluate } = scripted([value]);
        await assert.rejects(run({ light: codexLight, documents: ["d"], media: false }, evaluate), {
          message: "判定値が不正です",
        });
        assert.equal(calls.length, 1);
      });
    }

    test("rag の途中で不正値なら以降を判定しない", async () => {
      const { calls, evaluate } = scripted([0.9, NaN, 0.9]);
      await assert.rejects(run({ documents: ["a", "b", "c"], media: false }, evaluate), {
        message: "判定値が不正です",
      });
      assert.equal(calls.length, 2);
    });

    test("media で範囲外なら拒否", async () => {
      const { evaluate } = scripted([2]);
      await assert.rejects(
        run({ documents: [], media: true }, evaluate, {
          lead: member(geminiLead),
          files: [file("x")],
        }),
        { message: "判定値が不正です" },
      );
    });
  });

  describe("キャンセル", () => {
    test("開始前に中断済みなら判定を呼ばない", async () => {
      const controller = new AbortController();
      controller.abort();
      const { calls, evaluate } = scripted([0.9]);
      await assert.rejects(
        run({ light: codexLight, documents: [], media: false }, evaluate, {
          signal: controller.signal,
        }),
        {
          name: "AbortError",
        },
      );
      assert.equal(calls.length, 0);
    });

    test("中断理由をそのまま投げる", async () => {
      const controller = new AbortController();
      const reason = Error("利用者が停止");
      controller.abort(reason);
      await assert.rejects(
        run({ documents: ["d"], media: false }, scripted([0.9]).evaluate, {
          signal: controller.signal,
        }),
        (error) => error === reason,
      );
    });

    test("判定中に中断されたら正常値でも結果を捨てて停止", async () => {
      const controller = new AbortController();
      const calls: Call[] = [];
      const evaluate: Evaluate = async (key, input, signal) => {
        calls.push({ key, input, signal });
        controller.abort();
        return 0.9;
      };
      await assert.rejects(
        run({ light: codexLight, documents: ["a", "b"], media: false }, evaluate, {
          signal: controller.signal,
        }),
        { name: "AbortError" },
      );
      assert.equal(calls.length, 1);
    });

    test("同じ signal を判定へ渡し、判定側の中断拒否を伝播する", async () => {
      const controller = new AbortController();
      const calls: Call[] = [];
      const evaluate: Evaluate = (key, input, signal) => {
        calls.push({ key, input, signal });
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
      };
      const pending = run({ documents: ["a", "b"], media: false }, evaluate, {
        signal: controller.signal,
      });
      await new Promise((resolve) => setImmediate(resolve));
      controller.abort();
      await assert.rejects(pending, { name: "AbortError" });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].signal, controller.signal);
    });

    test("資料判定の後で中断されたら添付判定へ進まない", async () => {
      const controller = new AbortController();
      const calls: Call[] = [];
      const evaluate: Evaluate = async (key, input, signal) => {
        calls.push({ key, input, signal });
        if (input.mode === "rag") controller.abort();
        return 0.9;
      };
      await assert.rejects(
        run({ documents: ["d"], media: true }, evaluate, {
          lead: member(geminiLead),
          files: [file("x")],
          signal: controller.signal,
        }),
        { name: "AbortError" },
      );
      assert.deepEqual(
        calls.map((c) => c.input.mode),
        ["rag"],
      );
    });
  });

  describe("入力検証（判定を呼ばない）", () => {
    for (const key of ["", "   ", "\n\t"]) {
      test(`空のキー ${JSON.stringify(key)} を拒否`, async () => {
        const { calls, evaluate } = scripted([0.9]);
        await assert.rejects(
          run({ light: codexLight, documents: [], media: false }, evaluate, {
            key,
          }),
          {
            message: "Decision 2 には GEMINI_API_KEY が必要です",
          },
        );
        assert.equal(calls.length, 0);
      });
    }

    test("判定内容なしを拒否", async () => {
      const { calls, evaluate } = scripted([]);
      await assert.rejects(run({ documents: [], media: false }, evaluate), {
        message: "判定内容を選択してください",
      });
      assert.equal(calls.length, 0);
    });

    test("media 指定と添付の有無が食い違えば拒否", async () => {
      const { calls, evaluate } = scripted([]);
      await assert.rejects(
        run({ documents: [], media: true }, evaluate, {
          lead: member(geminiLead),
          files: [],
        }),
        {
          message: "添付を確認してください",
        },
      );
      await assert.rejects(
        run({ documents: ["d"], media: false }, evaluate, {
          lead: member(geminiLead),
          files: [file("x")],
        }),
        { message: "添付を確認してください" },
      );
      assert.equal(calls.length, 0);
    });
  });

  describe("Gemini 以外での添付", () => {
    const nonGemini: [string, Target, Target | undefined][] = [
      ["codex の lead", codexLead, undefined],
      [
        "claude-code の lead",
        {
          provider: "claude-code",
          connectionId: "claude-code",
          modelId: "sonnet",
        },
        undefined,
      ],
      [
        "antigravity の lead",
        { provider: "antigravity", connectionId: "antigravity", modelId: "ag" },
        undefined,
      ],
      [
        "gemini-secondary 接続の lead",
        { ...geminiLead, connectionId: "gemini-secondary" },
        undefined,
      ],
      ["Gemini lead と codex の light", geminiLead, codexLight],
      [
        "Gemini lead と gemini-secondary の light",
        geminiLead,
        { ...geminiLight, connectionId: "gemini-secondary" },
      ],
    ];
    for (const [name, lead, light] of nonGemini) {
      test(`${name} を拒否`, async () => {
        const { calls, evaluate } = scripted([0.9, 0.9]);
        await assert.rejects(
          run({ light, documents: [], media: true }, evaluate, {
            lead: member(lead),
            files: [file("x")],
          }),
          { message: "添付には Gemini 第1接続を指定してください" },
        );
        assert.equal(calls.length, 0);
      });
    }

    test("添付なしなら Gemini 以外でも許可", async () => {
      const { evaluate } = scripted([0.9]);
      const result = await run({ light: codexLight, documents: [], media: false }, evaluate);
      assert.equal(result.target.connectionId, "codex");
    });
  });

  describe("フォールバックしない", () => {
    test("route 判定の失敗は再試行も既定値適用もせずそのまま失敗", async () => {
      const boom = Error("Decision 2 への接続または判定に失敗しました");
      const { calls, evaluate } = scripted([boom, 0.1, 0.1]);
      await assert.rejects(
        run({ light: codexLight, documents: ["d"], media: false }, evaluate),
        (error) => error === boom,
      );
      assert.equal(calls.length, 1);
    });

    test("rag 判定の失敗で部分結果を返さない", async () => {
      const boom = Error("失敗");
      const { calls, evaluate } = scripted([0.9, boom, 0.9]);
      await assert.rejects(
        run({ documents: ["a", "b", "c"], media: false }, evaluate),
        (error) => error === boom,
      );
      assert.equal(calls.length, 2);
    });

    test("media 判定の失敗で部分結果を返さない", async () => {
      const boom = Error("失敗");
      const { calls, evaluate } = scripted([0.2, 0.9, boom]);
      await assert.rejects(
        run({ light: geminiLight, documents: ["d"], media: true }, evaluate, {
          lead: member(geminiLead),
          files: [file("x"), file("y")],
        }),
        (error) => error === boom,
      );
      assert.deepEqual(
        calls.map((c) => c.input.mode),
        ["route", "rag", "media"],
      );
    });

    test("不正値でも閾値側へ丸めて続行しない", async () => {
      const { calls, evaluate } = scripted([-1]);
      await assert.rejects(run({ light: codexLight, documents: [], media: false }, evaluate), {
        message: "判定値が不正です",
      });
      assert.equal(calls.length, 1);
    });
  });
});

describe("公式に提示された effort だけを送る", () => {
  test("能力表を渡さない既定では effort を送らない", async () => {
    const result = await triage(
      KEY,
      TASK,
      member({ ...codexLead, effort: "high" }),
      { light: codexLight, documents: [], media: false },
      [],
      new AbortController().signal,
      scripted([0.1]).evaluate,
    );
    assert.deepEqual(result.target, codexLight);
    assert.equal("effort" in result.target, false);
    assert.match(result.summary, /codex \/ gpt-light \/ 公式既定（low 非対応）/);
  });

  test("軽量候補が low 非対応なら medium 等へ置換せず省略し明示", async () => {
    const asked: Target[] = [];
    const result = await run(
      { light: codexLight, documents: [], media: false },
      scripted([0.2]).evaluate,
      {
        supported: (t) => {
          asked.push({ ...t });
          return ["medium", "high"];
        },
      },
    );
    assert.deepEqual(result.target, codexLight);
    assert.equal("effort" in result.target, false);
    assert.deepEqual(asked, [codexLight]);
    assert.equal(
      result.summary,
      "難易度 0.20 ・ codex / gpt-light / 公式既定（low 非対応） ・ 資料 0/0 ・ 添付 0/0",
    );
  });

  test("上位モデルが high 非対応なら既存 effort も残さない", async () => {
    const lead = member({
      provider: "claude-code",
      connectionId: "claude-code",
      modelId: "opus",
      effort: "low",
    });
    const result = await run(
      { light: codexLight, documents: [], media: false },
      scripted([0.8]).evaluate,
      { lead, supported: (t) => (t.modelId === "opus" ? ["low"] : ["low", "high"]) },
    );
    assert.deepEqual(result.target, {
      provider: "claude-code",
      connectionId: "claude-code",
      modelId: "opus",
    });
    assert.match(result.summary, /opus \/ 公式既定（high 非対応）/);
  });

  test("能力は選ばれた側のモデルで照合する", async () => {
    const result = await run(
      { light: codexLight, documents: [], media: false },
      scripted([0.9]).evaluate,
      { supported: (t) => (t.modelId === "gpt-heavy" ? ["high"] : []) },
    );
    assert.deepEqual(result.target, { ...codexLead, effort: "high" });
  });

  test("Gemini には能力表が effort を返しても送らない", async () => {
    const result = await run(
      { light: geminiLight, documents: [], media: false },
      scripted([0.1]).evaluate,
      { lead: member(geminiLead), supported: () => ["low", "high"] },
    );
    assert.deepEqual(result.target, geminiLight);
  });

  test("light 未指定（オプトインなし）では能力照合も effort 付与もしない", async () => {
    let asked = 0;
    const result = await run({ documents: ["d"], media: false }, scripted([0.9]).evaluate, {
      supported: () => (asked++, ["low", "high"]),
    });
    assert.deepEqual(result.target, codexLead);
    assert.equal(asked, 0);
  });
});

test("switching to Gemini clears the previous provider effort", async () => {
  const { target } = await run(
    { light: geminiLight, documents: [], media: false },
    scripted([0.1]).evaluate,
    { lead: member({ ...codexLead, effort: "high" }) },
  );
  assert.deepEqual(target, geminiLight);
});

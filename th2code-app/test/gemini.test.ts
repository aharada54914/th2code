import assert from "node:assert/strict";
import test from "node:test";
import {
  createGeminiAdapter,
  gemini,
  type GeminiChunk,
  type GeminiClient,
  type GeminiGenerateRequest,
  type GeminiModelInfo,
} from "../adapters/gemini.ts";
import type { Context, Job, Provider, Role } from "../contract.ts";

let hasGenAiPackage = false;
try {
  await import("@google/genai");
  hasGenAiPackage = true;
} catch {
  hasGenAiPackage = false;
}

function makeJob(overrides: Partial<Job> = {}): Job {
  const role: Role = overrides.role ?? "implement";
  const provider: Provider = overrides.target?.provider ?? "gemini-api";
  return {
    sessionId: "sess-1",
    agentId: "agent-1",
    parentAgentId: "agent-0",
    runId: "run-1",
    attempt: 1,
    target: {
      provider,
      connectionId: overrides.target?.connectionId ?? "gemini-primary",
      modelId: overrides.target?.modelId ?? "gemini-3-pro-preview",
    },
    role,
    task: "Trim Unicode whitespace in normalizeLabel.",
    baseRevision: "ff992c605221f5977d22088f6be57f5ccbfb8492",
    workspaceId: "ws-1",
    scopeId: "scope-1",
    contextManifestId: "ctx-1",
    budgetId: "budget-1",
    ...overrides,
  };
}

type ContextHarness = {
  context: Context;
  emitted: string[];
  asks: Array<{ nativeId: string; text: string; options: string[] }>;
  tools: Array<{ name: string; args: unknown }>;
  controller: AbortController;
};

function makeContext(
  options: {
    key?: string;
    env?: NodeJS.ProcessEnv;
    onTool?: (name: string, args: unknown) => Promise<string> | string;
  } = {},
): ContextHarness {
  const controller = new AbortController();
  const emitted: string[] = [];
  const asks: Array<{ nativeId: string; text: string; options: string[] }> = [];
  const tools: Array<{ name: string; args: unknown }> = [];
  const context: Context = {
    cwd: "/tmp/th2code-fixture",
    env: options.env ?? {},
    signal: controller.signal,
    ...(options.key !== undefined ? { key: options.key } : {}),
    emit: (text: string) => {
      emitted.push(text);
    },
    ask: async (nativeId: string, text: string, askOptions: string[]) => {
      asks.push({ nativeId, text, options: askOptions });
      return askOptions[0] ?? "deny";
    },
    tool: async (name: string, args: unknown) => {
      tools.push({ name, args });
      if (options.onTool) {
        return await options.onTool(name, args);
      }
      return JSON.stringify({ ok: true, name });
    },
  };
  return { context, emitted, asks, tools, controller };
}

async function* streamFrom(
  chunks: GeminiChunk[],
  onChunk?: (index: number) => void,
): AsyncGenerator<GeminiChunk> {
  for (let i = 0; i < chunks.length; i += 1) {
    onChunk?.(i);
    yield chunks[i]!;
  }
}

test("c.key only rejects missing or blank keys even when env keys exist", async () => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevGoogle = process.env.GOOGLE_API_KEY;
  process.env.GEMINI_API_KEY = "env-gemini-secret";
  process.env.GOOGLE_API_KEY = "env-google-secret";

  let factoryCalls = 0;
  const adapter = createGeminiAdapter({
    clientFactory: () => {
      factoryCalls += 1;
      throw new Error("clientFactory should not be called without c.key");
    },
  });

  try {
    for (const badKey of [undefined, "", "   "]) {
      const { context } = makeContext({
        key: badKey,
        env: {
          GEMINI_API_KEY: "ctx-gemini-secret",
          GOOGLE_API_KEY: "ctx-google-secret",
        },
      });
      await assert.rejects(() => adapter.models(context), /context\.key/);
      await assert.rejects(() => adapter.run(makeJob(), context), /context\.key/);
    }
    assert.equal(factoryCalls, 0);
  } finally {
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    if (prevGoogle === undefined) delete process.env.GOOGLE_API_KEY;
    else process.env.GOOGLE_API_KEY = prevGoogle;
  }
});

test("redacts c.key from thrown upstream errors", async () => {
  const secret = "AIzaSyDummySecretValue999";
  const adapter = createGeminiAdapter({
    clientFactory: (apiKey) => ({
      listModels: async () => {
        throw new Error(`Upstream rejected key=${apiKey} at gateway`);
      },
      generateContentStream: async () => {
        throw new Error(`Stream failed for bearer ${apiKey}`);
      },
    }),
  });
  const { context } = makeContext({ key: secret });

  await assert.rejects(
    () => adapter.models(context),
    (err: unknown) => {
      assert(err instanceof Error);
      assert(!err.message.includes(secret));
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    },
  );

  await assert.rejects(
    () => adapter.run(makeJob(), context),
    (err: unknown) => {
      assert(err instanceof Error);
      assert(!err.message.includes(secret));
      assert.match(err.message, /\[REDACTED\]/);
      return true;
    },
  );
});

test("models filters to generateContent, strips models/ prefix, and avoids silent fallback", async () => {
  const keysSeen: string[] = [];
  const listed: GeminiModelInfo[] = [
    {
      name: "models/gemini-3-pro-preview",
      supportedActions: ["generateContent", "countTokens"],
    },
    { name: "models/text-embedding-004", supportedActions: ["embedContent"] },
    {
      name: "models/gemini-3-flash-preview",
      supportedGenerationMethods: ["generateContent"],
    },
    { name: "gemini-3-pro-preview", supportedActions: ["generateContent"] },
    {
      name: "models/imagen-3.0-generate-002",
      supportedGenerationMethods: ["predict"],
    },
  ];

  const adapter = createGeminiAdapter({
    clientFactory: (apiKey) => {
      keysSeen.push(apiKey);
      return {
        listModels: async () => listed,
        generateContentStream: async () => streamFrom([]),
      };
    },
  });

  const { context } = makeContext({
    key: "conn-key-1",
    env: { GEMINI_API_KEY: "wrong-env-key" },
  });
  const offered: Record<string, string[]> = {};
  context.reportEfforts = (model, levels) => {
    offered[model] = levels;
  };
  const models = await adapter.models(context);
  assert.deepEqual(offered, {
    "gemini-3-pro-preview": ["low", "high"],
    "gemini-3-flash-preview": ["minimal", "low", "medium", "high"],
  });
  assert.deepEqual(keysSeen, ["conn-key-1"]);
  assert.deepEqual(models, ["gemini-3-pro-preview", "gemini-3-flash-preview"]);

  const emptyAdapter = createGeminiAdapter({
    clientFactory: () => ({
      listModels: async () => [
        {
          name: "models/text-embedding-004",
          supportedActions: ["embedContent"],
        },
      ],
      generateContentStream: async () => streamFrom([]),
    }),
  });
  assert.deepEqual(await emptyAdapter.models(context), []);
});

test("validates target provider, modelId, and isolates same model across distinct connection keys", async () => {
  const observed: Array<{ apiKey: string; model: string }> = [];
  const adapter = createGeminiAdapter({
    clientFactory: (apiKey): GeminiClient => ({
      listModels: async () => [],
      generateContentStream: async (req) => {
        observed.push({ apiKey, model: req.model });
        return streamFrom([
          {
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [{ text: `ok:${req.model}` }],
                },
              },
            ],
          },
        ]);
      },
    }),
  });

  const h1 = makeContext({ key: "key-conn-a" });
  const h2 = makeContext({ key: "key-conn-b" });

  await assert.rejects(
    () =>
      adapter.run(
        makeJob({
          target: { provider: "codex", connectionId: "c1", modelId: "gpt-5" },
        }),
        h1.context,
      ),
    /Provider mismatch/,
  );
  await assert.rejects(
    () =>
      adapter.run(
        makeJob({
          target: {
            provider: "gemini-api",
            connectionId: "c1",
            modelId: "   ",
          },
        }),
        h1.context,
      ),
    /modelId is required/,
  );

  const outA = await adapter.run(
    makeJob({
      target: {
        provider: "gemini-api",
        connectionId: "conn-a",
        modelId: "gemini-3-pro-preview",
      },
    }),
    h1.context,
  );
  const outB = await adapter.run(
    makeJob({
      target: {
        provider: "gemini-api",
        connectionId: "conn-b",
        modelId: "gemini-3-pro-preview",
      },
    }),
    h2.context,
  );
  const outFlash = await adapter.run(
    makeJob({
      target: {
        provider: "gemini-api",
        connectionId: "conn-a",
        modelId: "gemini-3-flash-preview",
      },
    }),
    h1.context,
  );

  assert.equal(outA, "ok:gemini-3-pro-preview");
  assert.equal(outB, "ok:gemini-3-pro-preview");
  assert.equal(outFlash, "ok:gemini-3-flash-preview");
  assert.deepEqual(observed, [
    { apiKey: "key-conn-a", model: "gemini-3-pro-preview" },
    { apiKey: "key-conn-b", model: "gemini-3-pro-preview" },
    { apiKey: "key-conn-a", model: "gemini-3-flash-preview" },
  ]);
});

test("dispatches read/search/propose/test/delegate via c.tool, retains function ids and thoughtSignature, and excludes thought text", async () => {
  const requests: GeminiGenerateRequest[] = [];
  const turns: GeminiChunk[][] = [
    [
      {
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                {
                  text: "internal reasoning step",
                  thought: true,
                  thoughtSignature: "sig-thought-1",
                },
                { text: "Inspecting workspace. " },
                {
                  functionCall: {
                    id: "fc-read-1",
                    name: "read",
                    args: { path: "src/label.js", startLine: 1 },
                  },
                  thoughtSignature: "sig-call-1",
                },
                {
                  functionCall: {
                    id: "fc-search-2",
                    name: "search",
                    args: { query: "normalizeLabel" },
                  },
                  thoughtSignature: "sig-call-2",
                },
              ],
            },
          },
        ],
      },
    ],
    [
      {
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                {
                  functionCall: {
                    id: "fc-propose-3",
                    name: "propose",
                    args: {
                      path: "src/label.js",
                      content: "export const normalizeLabel = (s) => s.trim();\n",
                    },
                  },
                },
                {
                  functionCall: {
                    id: "fc-test-4",
                    name: "test",
                    args: { target: "test/label.test.js" },
                  },
                },
                {
                  functionCall: {
                    id: "fc-delegate-5",
                    name: "delegate",
                    args: { jobs: [1, 2] },
                  },
                },
              ],
            },
          },
        ],
      },
    ],
    [
      {
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ text: '{"files":{"src/label.js":"trimmed"},' }],
            },
          },
        ],
      },
      {
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ text: '"summary":"verified"}' }],
            },
            finishReason: "STOP",
          },
        ],
      },
    ],
  ];

  let callIndex = 0;
  const adapter = createGeminiAdapter({
    clientFactory: () => ({
      listModels: async () => [],
      generateContentStream: async (req) => {
        requests.push(req);
        const next = turns[callIndex];
        callIndex += 1;
        if (!next) throw new Error("Unexpected extra generateContentStream call");
        return streamFrom(next);
      },
    }),
  });

  const harness = makeContext({
    key: "secret-key-xyz",
    onTool: async (name, args) => `result:${name}:${JSON.stringify(args)}`,
  });

  const finalText = await adapter.run(
    makeJob({ parentAgentId: null, role: "lead" }),
    harness.context,
  );

  assert.equal(finalText, '{"files":{"src/label.js":"trimmed"},"summary":"verified"}');
  assert.deepEqual(harness.emitted, [
    "Inspecting workspace. ",
    '{"files":{"src/label.js":"trimmed"},',
    '"summary":"verified"}',
  ]);
  assert.equal(harness.asks.length, 0);

  const declaredTools = requests[0]?.tools[0]?.functionDeclarations ?? [];
  assert.deepEqual(
    declaredTools.map((d) => d.name),
    ["read", "search", "propose", "test", "delegate"],
  );
  for (const decl of declaredTools) {
    assert.equal(decl.parameters.type, "OBJECT");
    assert(Object.keys(decl.parameters.properties).length > 0);
  }

  assert.deepEqual(harness.tools, [
    { name: "read", args: { path: "src/label.js", startLine: 1 } },
    { name: "search", args: { query: "normalizeLabel" } },
    {
      name: "propose",
      args: {
        path: "src/label.js",
        content: "export const normalizeLabel = (s) => s.trim();\n",
      },
    },
    { name: "test", args: { target: "test/label.test.js" } },
    { name: "delegate", args: { jobs: [1, 2] } },
  ]);

  const thirdReqContents = requests[2]?.contents ?? [];
  assert.equal(thirdReqContents.length, 5);

  const firstModelTurn = thirdReqContents[1]!;
  assert.equal(firstModelTurn.role, "model");
  assert.equal(firstModelTurn.parts?.[0]?.thought, true);
  assert.equal(firstModelTurn.parts?.[0]?.thoughtSignature, "sig-thought-1");
  assert.equal(firstModelTurn.parts?.[2]?.functionCall?.id, "fc-read-1");
  assert.equal(firstModelTurn.parts?.[2]?.thoughtSignature, "sig-call-1");
  assert.equal(firstModelTurn.parts?.[3]?.functionCall?.id, "fc-search-2");
  assert.equal(firstModelTurn.parts?.[3]?.thoughtSignature, "sig-call-2");

  const firstToolTurn = thirdReqContents[2]!;
  assert.equal(firstToolTurn.role, "user");
  assert.deepEqual(firstToolTurn.parts, [
    {
      functionResponse: {
        id: "fc-read-1",
        name: "read",
        response: {
          output: 'result:read:{"path":"src/label.js","startLine":1}',
        },
      },
    },
    {
      functionResponse: {
        id: "fc-search-2",
        name: "search",
        response: { output: 'result:search:{"query":"normalizeLabel"}' },
      },
    },
  ]);

  const secondToolTurn = thirdReqContents[4]!;
  assert.deepEqual(
    secondToolTurn.parts?.map((p) => p.functionResponse?.id),
    ["fc-propose-3", "fc-test-4", "fc-delegate-5"],
  );
});

test("blocks unknown or shell tool calls without invoking c.tool and handles omitted functionCall.id", async () => {
  const requests: GeminiGenerateRequest[] = [];
  let turn = 0;
  const adapter = createGeminiAdapter({
    clientFactory: () => ({
      listModels: async () => [],
      generateContentStream: async (req) => {
        requests.push(req);
        turn += 1;
        if (turn === 1) {
          return streamFrom([
            {
              candidates: [
                {
                  content: {
                    role: "model",
                    parts: [
                      {
                        functionCall: {
                          id: "bad-1",
                          name: "bash",
                          args: { cmd: "rm -rf /" },
                        },
                      },
                      {
                        functionCall: {
                          name: "read",
                          args: { path: "README.md" },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ]);
        }
        return streamFrom([{ text: "done without shell" }]);
      },
    }),
  });

  const harness = makeContext({
    key: "k-valid",
    onTool: async (name) => `ok:${name}`,
  });

  const answer = await adapter.run(makeJob(), harness.context);
  assert.equal(answer, "done without shell");
  assert.deepEqual(harness.tools, [{ name: "read", args: { path: "README.md" } }]);

  const responseParts = requests[1]?.contents[2]?.parts ?? [];
  assert.deepEqual(responseParts[0], {
    functionResponse: {
      id: "bad-1",
      name: "bash",
      response: { error: "Unsupported tool (bash)" },
    },
  });
  assert.deepEqual(responseParts[1], {
    functionResponse: {
      name: "read",
      response: { output: "ok:read" },
    },
  });
  assert(!("id" in (responseParts[1]?.functionResponse ?? {})));
});

test("no retries on 429, auth failure, broken stream, tool error, abort, or turn budget exhaustion", async () => {
  for (const failure of ["429 Too Many Requests", "401 Unauthorized"]) {
    let calls = 0;
    const adapter = createGeminiAdapter({
      clientFactory: () => ({
        listModels: async () => [],
        generateContentStream: async () => {
          calls += 1;
          throw new Error(failure);
        },
      }),
    });
    const { context } = makeContext({ key: "k-1" });
    await assert.rejects(() => adapter.run(makeJob(), context), new RegExp(failure.slice(0, 3)));
    assert.equal(calls, 1);
  }

  let brokenCalls = 0;
  const brokenStreamAdapter = createGeminiAdapter({
    clientFactory: () => ({
      listModels: async () => [],
      generateContentStream: async () => {
        brokenCalls += 1;
        return (async function* () {
          yield { text: "partial " };
          throw new Error("Unexpected EOF in SSE stream");
        })();
      },
    }),
  });
  const brokenHarness = makeContext({ key: "k-2" });
  await assert.rejects(
    () => brokenStreamAdapter.run(makeJob(), brokenHarness.context),
    /Unexpected EOF/,
  );
  assert.equal(brokenCalls, 1);
  assert.deepEqual(brokenHarness.emitted, ["partial "]);

  let toolFailStreamCalls = 0;
  const toolFailAdapter = createGeminiAdapter({
    clientFactory: () => ({
      listModels: async () => [],
      generateContentStream: async () => {
        toolFailStreamCalls += 1;
        return streamFrom([{ functionCalls: [{ id: "t-1", name: "test", args: {} }] }]);
      },
    }),
  });
  const toolFailHarness = makeContext({
    key: "k-3",
    onTool: async () => {
      throw new Error("Budget exceeded");
    },
  });
  await assert.rejects(
    () => toolFailAdapter.run(makeJob(), toolFailHarness.context),
    /Budget exceeded/,
  );
  assert.equal(toolFailStreamCalls, 1);

  let abortStreamCalls = 0;
  const abortHarness = makeContext({
    key: "k-4",
    onTool: async () => {
      abortHarness.controller.abort(new Error("User stopped parent"));
      return "late-output";
    },
  });
  const abortAdapter = createGeminiAdapter({
    clientFactory: () => ({
      listModels: async () => [],
      generateContentStream: async () => {
        abortStreamCalls += 1;
        return streamFrom([
          {
            functionCalls: [{ id: "a-1", name: "read", args: { path: "a.ts" } }],
          },
        ]);
      },
    }),
  });
  await assert.rejects(
    () => abortAdapter.run(makeJob(), abortHarness.context),
    /User stopped parent/,
  );
  assert.equal(abortStreamCalls, 1);

  let loopCalls = 0;
  const loopAdapter = createGeminiAdapter({
    maxTurns: 3,
    clientFactory: () => ({
      listModels: async () => [],
      generateContentStream: async () => {
        loopCalls += 1;
        return streamFrom([
          {
            functionCalls: [{ id: `loop-${loopCalls}`, name: "read", args: { path: "x" } }],
          },
        ]);
      },
    }),
  });
  const loopHarness = makeContext({ key: "k-5" });
  await assert.rejects(() => loopAdapter.run(makeJob(), loopHarness.context), /exceeded 3 turns/);
  assert.equal(loopCalls, 3);
});

test(
  "gemini export integrates with @google/genai over fetch SSE boundary without retries",
  {
    skip: !hasGenAiPackage ? "@google/genai not installed in isolated worktree" : false,
  },
  async () => {
    const originalFetch = globalThis.fetch;
    const seenRequests: Array<{
      url: string;
      apiKey: string | null;
      body: string;
    }> = [];

    function sseResponse(payloads: unknown[]): Response {
      const body = payloads.map((p) => `data: ${JSON.stringify(p)}\r\n\r\n`).join("");
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }

    try {
      let step = 0;
      globalThis.fetch = async (
        input: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(input instanceof Request ? input.headers : undefined);
        if (init?.headers) {
          new Headers(init.headers).forEach((v, k) => headers.set(k, v));
        }
        const rawBody =
          typeof init?.body === "string"
            ? init.body
            : input instanceof Request
              ? await input.clone().text()
              : "";
        seenRequests.push({
          url,
          apiKey: headers.get("x-goog-api-key"),
          body: rawBody,
        });

        step += 1;
        if (step === 1) {
          return new Response(
            JSON.stringify({
              models: [
                {
                  name: "models/gemini-3-pro-preview",
                  supportedGenerationMethods: ["generateContent"],
                },
                {
                  name: "models/text-embedding-004",
                  supportedGenerationMethods: ["embedContent"],
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (step === 2) {
          return sseResponse([
            {
              candidates: [
                {
                  content: {
                    role: "model",
                    parts: [
                      {
                        functionCall: {
                          id: "sdk-fc-1",
                          name: "read",
                          args: { path: "src/label.js" },
                        },
                        thoughtSignature: "c2lnLXNkay12Mw==",
                      },
                    ],
                  },
                },
              ],
            },
          ]);
        }
        if (step === 3) {
          return sseResponse([
            {
              candidates: [
                {
                  content: {
                    role: "model",
                    parts: [{ text: '{"files":{},"summary":"ok"}' }],
                  },
                  finishReason: "STOP",
                },
              ],
            },
          ]);
        }
        return new Response(JSON.stringify({ error: { code: 429, message: "Quota exceeded" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      };

      const harness = makeContext({
        key: "sdk-boundary-key",
        env: { GEMINI_API_KEY: "decoy-env-key" },
        onTool: async (name, args) => `sdk-tool:${name}:${JSON.stringify(args)}`,
      });

      const levels: Record<string, string[]> = {};
      harness.context.reportEfforts = (id, values) => {
        levels[id] = values;
      };
      const listed = await gemini.models(harness.context);
      assert.deepEqual(levels, { "gemini-3-pro-preview": ["low", "high"] });
      const target = {
        provider: "gemini-api",
        connectionId: "gemini-secondary",
        modelId: "gemini-3-pro-preview",
      } as const;
      await assert.rejects(
        gemini.run(makeJob({ target: { ...target, effort: "medium" } }), harness.context),
        /推論レベル/,
      );
      assert.deepEqual(listed, ["gemini-3-pro-preview"]);
      assert.equal(seenRequests[0]?.apiKey, "sdk-boundary-key");
      assert.match(seenRequests[0]?.url ?? "", /^https:\/\/generativelanguage\.googleapis\.com\//);

      const runOut = await gemini.run(
        makeJob({ target: { ...target, effort: "high" } }),
        harness.context,
      );
      for (const req of seenRequests.slice(1))
        assert.equal(JSON.parse(req.body).generationConfig.thinkingConfig.thinkingLevel, "HIGH");
      assert.equal(runOut, '{"files":{},"summary":"ok"}');
      assert.equal(seenRequests.length, 3);
      assert.match(
        seenRequests[1]?.url ?? "",
        /models\/gemini-3-pro-preview:streamGenerateContent/,
      );
      assert.equal(seenRequests[1]?.apiKey, "sdk-boundary-key");

      const followUpBody = JSON.parse(seenRequests[2]?.body ?? "{}") as {
        contents?: Array<{
          role?: string;
          parts?: Array<Record<string, unknown>>;
        }>;
      };
      const modelTurnPart = followUpBody.contents?.[1]?.parts?.[0] as
        | { functionCall?: { id?: string }; thoughtSignature?: string }
        | undefined;
      const userTurnPart = followUpBody.contents?.[2]?.parts?.[0] as
        | {
            functionResponse?: {
              id?: string;
              name?: string;
              response?: { output?: string };
            };
          }
        | undefined;
      assert.equal(modelTurnPart?.functionCall?.id, "sdk-fc-1");
      assert.equal(modelTurnPart?.thoughtSignature, "c2lnLXNkay12Mw==");
      assert.equal(userTurnPart?.functionResponse?.id, "sdk-fc-1");
      assert.equal(
        userTurnPart?.functionResponse?.response?.output,
        'sdk-tool:read:{"path":"src/label.js"}',
      );

      const before429 = seenRequests.length;
      await assert.rejects(() =>
        gemini.run(
          makeJob({
            target: {
              provider: "gemini-api",
              connectionId: "g1",
              modelId: "gemini-3-pro-preview",
            },
          }),
          harness.context,
        ),
      );
      assert.equal(seenRequests.length - before429, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  },
);
for (const mode of ["ok", "unknown", "abort", "broken", "overflow"])
  test("A09 per-call Gemini totals " + mode, async () => {
    const { context, tools, controller } = makeContext({ key: "fake" });
    const reports: number[] = [];
    context.reportTokens = (n) => {
      reports.push(n);
      if (mode === "abort") controller.abort();
    };
    let calls = 0;
    const adapter = createGeminiAdapter({
      clientFactory: () => ({
        listModels: async () => [],
        generateContentStream: async () => {
          if (++calls === 1)
            return streamFrom([
              { usageMetadata: { totalTokenCount: 2 } },
              {
                functionCalls: [{ name: "read" }],
                usageMetadata: {
                  totalTokenCount:
                    mode === "unknown"
                      ? undefined
                      : mode === "overflow"
                        ? Number.MAX_SAFE_INTEGER
                        : 10,
                },
              },
            ]);
          if (mode === "broken") throw Error("broken");
          return streamFrom([{ text: "done", usageMetadata: { totalTokenCount: 7 } }]);
        },
      }),
    });
    const result = adapter.run(makeJob(), context);
    if (mode === "abort" || mode === "broken") await assert.rejects(result);
    else assert.equal(await result, "done");
    assert.equal(tools.length, mode === "abort" ? 0 : 1);
    assert.equal(calls, mode === "abort" ? 1 : 2);
    assert.deepEqual(
      reports,
      mode === "abort"
        ? [10]
        : mode === "unknown"
          ? [NaN, NaN]
          : mode === "overflow"
            ? [Number.MAX_SAFE_INTEGER, NaN]
            : [10, mode === "broken" ? NaN : 17],
    );
  });
test("A09 deny extra Gemini turn before network call", async () => {
  const { context } = makeContext({ key: "fake" });
  context.reserveTurn = () => {
    throw Error("turn limit");
  };
  let requests = 0;
  const adapter = createGeminiAdapter({
    clientFactory: () => ({
      listModels: async () => [],
      generateContentStream: async () => {
        requests++;
        return streamFrom([{ functionCalls: [{ name: "read" }] }]);
      },
    }),
  });
  await assert.rejects(adapter.run(makeJob(), context), /turn limit/);
  assert.equal(requests, 1);
});

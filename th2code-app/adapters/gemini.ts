import { tokenSum } from "./usage.ts";
import type { Adapter, Context, Job } from "../contract.ts";

const ALLOWED_TOOLS = ["read", "search", "propose", "test", "delegate"] as const;
type AllowedTool = (typeof ALLOWED_TOOLS)[number];
const ALLOWED_TOOL_SET = new Set<string>(ALLOWED_TOOLS);
const DEFAULT_MAX_TURNS = 32;
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";

const STRING_SCHEMA_TYPES = {
  OBJECT: "OBJECT",
  STRING: "STRING",
  INTEGER: "INTEGER",
  ARRAY: "ARRAY",
} as const;

type SchemaTypeTokens<TType> = {
  readonly OBJECT: TType;
  readonly STRING: TType;
  readonly INTEGER: TType;
  readonly ARRAY: TType;
};

export type GeminiFunctionCall = {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
};

export type GeminiFunctionResponse = {
  id?: string;
  name?: string;
  response?: Record<string, unknown>;
};

export type GeminiPart = {
  inlineData?: import("@google/genai").Part["inlineData"];
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: GeminiFunctionCall;
  functionResponse?: GeminiFunctionResponse;
};

export type GeminiContent = {
  role?: string;
  parts?: GeminiPart[];
};

export type GeminiChunk = {
  usageMetadata?: { totalTokenCount?: number };
  text?: string;
  functionCalls?: GeminiFunctionCall[];
  candidates?: Array<{
    content?: GeminiContent;
    finishReason?: string;
  }>;
};

// https://ai.google.dev/gemini-api/docs/thinking#thinking-levels
// generateContent で thinkingLevel を指定できるモデルだけ。別名や未知の世代には推測で送らない。
const standard = ["low", "medium", "high"];
const minimal = ["minimal", ...standard];
const extended = [...standard, "xhigh"];
const thinkingLevels = new Map<string, string[]>([
  ["gemini-4-carbon", standard],
  ["gemini-4-neon", extended],
  ["gemini-4-hydrogen", extended],
  ["gemini-3.8-flash", standard],
  ["gemini-3.6-flash", minimal],
  ["gemini-3.5-flash-lite", minimal],
  ["gemini-3.1-pro-preview", standard],
  ["gemini-3.1-flash-lite", minimal],
  ["gemini-3-flash-preview", minimal],
  ["gemini-3-pro-preview", ["low", "high"]],
  ["gemini-robotics-er-2-preview", minimal],
]);
export type GeminiModelInfo = {
  thinking?: boolean;
  name?: string;
  supportedActions?: string[];
  supportedGenerationMethods?: string[];
};

export type GeminiGenerateRequest = {
  thinkingLevel?: import("@google/genai").ThinkingLevel;
  model: string;
  contents: GeminiContent[];
  systemInstruction: string;
  tools: Array<{
    functionDeclarations: ReturnType<typeof buildFunctionDeclarations<string>>;
  }>;
  abortSignal: AbortSignal;
};

export type GeminiClient = {
  listModels: (
    abortSignal: AbortSignal,
  ) => Promise<AsyncIterable<GeminiModelInfo> | Iterable<GeminiModelInfo>>;
  generateContentStream: (req: GeminiGenerateRequest) => Promise<AsyncIterable<GeminiChunk>>;
};

export type GeminiAdapterOptions = {
  clientFactory?: (apiKey: string) => Promise<GeminiClient> | GeminiClient;
  maxTurns?: number;
};

type Param<T> = {
  type: T;
  description?: string;
  properties?: Record<string, Param<T>>;
  required?: string[];
  items?: Param<T>;
};
function buildFunctionDeclarations<TType>(t: SchemaTypeTokens<TType>): Array<{
  name: string;
  description: string;
  parameters: Param<TType> & { properties: Record<string, Param<TType>> };
}> {
  return [
    {
      name: "read",
      description: "Read a workspace file by relative path.",
      parameters: {
        type: t.OBJECT,
        properties: {
          path: {
            type: t.STRING,
            description: "Relative file path in workspace.",
          },
          startLine: {
            type: t.INTEGER,
            description: "Optional 1-based start line.",
          },
          endLine: {
            type: t.INTEGER,
            description: "Optional 1-based end line.",
          },
        },
        required: ["path"],
      },
    },
    {
      name: "search",
      description: "Search text across workspace files.",
      parameters: {
        type: t.OBJECT,
        properties: {
          query: {
            type: t.STRING,
            description: "Text or pattern to search for.",
          },
          path: {
            type: t.STRING,
            description: "Optional relative path filter.",
          },
        },
        required: ["query"],
      },
    },
    {
      name: "propose",
      description: "Propose file replacements without writing to disk.",
      parameters: {
        type: t.OBJECT,
        properties: {
          path: {
            type: t.STRING,
            description: "Relative file path to replace.",
          },
          content: {
            type: t.STRING,
            description: "Full replacement content for path.",
          },
          changes: {
            type: t.ARRAY,
            description: "Batch of proposed file replacements.",
            items: {
              type: t.OBJECT,
              properties: {
                path: { type: t.STRING, description: "Relative file path." },
                content: {
                  type: t.STRING,
                  description: "Replacement file content.",
                },
              },
              required: ["path", "content"],
            },
          },
          summary: {
            type: t.STRING,
            description: "Short summary of proposed edits.",
          },
        },
      },
    },
    {
      name: "test",
      description: "Run project tests without shell access.",
      parameters: {
        type: t.OBJECT,
        properties: {
          target: {
            type: t.STRING,
            description: "Optional relative test path or filter.",
          },
        },
      },
    },
    {
      name: "delegate",
      description: "Delegate tasks to preauthorized child member indices.",
      parameters: {
        type: t.OBJECT,
        properties: {
          jobs: {
            type: t.ARRAY,
            description: "1-based indices of preauthorized session members.",
            items: { type: t.INTEGER },
          },
          task: {
            type: t.STRING,
            description: "Optional task instructions for children.",
          },
        },
        required: ["jobs"],
      },
    },
  ];
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  const err = new Error(
    typeof signal.reason === "string" && signal.reason.length > 0
      ? signal.reason
      : "Operation aborted",
  );
  err.name = "AbortError";
  throw err;
}

function requireApiKey(c: Context): string {
  if (typeof c.key !== "string" || c.key.trim().length === 0) {
    throw new Error("Gemini API key is required in context.key");
  }
  return c.key;
}

function redactSecret(err: unknown, secret: string): Error {
  if (err instanceof Error) {
    if (!secret || !err.message.includes(secret)) return err;
    const clean = new Error(err.message.split(secret).join("[REDACTED]"));
    clean.name = err.name;
    return clean;
  }
  const msg = String(err);
  return new Error(secret ? msg.split(secret).join("[REDACTED]") : msg);
}

function buildSystemInstruction(job: Job): string {
  const lines = [
    `Role is ${job.role}. Base revision is ${job.baseRevision}. Scope is ${job.scopeId}.`,
    "Tools return proposals only. No shell tools exist.",
  ];
  if (job.parentAgentId !== null) {
    lines.push("Child agent cannot delegate further.");
  } else if (job.role === "lead") {
    lines.push('Parent delegation uses JSON {"jobs":[1,2,3]} indexing preauthorized members.');
  }
  if (job.role === "test") {
    lines.push(
      'Return new test blocks only as JSON {"append":{"path":"new code"},"summary":"..."}.',
    );
  } else if (job.role === "implement") {
    lines.push('Return final edits as JSON {"files":{"path":"replacement"},"summary":"..."}.');
  }
  return lines.join(" ");
}

function isAllowedTool(name: string): name is AllowedTool {
  return ALLOWED_TOOL_SET.has(name);
}

function cloneRecord(record: Record<string, unknown>): Record<string, unknown> {
  try {
    return structuredClone(record);
  } catch {
    return { ...record };
  }
}

function clonePart(part: GeminiPart): GeminiPart {
  const copy: GeminiPart = {};
  if (part.inlineData) copy.inlineData = { ...part.inlineData };
  if (part.text !== undefined) copy.text = part.text;
  if (part.thought !== undefined) copy.thought = part.thought;
  if (part.thoughtSignature !== undefined) copy.thoughtSignature = part.thoughtSignature;
  if (part.functionCall !== undefined) {
    copy.functionCall = {
      ...(part.functionCall.id !== undefined ? { id: part.functionCall.id } : {}),
      ...(part.functionCall.name !== undefined ? { name: part.functionCall.name } : {}),
      ...(part.functionCall.args !== undefined
        ? { args: cloneRecord(part.functionCall.args) }
        : {}),
    };
  }
  if (part.functionResponse !== undefined) {
    copy.functionResponse = {
      ...(part.functionResponse.id !== undefined ? { id: part.functionResponse.id } : {}),
      ...(part.functionResponse.name !== undefined ? { name: part.functionResponse.name } : {}),
      ...(part.functionResponse.response !== undefined
        ? { response: cloneRecord(part.functionResponse.response) }
        : {}),
    };
  }
  return copy;
}

function supportsGenerateContent(model: GeminiModelInfo): boolean {
  if (Array.isArray(model.supportedActions)) {
    return model.supportedActions.includes("generateContent");
  }
  if (Array.isArray(model.supportedGenerationMethods)) {
    return model.supportedGenerationMethods.includes("generateContent");
  }
  return true;
}

function normalizeModelId(rawName: string | undefined): string {
  if (typeof rawName !== "string") return "";
  const trimmed = rawName.trim();
  return trimmed.startsWith("models/") ? trimmed.slice("models/".length) : trimmed;
}

async function createSdkClient(apiKey: string): Promise<GeminiClient> {
  const { GoogleGenAI, Type } = await import("@google/genai");
  const httpOptions = {
    baseUrl: GEMINI_BASE_URL,
    headers: {} as Record<string, string>,
    retryOptions: { attempts: 1 },
  };
  const ai = new GoogleGenAI({
    apiKey,
    vertexai: false,
    httpOptions,
  });
  const sdkDeclarations = buildFunctionDeclarations(Type);
  return {
    listModels: (abortSignal: AbortSignal) => ai.models.list({ config: { abortSignal } }),
    generateContentStream: (req: GeminiGenerateRequest) =>
      ai.models.generateContentStream({
        model: req.model,
        contents: req.contents,
        config: {
          systemInstruction: req.systemInstruction,
          ...(req.thinkingLevel ? { thinkingConfig: { thinkingLevel: req.thinkingLevel } } : {}),
          tools: [{ functionDeclarations: sdkDeclarations }],
          abortSignal: req.abortSignal,
        },
      }),
  };
}

export function createGeminiAdapter(options: GeminiAdapterOptions = {}): Adapter {
  const clientFactory = options.clientFactory ?? createSdkClient;
  const maxTurns = options.maxTurns ?? DEFAULT_MAX_TURNS;
  if (!Number.isInteger(maxTurns) || maxTurns < 1) {
    throw new Error("maxTurns must be a positive integer");
  }

  return {
    async models(c: Context): Promise<string[]> {
      throwIfAborted(c.signal);
      const apiKey = requireApiKey(c);
      try {
        const client = await clientFactory(apiKey);
        throwIfAborted(c.signal);
        const iterable = await client.listModels(c.signal);
        const seen = new Set<string>();
        for await (const item of iterable) {
          throwIfAborted(c.signal);
          if (!supportsGenerateContent(item)) continue;
          const id = normalizeModelId(item.name);
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const levels = thinkingLevels.get(id);
          if (levels && item.thinking !== false) c.reportEfforts?.(id, [...levels]);
        }
        return [...seen];
      } catch (err) {
        throw redactSecret(err, apiKey);
      }
    },

    async run(job: Job, c: Context): Promise<string> {
      throwIfAborted(c.signal);
      const apiKey = requireApiKey(c);
      if (job.target.provider !== "gemini-api") {
        throw new Error(`Provider mismatch for gemini adapter (${job.target.provider})`);
      }
      const modelId = job.target.modelId.trim();
      const effort = job.target.effort;
      if (effort !== undefined && !thinkingLevels.get(modelId)?.includes(effort))
        throw Error("Gemini では指定した推論レベルを利用できません");
      const thinkingLevel = effort?.toUpperCase() as GeminiGenerateRequest["thinkingLevel"];
      if (modelId.length === 0) {
        throw new Error("Target modelId is required");
      }
      if (job.task.trim().length === 0) {
        throw new Error("Job task is required");
      }

      const systemInstruction = buildSystemInstruction(job);
      const tools = [
        {
          functionDeclarations: buildFunctionDeclarations(STRING_SCHEMA_TYPES),
        },
      ];
      const contents: GeminiContent[] = [
        {
          role: "user",
          parts: [{ text: job.task }, ...(job.media ?? []).map((inlineData) => ({ inlineData }))],
        },
      ];

      // Only the SDK authentication header may contain the connection key.
      // Check each new history entry before using tools or replaying it.
      const guard = (value: string | Buffer) => {
        if (value.includes(apiKey)) throw Error("秘密値が含まれています");
        c.guardPayload?.(value);
      };
      const guardParts = (parts: GeminiPart[]) => {
        // Only decode one embedded JSON layer. Bound both parse count and
        // total UTF-16 input per entry, and never forward unchecked candidates.
        let remaining = 256 * 1024;
        let attempts = 32;
        const inspectEmbedded = (value: string) => {
          if (!/^\s*[[{"]/.test(value) || !value.includes("\\u")) return;
          remaining -= value.length;
          if (--attempts < 0 || remaining < 0) throw Error("JSON の検査上限を超えました");
          let decoded: unknown;
          try {
            decoded = JSON.parse(value);
          } catch (error) {
            if (error instanceof SyntaxError) return;
            throw error;
          }
          guard(JSON.stringify(decoded));
        };
        guard(
          JSON.stringify(parts, (_name, value) => {
            if (typeof value === "string") inspectEmbedded(value);
            return value;
          }),
        );
        // A single text response may arrive across several SSE chunks.
        const texts = parts.flatMap((part) => (part.text ? [part.text] : []));
        if (texts.length > 1) {
          const joined = texts.join("");
          guard(joined);
          inspectEmbedded(joined);
        }
        for (const part of parts) {
          if (part.inlineData?.data) guard(Buffer.from(part.inlineData.data, "base64"));
        }
      };
      guard(modelId);
      guard(systemInstruction);
      guardParts(contents[0].parts ?? []);

      let cumulative = 0;
      let reading = false;
      try {
        const client = await clientFactory(apiKey);
        for (let turn = 0; turn < maxTurns; turn += 1) {
          throwIfAborted(c.signal);
          if (turn > 0) c.reserveTurn?.();
          reading = true;
          const stream = await client.generateContentStream({
            model: modelId,
            ...(thinkingLevel ? { thinkingLevel } : {}),
            contents: contents.map((entry) => ({
              ...(entry.role !== undefined ? { role: entry.role } : {}),
              ...(entry.parts !== undefined ? { parts: entry.parts.map(clonePart) } : {}),
            })),
            systemInstruction,
            tools,
            abortSignal: c.signal,
          });

          const modelParts: GeminiPart[] = [];
          const functionCalls: GeminiFunctionCall[] = [];
          let turnText = "";
          let finalTokens: number | undefined;

          for await (const chunk of stream) {
            finalTokens = chunk.usageMetadata?.totalTokenCount;
            throwIfAborted(c.signal);
            if (Array.isArray(chunk.candidates)) {
              const parts = chunk.candidates[0]?.content?.parts ?? [];
              for (const part of parts) {
                const cloned = clonePart(part);
                modelParts.push(cloned);
                if (!cloned.thought && typeof cloned.text === "string" && cloned.text.length > 0) {
                  turnText += cloned.text;
                  c.emit(cloned.text);
                }
                if (cloned.functionCall !== undefined) {
                  functionCalls.push(cloned.functionCall);
                }
              }
            } else if (
              Object.prototype.hasOwnProperty.call(chunk, "text") ||
              Object.prototype.hasOwnProperty.call(chunk, "functionCalls")
            ) {
              if (typeof chunk.text === "string" && chunk.text.length > 0) {
                modelParts.push({ text: chunk.text });
                turnText += chunk.text;
                c.emit(chunk.text);
              }
              if (Array.isArray(chunk.functionCalls)) {
                for (const fc of chunk.functionCalls) {
                  const clonedPart = clonePart({ functionCall: fc });
                  modelParts.push(clonedPart);
                  if (clonedPart.functionCall !== undefined) {
                    functionCalls.push(clonedPart.functionCall);
                  }
                }
              }
            }
          }

          throwIfAborted(c.signal);

          reading = false;
          cumulative = tokenSum(cumulative, finalTokens);
          c.reportTokens?.(cumulative);
          throwIfAborted(c.signal);
          if (functionCalls.length === 0) {
            if (turnText.length === 0) {
              throw new Error("Gemini stream ended without content or tool calls");
            }
            return turnText;
          }

          guardParts(modelParts);
          contents.push({ role: "model", parts: modelParts });

          const responseParts: GeminiPart[] = [];
          for (const fc of functionCalls) {
            throwIfAborted(c.signal);
            const rawName = typeof fc.name === "string" ? fc.name : "";
            if (!isAllowedTool(rawName)) {
              responseParts.push({
                functionResponse: {
                  ...(fc.id !== undefined ? { id: fc.id } : {}),
                  name: rawName || "unknown",
                  response: {
                    error: `Unsupported tool (${rawName || "unknown"})`,
                  },
                },
              });
              continue;
            }
            const toolArgs = fc.args ?? {};
            const output = await c.tool(rawName, toolArgs);
            throwIfAborted(c.signal);
            responseParts.push({
              functionResponse: {
                ...(fc.id !== undefined ? { id: fc.id } : {}),
                name: rawName,
                response: { output },
              },
            });
          }

          guardParts(responseParts);
          contents.push({ role: "user", parts: responseParts });
        }

        throw new Error(`Gemini tool loop exceeded ${maxTurns} turns`);
      } catch (err) {
        if (reading) c.reportTokens?.(NaN);
        throw redactSecret(err, apiKey);
      }
    },
  };
}

export const gemini: Adapter = createGeminiAdapter();

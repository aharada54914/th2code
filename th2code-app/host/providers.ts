import { verifiedAgy } from "../adapters/agy.ts";
import { gemini } from "../adapters/gemini.ts";
import { claude } from "../adapters/claude.ts";
import { codex } from "../adapters/codex.ts";
export const registry = {
  codex,
  "claude-code": claude,
  "gemini-api": gemini,
  antigravity: verifiedAgy,
};

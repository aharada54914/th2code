export interface LocalSkill {
  name: string;
  description: string;
  path: string;
  enabled: boolean;
}
export type WorkAction =
  | {
      op: "browse" | "read" | "instructions" | "skill" | "delete" | "undo" | "search" | "browser";
      value: string;
    }
  | { op: "write"; value: string; text: string; previous: string | null }
  | { op: "jobs" | "skills" }
  | { op: "stop"; id: string }
  | { op: "input"; id: string; text: string }
  | { op: "run"; steps: Step[] };
export interface Step {
  kind: "shell" | "agent" | "mcp" | "acp" | "git";
  command: string;
  args?: string[];
  input?: string;
  images?: { name: string; data: string }[];
  model?: string;
  servers?: Record<string, { command: string; args: string[] }>;
}
export interface WorkJob {
  id: string;
  title: string;
  project: string;
  output: string;
  running: boolean;
  code?: number;
}
export interface WorkResponse {
  text?: string;
  files?: string[];
  skills?: LocalSkill[];
  jobs?: WorkJob[];
  id?: string;
}

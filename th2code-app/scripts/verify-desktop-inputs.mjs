import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const auditRequire = createRequire(new URL("../web-port/audit.mjs", import.meta.url));
const { devDependencies } = auditRequire("../package.json");
try {
  const { version, parse, getLineInfo } = auditRequire("acorn");
  if (
    version !== devDependencies.acorn ||
    typeof parse !== "function" ||
    typeof getLineInfo !== "function"
  )
    throw Error(`Unexpected Acorn API or version (${version})`);
} catch (error) {
  console.error(
    `Desktop audit requires acorn@${devDependencies.acorn}. Run npm ci --offline in th2code-app with a populated cache.\n${error.message}`,
  );
  process.exitCode = 1;
}

const workspace = resolve(import.meta.dirname, "../..");
const dependencies = [
  "react",
  "react-dom",
  "gt-react",
  "lucide-react",
  "tailwindcss",
  "@tailwindcss/vite",
  "@t3tools/client-runtime",
  "@t3tools/contracts",
  "@t3tools/shared",
];
const missing = [
  "package.json",
  "pnpm-lock.yaml",
  "apps/web/package.json",
  ...dependencies.map((name) => `apps/web/node_modules/${name}/package.json`),
].filter((path) => !existsSync(resolve(workspace, path)));

if (missing.length) {
  console.error(
    `Missing desktop workspace inputs in ${workspace}:\n${missing.join("\n")}\n` +
      "Restore the matching workspace checkout and its pinned dependencies. " +
      "From the workspace root, use the pnpm version pinned in package.json " +
      "and run pnpm install --offline --frozen-lockfile with a populated local store. " +
      "This check does not download or install anything.",
  );
  process.exitCode = 1;
}

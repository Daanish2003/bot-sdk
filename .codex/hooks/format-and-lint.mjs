import { fileURLToPath } from "node:url";
// PostToolUse (apply_patch): formats the edited file, applies safe lint
// fixes, and reports remaining lint errors back to Codex (exit 2 shows stderr).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const input = JSON.parse(readFileSync(0, "utf8"));
const root = fileURLToPath(new URL("../../", import.meta.url));
const paths = [
  ...(input.tool_input?.command ?? "").matchAll(
    /^\*\*\* (?:Add File|Update File|Move to): (.+)$/gm,
  ),
].map((match) => resolve(input.cwd ?? root, match[1]));

// The tools' own entry points, run without a shell: the file path comes from tool
// input and must not be interpreted by one.
const run = (tool, args) =>
  spawnSync(process.execPath, [join(root, "node_modules", tool, "bin", tool), ...args], {
    cwd: root,
    encoding: "utf8",
  });

for (const filePath of new Set(paths)) {
  if (!existsSync(filePath)) continue;
  if (/\.(m?[jt]sx?|cjs|json|jsonc|css|md|ya?ml)$/.test(filePath)) {
    run("oxfmt", ["--no-error-on-unmatched-pattern", filePath]);
  }

  if (/\.(m?[jt]sx?|cjs)$/.test(filePath)) {
    const lint = run("oxlint", ["--fix", "--deny-warnings", filePath]);
    if (lint.status !== 0) {
      process.stderr.write(`Lint errors remain in ${filePath}:\n${lint.stdout}${lint.stderr}`);
      process.exit(2);
    }
  }
}

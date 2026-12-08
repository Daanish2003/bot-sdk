import { fileURLToPath } from "node:url";
// PreToolUse (apply_patch): blocks edits that must not be made by hand.
// Exit 2 blocks the tool call and shows stderr to Codex.
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

const input = JSON.parse(readFileSync(0, "utf8"));
const root = fileURLToPath(new URL("../../", import.meta.url));
const paths = [
  ...(input.tool_input?.command ?? "").matchAll(
    /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm,
  ),
].map((match) => match[1]);
for (const filePath of paths) {
  const rel = relative(root, resolve(input.cwd ?? root, filePath)).replaceAll("\\", "/");

  function block(reason) {
    process.stderr.write(`Blocked: ${rel}. ${reason}\n`);
    process.exit(2);
  }

  if (rel === "pnpm-lock.yaml") {
    block("The lockfile is generated. Change package.json and run pnpm install.");
  }
  // .env.schema (varlock) and .env.example hold no secrets; every other .env file may.
  if (/(^|\/)\.env(\.|$)/.test(rel) && !/\.env\.(schema|example)$/.test(rel)) {
    block("Env files hold secrets. Edit .env.schema and tell the user which value to set.");
  }
}

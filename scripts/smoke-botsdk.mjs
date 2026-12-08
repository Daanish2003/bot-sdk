import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const packagesDir = join(repo, "packages", "botsdk");
const host = mkdtempSync(join(tmpdir(), "botsdk-host-"));
const manifests = readdirSync(packagesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap(({ name }) => {
    try {
      const manifest = JSON.parse(readFileSync(join(packagesDir, name, "package.json"), "utf8"));
      return manifest.private ? [] : [manifest];
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  });

const run = (program, args, cwd = host) => execFileSync(program, args, { cwd, stdio: "inherit" });
try {
  run("pnpm", ["sdk:pack", "--pack-destination", host], repo);
  const tarballs = Object.fromEntries(
    manifests.map(({ name, version }) => [
      name,
      `file:./${name.slice(1).replace("/", "-")}-${version}.tgz`,
    ]),
  );
  const registryPath = join(host, "botsdk-ui.json");
  run("pnpm", ["sdk:registry", registryPath], repo);
  const registry = JSON.parse(readFileSync(registryPath, "utf8"));
  const registryDependencies = Object.fromEntries(
    registry.dependencies.map((spec) => {
      const at = spec.lastIndexOf("@");
      return [spec.slice(0, at), spec.slice(at + 1)];
    }),
  );
  writeFileSync(
    join(host, "package.json"),
    JSON.stringify({
      name: "botsdk-smoke-host",
      private: true,
      type: "module",
      dependencies: { ...registryDependencies, ...tarballs, react: "^19", "react-dom": "^19" },
      devDependencies: { "@types/react": "^19", "@types/react-dom": "^19" },
    }),
  );
  writeFileSync(
    join(host, "pnpm-workspace.yaml"),
    [
      "overrides:",
      ...Object.entries(tarballs).map(
        ([name, spec]) => `  ${JSON.stringify(name)}: ${JSON.stringify(spec)}`,
      ),
      "",
    ].join("\n"),
  );
  run("pnpm", ["install", "--ignore-scripts", "--no-frozen-lockfile"]);

  const entries = manifests.flatMap(({ name, exports }) =>
    Object.keys(exports)
      .filter((entry) => !["./package.json", "./ts-extensionless"].includes(entry))
      .map((entry) => (entry === "." ? name : `${name}/${entry.slice(2)}`)),
  );
  writeFileSync(
    join(host, "smoke.mjs"),
    `
import assert from "node:assert/strict";
for (const entry of ${JSON.stringify(entries)}) await import(entry);
const { createBotSdk, postgres } = await import("@botsdk/bot");
const sdk = createBotSdk({
  database: postgres({ connectionString: "postgresql://localhost/unused" }),
  keyEncryptionSecrets: ["smoke-test-only-secret"],
  models: {},
});
assert.equal(typeof sdk.bots.get, "function");
await sdk.stop();
console.log("Imported all packed Bot SDK public entry points in plain Node.");
`,
  );
  run(process.execPath, ["smoke.mjs"]);
  if (process.env.TEST_DATABASE_URL) {
    writeFileSync(
      join(host, "smoke-config.mjs"),
      `
import { postgres } from "@botsdk/bot";
export default { database: postgres({ connectionString: process.env.TEST_DATABASE_URL }), features: [] };
`,
    );
    const sql = execFileSync(
      process.execPath,
      [
        join(host, "node_modules", "@botsdk", "bot", "bin", "botsdk.mjs"),
        "migrate",
        "--config",
        "smoke-config.mjs",
        "--print",
      ],
      { cwd: host, encoding: "utf8" },
    );
    if (!sql.includes("create schema if not exists botsdk;")) {
      throw new Error("The packaged CLI did not print the migration prelude");
    }
    console.log("Verified the packed migration CLI in read-only mode.");
  }
  writeFileSync(
    join(host, "smoke.ts"),
    `
import type { BotSdk, BotSdkOptions } from "@botsdk/bot";
import { createBotSdk } from "@botsdk/bot";
import { createBotSdkClient } from "@botsdk/client";
const setup = (options: BotSdkOptions): BotSdk => createBotSdk(options);
void setup;
void createBotSdkClient;
`,
  );
  run(process.execPath, [
    join(repo, "node_modules", "typescript", "bin", "tsc"),
    "--ignoreConfig",
    "--noEmit",
    "--skipLibCheck",
    "--module",
    "nodenext",
    "smoke.ts",
  ]);
  for (const { target, content } of registry.files) {
    const file = join(host, target.replace(/^@components\//, "components/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  writeFileSync(
    join(host, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        module: "esnext",
        moduleResolution: "bundler",
        jsx: "react-jsx",
        target: "esnext",
        strict: true,
        skipLibCheck: true,
        noEmit: true,
      },
      include: ["components/**/*.ts", "components/**/*.tsx"],
    }),
  );
  run(process.execPath, [join(repo, "node_modules", "typescript", "bin", "tsc")]);
  console.log("Typechecked the registry UI against the packed SDK.");
} finally {
  rmSync(host, { recursive: true, force: true });
}

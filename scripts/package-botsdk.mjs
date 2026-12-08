import { access, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "tsdown";

const cwd = process.cwd();
const repo = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
if (manifest.private || !manifest.name.startsWith("@botsdk/")) {
  throw new Error("Run the package build from a public Bot SDK package");
}
const dist = join(cwd, "dist");
const sources = Object.values(manifest.exports).filter((file) => file.startsWith("./src/"));
await build({
  cwd,
  config: false,
  entry: sources,
  root: resolve(cwd, "src"),
  outDir: dist,
  platform: ["@botsdk/client", "@botsdk/react"].includes(manifest.name) ? "neutral" : "node",
  format: "esm",
  fixedExtension: false,
  unbundle: true,
  dts: true,
  logLevel: "warn",
  deps: { neverBundle: [/^@botsdk\//] },
});

const exports = {};
for (const [name, file] of Object.entries(manifest.exports)) {
  if (!file.startsWith("./src/")) {
    exports[name] = file;
    continue;
  }
  const relative = file.replace(/^\.\/src\//, "./");
  const types = relative.replace(/\.tsx?$/, ".d.ts");
  const runtime = relative.replace(/\.tsx?$/, ".js");
  await Promise.all([access(join(dist, types)), access(join(dist, runtime))]);
  exports[name] = { types, default: runtime };
}

for (const bin of new Set([
  ...Object.values(manifest.bin ?? {}),
  ...Object.values(exports).filter((file) => typeof file === "string" && file.startsWith("./bin/")),
])) {
  await mkdir(join(dist, "bin"), { recursive: true });
  await cp(join(cwd, bin), join(dist, "bin", basename(bin)));
}
await cp(join(repo, "LICENSE"), join(dist, "LICENSE"));
try {
  await cp(join(cwd, "README.md"), join(dist, "README.md"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
delete manifest.devDependencies;
delete manifest.scripts;
delete manifest.publishConfig;
await writeFile(
  join(dist, "package.json"),
  `${JSON.stringify({ ...manifest, exports }, null, 2)}\n`,
);

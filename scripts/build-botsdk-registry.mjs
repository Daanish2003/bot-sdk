import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const sdk = join(root, "packages", "botsdk");
const botUi = join(sdk, "ui");
const sharedUi = join(root, "packages", "ui");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const sharedDependencies = readJson(join(sharedUi, "package.json")).dependencies;
const ui = readJson(join(botUi, "package.json"));
const dependencies = new Map([
  ["@tailwindcss/typography", sharedDependencies["@tailwindcss/typography"]],
]);
const files = new Map();

const add = (source, path) => {
  if (files.has(path)) return;
  files.set(path, null);
  const text = readFileSync(source, "utf8");
  const content = text.replace(
    /(from\s+|import\(\s*|import\s+)(["'])([^"']+)\2/g,
    (match, prefix, quote, id) => {
      const local = id
        .replace(/^@\/components\/ui\//, "components/")
        .replace(/^@\/lib\//, "lib/")
        .replace(/^@ai-chat\/ui\//, "");
      if (local !== id) {
        const target = `shared/${local}`;
        const extension = [".tsx", ".ts"].find((ext) =>
          existsSync(join(sharedUi, "src", local + ext)),
        );
        if (!extension) throw new Error(`Unknown Bot SDK UI primitive: ${id}`);
        add(join(sharedUi, "src", local + extension), target + extension);
        const relative = posix.relative(posix.dirname(path), target);
        return `${prefix}${quote}${relative.startsWith(".") ? relative : `./${relative}`}${quote}`;
      }
      if (path.startsWith("shared/") && id.startsWith(".")) {
        const relative = posix.join(posix.dirname(path), id).slice("shared/".length);
        const extension = [".tsx", ".ts"].find((ext) =>
          existsSync(join(sharedUi, "src", relative + ext)),
        );
        if (extension)
          add(join(sharedUi, "src", relative + extension), `shared/${relative}${extension}`);
      }
      if (id.startsWith(".")) return match;
      const name = id
        .split("/")
        .slice(0, id.startsWith("@") ? 2 : 1)
        .join("/");
      if (name === "react" || name === "react-dom" || dependencies.has(name)) return match;
      const installed = name.startsWith("@botsdk/")
        ? join(sdk, name.slice("@botsdk/".length), "package.json")
        : [botUi, sharedUi]
            .map((dir) => join(dir, "node_modules", name, "package.json"))
            .find(existsSync);
      if (!installed) throw new Error(`Declare registry dependency ${name}`);
      const declared =
        ui.dependencies?.[name] ?? ui.peerDependencies?.[name] ?? sharedDependencies[name];
      const version =
        declared && !/^(catalog|workspace):/.test(declared)
          ? declared
          : readJson(installed).version;
      dependencies.set(name, version);
      return match;
    },
  );
  files.set(path, {
    path: `botsdk/${path}`,
    type: "registry:file",
    target: `@components/botsdk/${path}`,
    content:
      path.endsWith(".tsx") && !/^["']use client["']/.test(content)
        ? `"use client";\n\n${content}`
        : content,
  });
};

for (const path of globSync("**/*.{ts,tsx,css}", { cwd: join(botUi, "src") }).sort()) {
  add(join(botUi, "src", path), path);
}
const destination = resolve(process.argv[2] ?? join(botUi, "dist", "botsdk-ui.json"));
mkdirSync(dirname(destination), { recursive: true });
writeFileSync(
  destination,
  `${JSON.stringify(
    {
      $schema: "https://ui.shadcn.com/schema/registry-item.json",
      name: "botsdk-ui",
      type: "registry:block",
      title: "Bot SDK UI",
      description:
        "Bot and Room conversations, model settings, and feature controls for a Bot SDK Host.",
      dependencies: [...dependencies]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, version]) => `${name}@${version}`),
      files: [...files.values()],
    },
    null,
    2,
  )}\n`,
);
process.stdout.write(`${destination}\n`);

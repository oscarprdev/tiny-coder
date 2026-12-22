/** What kind of file a path is, for its icon. No DOM. */
export type FileKind =
  | "ts"
  | "tsx"
  | "js"
  | "jsx"
  | "rust"
  | "go"
  | "python"
  | "css"
  | "html"
  | "json"
  | "markdown"
  | "config"
  | "shell"
  | "image"
  | "svg"
  | "lock"
  | "git"
  | "package"
  | "docker"
  | "env"
  | "database"
  | "code"
  | "text"
  | "unknown";

/** Maps, not objects: a file named `constructor` is not one of their keys. */
const byKind = (groups: Partial<Record<FileKind, string>>) =>
  new Map(
    (Object.entries(groups) as [FileKind, string][]).flatMap(([kind, keys]) =>
      keys.split(" ").map((key): [string, FileKind] => [key, kind]),
    ),
  );

/** Whole names, lowercased. They win over the extension. */
const BY_NAME = byKind({
  package: "package.json",
  lock: "package-lock.json pnpm-lock.yaml npm-shrinkwrap.json yarn.lock bun.lockb go.sum",
  docker: "dockerfile compose.yml compose.yaml .dockerignore",
  git: ".gitignore .gitattributes .gitmodules .gitkeep .gitconfig",
  shell: "makefile justfile",
});

const BY_EXTENSION = byKind({
  ts: "ts mts cts",
  tsx: "tsx",
  js: "js mjs cjs",
  jsx: "jsx",
  rust: "rs",
  go: "go",
  python: "py pyi",
  css: "css scss sass less",
  html: "html htm",
  json: "json jsonc json5",
  markdown: "md mdx",
  config: "toml yaml yml ini conf cfg",
  shell: "sh bash zsh fish bashrc zshrc zprofile profile",
  image: "png jpg jpeg gif webp avif bmp ico icns",
  svg: "svg",
  lock: "lock",
  docker: "dockerfile",
  env: "env",
  database: "sql db sqlite",
  code: "c h cc cpp hpp java kt swift rb php vue svelte xml lua dart ex exs zig",
  text: "txt log csv",
});

export function fileKind(path: string): FileKind {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const named = BY_NAME.get(name);
  if (named) return named;
  // Families of names, with any ending.
  if (name === ".env" || name.startsWith(".env.")) return "env";
  if (name.startsWith("dockerfile.") || (name.startsWith("docker-compose") && /\.ya?ml$/.test(name))) return "docker";
  const dot = name.lastIndexOf(".");
  return (dot === -1 ? undefined : BY_EXTENSION.get(name.slice(dot + 1))) ?? "unknown";
}

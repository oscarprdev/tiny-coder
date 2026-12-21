import { Atom, File, FileCode, FileCog, FileImage, FileTerminal, FileText, type LucideProps } from "lucide-react";

const BY_EXTENSION: Record<string, typeof File> = {
  tsx: Atom,
  jsx: Atom,
  ts: FileCode,
  js: FileCode,
  mjs: FileCode,
  cjs: FileCode,
  rs: FileCode,
  go: FileCode,
  py: FileCode,
  rb: FileCode,
  java: FileCode,
  kt: FileCode,
  swift: FileCode,
  c: FileCode,
  h: FileCode,
  cpp: FileCode,
  css: FileCode,
  html: FileCode,
  vue: FileCode,
  json: FileCode,
  md: FileText,
  mdx: FileText,
  txt: FileText,
  png: FileImage,
  jpg: FileImage,
  jpeg: FileImage,
  gif: FileImage,
  webp: FileImage,
  svg: FileImage,
  ico: FileImage,
  sh: FileTerminal,
  zsh: FileTerminal,
  bash: FileTerminal,
  toml: FileCog,
  yaml: FileCog,
  yml: FileCog,
  ini: FileCog,
  env: FileCog,
  lock: FileCog,
};

/** An icon for the kind of file, picked from its extension. */
export function FileTypeIcon({ name, ...props }: { name: string } & LucideProps) {
  const extension = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const Icon = BY_EXTENSION[extension] ?? File;
  return <Icon {...props} />;
}

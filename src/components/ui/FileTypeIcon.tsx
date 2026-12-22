import {
  Atom,
  Braces,
  CodeXml,
  Container,
  createLucideIcon,
  Database,
  File,
  FileCode,
  FileText,
  GitBranch,
  Hash,
  Image,
  KeyRound,
  Lock,
  Package,
  Shapes,
  SlidersHorizontal,
  Terminal,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";
import { fileKind, type FileKind } from "../../lib/fileKind";

/** Letters drawn as strokes, so they stay sharp at 12px and ignore the fonts picked in Settings. */
function glyph(name: string, ...paths: string[]) {
  return createLucideIcon(
    name,
    paths.map((d, i): [string, { d: string; key: string }] => ["path", { d, key: String(i) }]),
  );
}

// Two letters, side by side: the left one from x 1.5 to 10.5, the right one from 13.5 to 22.5.
const LETTER_S = "M22 7c-.8-1.3-2.2-2-3.9-2-2.4 0-4.1 1.4-4.1 3.5s1.7 2.8 4 3.4 4.2 1.4 4.2 3.7-1.8 3.4-4.1 3.4c-1.9 0-3.4-.8-4.2-2.2";

const TypeScript = glyph("type-script", "M1.5 5h9M6 5v14", LETTER_S);
const JavaScript = glyph("java-script", "M9.5 5v9.5c0 2.9-1.5 4.5-4 4.5-1.8 0-3.1-.9-3.8-2.4", LETTER_S);
const Rust = glyph("rust", "M2 19V5h4.5a3.7 3.7 0 0 1 0 7.4H2M6 12.4 10.5 19", LETTER_S);
const Go = glyph(
  "go",
  "M10 8c-.9-1.9-2.3-3-4.1-3C3.2 5 1.5 8 1.5 12s1.7 7 4.4 7c2.6 0 4.3-1.6 4.3-4.2V13H7",
  "M18 5c2.5 0 4.5 3.1 4.5 7s-2 7-4.5 7-4.5-3.1-4.5-7 2-7 4.5-7Z",
);
const Python = glyph("python", "M2 19V5h4.5a3.8 3.8 0 0 1 0 7.6H2", "m13.5 5 4.5 7.5L22.5 5M18 12.5V19");
const Markdown = glyph("markdown", "M1.5 18V6l4.5 6 4.5-6v12", "M18 6v12M14 14l4 4 4-4");

const ICONS: Record<FileKind, LucideIcon> = {
  ts: TypeScript,
  tsx: Atom,
  js: JavaScript,
  jsx: Atom,
  rust: Rust,
  go: Go,
  python: Python,
  css: Hash,
  html: CodeXml,
  json: Braces,
  markdown: Markdown,
  config: SlidersHorizontal,
  shell: Terminal,
  image: Image,
  svg: Shapes,
  lock: Lock,
  git: GitBranch,
  package: Package,
  docker: Container,
  env: KeyRound,
  database: Database,
  code: FileCode,
  text: FileText,
  unknown: File,
};

/**
 * An icon for the kind of file, picked from its name. It is tinted by kind (`.file-icon` in
 * app.css); inside a blue chip or link it takes their colour instead.
 */
export function FileTypeIcon({ name, className, ...props }: { name: string } & LucideProps) {
  const kind = fileKind(name);
  const Icon = ICONS[kind];
  return <Icon {...props} className={className ? `file-icon ${className}` : "file-icon"} data-kind={kind} />;
}

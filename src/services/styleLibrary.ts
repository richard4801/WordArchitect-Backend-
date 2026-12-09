import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMissingQuotePieces } from "./skillReview.js";

// The reference library behind the voice studio (author's decision, 9 Dec:
// Claude's voice advice must come "not from its stock training, but real
// data"). It holds the author's Writing Style Library (docs/style-library:
// guides on first person and on human vs. machine prose, 22 real published
// passages with analyses, the measuring method, and the genre voice brief)
// and the project's research briefs (docs/skill-research). Claude reads it
// with list/read/search tools, and every voice rule it proposes must cite a
// passage here: verifyCitation checks the quote really is in the file.

const here = path.dirname(fileURLToPath(import.meta.url));

function findDocsRoot(): string {
  for (const candidate of [path.resolve(here, "..", "..", "docs"), path.resolve(process.cwd(), "docs")]) {
    if (existsSync(path.join(candidate, "style-library"))) return candidate;
  }
  return path.resolve(process.cwd(), "docs");
}

const COLLECTIONS = ["style-library", "skill-research"];

export interface LibraryEntry {
  path: string; // relative to docs/, e.g. "style-library/01_first-person.md"
  kind: "guide" | "sample" | "research";
  title: string;
  words: number;
  pov?: string;
  tense?: string;
  style?: string;
}

function walk(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".md")) out.push(full);
  }
}

function frontMatter(text: string): Record<string, string> {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1]!.split("\n")) {
    const kv = line.match(/^([a-z_]+):\s*(.*)$/i);
    if (kv) out[kv[1]!.toLowerCase()] = kv[2]!.replace(/^"|"$/g, "").trim();
  }
  return out;
}

let cache: { root: string; entries: LibraryEntry[] } | null = null;

export function listLibrary(): LibraryEntry[] {
  const root = findDocsRoot();
  if (cache && cache.root === root) return cache.entries;
  const files: string[] = [];
  for (const c of COLLECTIONS) walk(path.join(root, c), files);
  const entries = files
    .map((full): LibraryEntry => {
      const text = readFileSync(full, "utf8");
      const rel = path.relative(root, full).split(path.sep).join("/");
      const fm = frontMatter(text);
      const heading = text.replace(/^---[\s\S]*?---/, "").match(/^#\s+(.+)$/m)?.[1]?.trim();
      const kind: LibraryEntry["kind"] = rel.startsWith("skill-research/") ? "research" : rel.includes("/samples/") ? "sample" : "guide";
      const title = fm.author && fm.title ? `${fm.author}, ${fm.title}${fm.chapter ? ` (${fm.chapter})` : ""}` : heading ?? path.basename(full, ".md");
      const entry: LibraryEntry = { path: rel, kind, title, words: (text.match(/\S+/g) ?? []).length };
      if (fm.pov) entry.pov = fm.pov;
      if (fm.tense) entry.tense = fm.tense;
      const style = path.basename(full, ".md").split("__")[0];
      if (kind === "sample" && style) entry.style = style;
      return entry;
    })
    .sort((a, b) => a.path.localeCompare(b.path));
  cache = { root, entries };
  return entries;
}

export class LibraryError extends Error {}

function resolveLibraryFile(relPath: string): string {
  const clean = relPath.trim().replace(/^\/+/, "").replace(/^docs\//, "");
  const entry = listLibrary().find((e) => e.path === clean);
  if (!entry) throw new LibraryError(`No library file "${relPath}". Call list_style_library for the exact paths.`);
  return path.join(findDocsRoot(), entry.path);
}

export function readLibraryFile(relPath: string): string {
  return readFileSync(resolveLibraryFile(relPath), "utf8");
}

// A page of a file, by paragraph (blank-line separated), so long guides can
// be read in pieces. Paragraph numbers are 1-based over the whole file.
export function readLibraryPage(relPath: string, opts: { fromParagraph?: number | undefined; maxWords?: number | undefined } = {}): { text: string; fromParagraph: number; toParagraph: number; totalParagraphs: number } {
  const paras = readLibraryFile(relPath).split(/\n\s*\n/);
  const from = Math.max(1, opts.fromParagraph ?? 1);
  const max = opts.maxWords ?? 3000;
  const out: string[] = [];
  let words = 0;
  let i = from - 1;
  for (; i < paras.length; i++) {
    const w = (paras[i]!.match(/\S+/g) ?? []).length;
    if (out.length && words + w > max) break;
    out.push(paras[i]!);
    words += w;
  }
  return { text: out.join("\n\n"), fromParagraph: from, toParagraph: i, totalParagraphs: paras.length };
}

// Paragraphs containing every term of the query (case-insensitive).
export function searchLibrary(query: string, limit = 20): { path: string; paragraph: number; excerpt: string }[] {
  const terms = query.toLowerCase().split(/\s+/).filter((t) => t.length > 1);
  if (!terms.length) return [];
  const hits: { path: string; paragraph: number; excerpt: string; score: number }[] = [];
  for (const e of listLibrary()) {
    const paras = readLibraryFile(e.path).split(/\n\s*\n/);
    paras.forEach((p, idx) => {
      const lower = p.toLowerCase();
      if (!terms.every((t) => lower.includes(t))) return;
      const score = terms.reduce((s, t) => s + lower.split(t).length - 1, 0);
      hits.push({ path: e.path, paragraph: idx + 1, excerpt: p.replace(/\s+/g, " ").slice(0, 320), score });
    });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit).map(({ score: _s, ...h }) => h);
}

export interface Citation {
  path: string;
  quote: string;
}

// A citation is real when its quote appears in that library file (the same
// typography-insensitive check reviewers' quotes go through; "..." elides).
export function verifyCitation(c: Citation): string | null {
  const quote = c.quote?.trim() ?? "";
  if ((quote.match(/\S+/g) ?? []).length < 4) return `Quote for ${c.path} is too short to check (give at least 4 words, copied exactly).`;
  let text: string;
  try {
    text = readLibraryFile(c.path);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  const missing = findMissingQuotePieces(quote, text);
  return missing.length ? `Not found in ${c.path}: "${missing[0]}". Copy the quote exactly from the file.` : null;
}

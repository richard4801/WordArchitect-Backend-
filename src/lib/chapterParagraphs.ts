import { randomUUID } from "node:crypto";

// Splits plain manuscript text on blank-line boundaries into
// manuscript_chapters-shaped paragraph objects ({ id, text }) — the same
// convention chunkManuscriptText (manuscriptIngest.ts) joins paragraphs
// with when building a chunk's raw_text, so this is the inverse of that
// join. Shared between save_manuscript_scene (mcp/tools.ts) and the
// one-time backfill script (scripts/backfill-project-and-chapters.ts) so
// both paths reconstruct paragraphs identically.
export function splitIntoChapterParagraphs(rawText: string): { id: string; text: string }[] {
  return rawText
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((text) => ({ id: randomUUID(), text }));
}

// For a full-text replace of a saved chapter: a paragraph whose text is
// unchanged keeps its old object (id, inline comments, emphasis), so an edit
// that fixes one sentence doesn't wipe the comment threads on every other
// paragraph. Matched on whitespace-normalised text, each old paragraph used
// at most once.
export function carryOverParagraphs(
  oldParagraphs: Record<string, unknown>[],
  fresh: { id: string; text: string }[]
): { paragraphs: Record<string, unknown>[]; kept: number; changed: number } {
  const norm = (s: unknown) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");
  const pool = new Map<string, Record<string, unknown>[]>();
  for (const p of oldParagraphs) {
    const k = norm(p.text);
    if (!k) continue;
    pool.set(k, [...(pool.get(k) ?? []), p]);
  }
  let kept = 0;
  const paragraphs = fresh.map((p) => {
    const match = pool.get(norm(p.text))?.shift();
    if (match) {
      kept++;
      return match;
    }
    return p;
  });
  return { paragraphs, kept, changed: fresh.length - kept };
}

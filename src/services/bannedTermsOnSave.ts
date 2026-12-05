import { listBannedTerms } from "./bannedTerms.js";
import { enforceBannedTerms, findAllBannedSpans, type GhostEditorResult } from "./ghostEditor.js";
import { buildSystemPrompt } from "../routes/generateProse.js";

// Banned terms checked where text is SAVED, not only in Hanami's output
// (author's decision, 5 Dec). Ch 601 was saved with "I made myself" in it: the
// Ghost Editor only ever ran inside generate_prose_direct, so Claude's own
// stitched lines, the author's edits, edit_manuscript_chapter and the app's
// saves were never checked. Each save path now runs the same sentence-level
// editor on the final text before writing it and says what it changed.
// Deliberately NOT run on the editor's autosave (PATCH, fired every few
// seconds while the author types): rewriting text under the editor would fight
// the typing and spend a Sonnet call per pause. The app's explicit actions
// (save-scene, create chapter, sync-to-memory) are covered instead.
// If the editor itself fails, the save still happens with the text as given
// and the note says so: a failed check must never lose the author's save.

export function isBannedTermsOnSaveEnabled(): boolean {
  return (process.env.BANNED_TERMS_ON_SAVE ?? "on").toLowerCase() !== "off";
}

export interface SaveCleanDeps {
  listTerms?: (userId: string) => Promise<string[]>;
  enforce?: (text: string, terms: string[]) => Promise<GhostEditorResult>;
  enabled?: boolean;
}

const SAVE_SYSTEM_PROMPT = () =>
  buildSystemPrompt("(Rewriting one sentence of already-accepted manuscript text so it avoids a banned phrase; keep everything else exactly as it is.)", null);

async function defaultListTerms(userId: string): Promise<string[]> {
  return (await listBannedTerms(userId)).map((t) => t.term);
}

async function defaultEnforce(text: string, terms: string[]): Promise<GhostEditorResult> {
  return enforceBannedTerms({ text, bannedTerms: terms, systemPrompt: SAVE_SYSTEM_PROMPT() });
}

export interface SaveCleanResult {
  text: string;
  changed: boolean;
  // Plain sentence for the caller to show; "" when nothing was found.
  note: string;
}

function describe(result: GhostEditorResult): { changed: boolean; note: string } {
  const fixed = result.corrections.flatMap((c) => c.spots ?? []).filter((s) => s.resolved);
  const unresolved = result.corrections.filter((c) => !c.resolved);
  const terms = [...new Set(result.corrections.flatMap((c) => c.bannedTermsFound))];
  if (!result.corrections.length) return { changed: false, note: "" };
  const parts = [`Banned terms found at save (${terms.join(", ")}):`];
  if (fixed.length) parts.push(`${fixed.length} sentence(s) rewritten: ${fixed.map((s) => `"${s.sentenceBefore}" → "${s.sentenceAfter}"`).join("; ")}.`);
  if (unresolved.length) parts.push(`WARNING: ${unresolved.length} paragraph(s) still contain a banned term after the editor's attempts and were saved as they were; fix them by hand.`);
  return { changed: fixed.length > 0, note: parts.join(" ") };
}

export async function cleanTextForSave(userId: string, text: string, deps: SaveCleanDeps = {}): Promise<SaveCleanResult> {
  if (!(deps.enabled ?? isBannedTermsOnSaveEnabled())) return { text, changed: false, note: "" };
  try {
    const terms = await (deps.listTerms ?? defaultListTerms)(userId);
    if (!terms.length || findAllBannedSpans(text, terms).length === 0) return { text, changed: false, note: "" };
    const result = await (deps.enforce ?? defaultEnforce)(text, terms);
    const { changed, note } = describe(result);
    return { text: result.finalText, changed, note };
  } catch (err) {
    console.error("banned-terms check at save failed:", err);
    return { text, changed: false, note: `WARNING: the banned-terms check failed (${err instanceof Error ? err.message : String(err)}); saved as given.` };
  }
}

// The editor's paragraph objects (ids, comments) are kept; only the text of a
// paragraph holding a banned term is replaced.
export async function cleanParagraphsForSave<P extends { text?: unknown }>(
  userId: string,
  paragraphs: P[],
  deps: SaveCleanDeps = {}
): Promise<{ paragraphs: P[]; changed: boolean; note: string }> {
  if (!(deps.enabled ?? isBannedTermsOnSaveEnabled())) return { paragraphs, changed: false, note: "" };
  let terms: string[];
  try {
    terms = await (deps.listTerms ?? defaultListTerms)(userId);
  } catch (err) {
    console.error("banned-terms check at save failed:", err);
    return { paragraphs, changed: false, note: "WARNING: the banned-terms check failed; saved as given." };
  }
  if (!terms.length) return { paragraphs, changed: false, note: "" };
  const notes: string[] = [];
  let changed = false;
  const out: P[] = [];
  for (const p of paragraphs) {
    const text = typeof p.text === "string" ? p.text : "";
    if (!text || findAllBannedSpans(text, terms).length === 0) {
      out.push(p);
      continue;
    }
    const r = await cleanTextForSave(userId, text, { ...deps, listTerms: async () => terms });
    if (r.note) notes.push(r.note);
    if (r.changed) changed = true;
    out.push({ ...p, text: r.text });
  }
  return { paragraphs: out, changed, note: notes.join(" ") };
}

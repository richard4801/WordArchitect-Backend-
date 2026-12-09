import { getSupabaseClient } from "../lib/supabaseClient.js";
import { truncateToTokenBudget } from "../lib/tokenBudget.js";
import { renderTargets, type StyleTargets } from "../lib/styleMetrics.js";

// A book's agreed writing style (books.style_guide, set by New Project Setup
// or update_project_style) and its measured targets (books.style_targets,
// migration 039). Author's decision, 5 Dec: the style is used by Hanami and
// the reviewers, and for its book it REPLACES the writer's personal Writing
// Voice (which stays the default for books without a style). The measured
// targets (9 Dec) apply whichever of the two is in use.

// One narrator's voice bible, rules only (examples are stripped, see
// styleForHanami), fits in this.
export const BOOK_STYLE_TOKEN_BUDGET = 1200;

// What Hanami gets from a book's style (LEARNINGS 2026-12-09): the voice
// bible's "Like this:" example sentences are removed, because Hanami copies
// concrete examples into the scene as events (an elbow to the jaw, a knife);
// and when the style holds several narrators' voices ("Narrator: X." sections
// split by ---), only the voice of a narrator named in the call is sent, so
// one narrator's rules can't crowd out or cut off the other's. With no
// narrator named, every voice is sent.
export function stripVoiceExamples(text: string): string {
  return text.replace(/^[ \t]*Like this:.*(?:\r?\n|$)/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

export function selectNarratorVoices(guide: string, hint: string | null | undefined): string {
  const sections = guide.split(/\n\s*-{3,}\s*\n/);
  if (sections.length < 2 || !hint) return guide;
  const named = sections.map((s) => ({ s, name: s.match(/^\s*Narrator:\s*([^.\n]+)\./)?.[1]?.trim() ?? null }));
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const picked = named.filter((x) => x.name && new RegExp(`(?<![\\p{L}])${esc(x.name)}(?![\\p{L}])`, "u").test(hint));
  if (picked.length === 0) return guide;
  // Sections without a narrator line (shared rules) always go along.
  return named.filter((x) => !x.name || picked.includes(x)).map((x) => x.s).join("\n\n---\n\n");
}

// The narrator named in the call's own text: the "Narrator: X" / "NARRATOR: X"
// line Claude writes into compiledContext, else the whole text as the hint.
export function narratorHint(text: string): string {
  const m = text.match(/narrator\s*[:\-]\s*([^\n,.(]+)/i);
  return m ? m[1]!.trim() : text;
}

export function styleForHanami(guide: string, hint?: string | null): string {
  return stripVoiceExamples(selectNarratorVoices(guide, hint ?? null));
}

export interface BookStyle {
  guide: string | null;
  targets: StyleTargets | null;
  // A short approved passage in the voice (voice studio, migration 040).
  anchor?: string | null;
}

export async function getBookStyle(bookId: string): Promise<BookStyle> {
  const withAnchor = await getSupabaseClient().from("books").select("style_guide, style_targets, voice_anchor").eq("id", bookId).maybeSingle();
  if (!withAnchor.error) {
    const d = withAnchor.data;
    const t = (d?.style_targets as StyleTargets | null | undefined) ?? null;
    return {
      guide: (d?.style_guide as string | null | undefined)?.trim() || null,
      targets: t && t.ranges ? t : null,
      anchor: (d?.voice_anchor as string | null | undefined)?.trim() || null,
    };
  }
  // voice_anchor missing (migration 040 not run yet): read without it.
  const { data, error } = await getSupabaseClient().from("books").select("style_guide, style_targets").eq("id", bookId).maybeSingle();
  if (error) {
    // A column missing (migration 038 or 039 not run yet): fall back to the
    // older column alone, then to nothing. Never a failure for drafting.
    if (/style_targets/.test(error.message)) {
      return { guide: await getBookStyleGuideOnly(bookId), targets: null };
    }
    if (/style_guide/.test(error.message)) return { guide: null, targets: null };
    throw new Error(`Failed to read the book's style: ${error.message}`);
  }
  const guide = (data?.style_guide as string | null | undefined)?.trim() || null;
  const targets = (data?.style_targets as StyleTargets | null | undefined) ?? null;
  return { guide, targets: targets && targets.ranges ? targets : null };
}

async function getBookStyleGuideOnly(bookId: string): Promise<string | null> {
  const { data, error } = await getSupabaseClient().from("books").select("style_guide").eq("id", bookId).maybeSingle();
  if (error) return null;
  return (data?.style_guide as string | null | undefined)?.trim() || null;
}

export async function getBookStyleGuide(bookId: string): Promise<string | null> {
  return (await getBookStyle(bookId)).guide;
}

export async function getBookStyleTargets(bookId: string): Promise<StyleTargets | null> {
  return (await getBookStyle(bookId)).targets;
}

export async function saveBookStyleTargets(bookId: string, targets: StyleTargets | null): Promise<void> {
  const { error } = await getSupabaseClient().from("books").update({ style_targets: targets, updated_at: new Date().toISOString() }).eq("id", bookId);
  if (error) throw new Error(`Failed to save the style targets: ${error.message}`);
}

export function buildBookStyleSection(styleGuide: string | null, hint?: string | null): string {
  if (!styleGuide) return "";
  return truncateToTokenBudget(`## This Book's Style — Write In This Style\n\n${styleForHanami(styleGuide, hint)}`, BOOK_STYLE_TOKEN_BUDGET);
}

export const VOICE_ANCHOR_TOKEN_BUDGET = 500;

export function buildAnchorSection(anchor: string | null | undefined): string {
  if (!anchor) return "";
  return truncateToTokenBudget(
    `## The Voice, Heard — Match Its Rhythm and Attitude, Never Its Content\n\nA passage the author approved in this book's voice. Copy how it moves (sentence rhythm, what the narrator notices, how they judge it); never reuse its events, names, objects or lines.\n\n[EXAMPLE START]\n${anchor}\n[EXAMPLE END]`,
    VOICE_ANCHOR_TOKEN_BUDGET
  );
}

export function buildTargetsSection(targets: StyleTargets | null): string {
  if (!targets) return "";
  return `## Measured Style Targets — Hit These Numbers\n\n${renderTargets(targets)}`;
}

// Text of chapters (editor content), paragraphs separated by blank lines, for
// measuring a source passage.
export async function loadChaptersText(bookId: string, chapterNumbers: number[]): Promise<string> {
  const { data, error } = await getSupabaseClient()
    .from("manuscript_chapters")
    .select("number, paragraphs")
    .eq("book_id", bookId)
    .in("number", chapterNumbers)
    .order("number");
  if (error) throw new Error(`Failed to load chapters: ${error.message}`);
  return (data ?? [])
    .flatMap((c) => ((c.paragraphs ?? []) as { text?: string }[]).map((p) => (p.text ?? "").trim()))
    .filter(Boolean)
    .join("\n\n");
}

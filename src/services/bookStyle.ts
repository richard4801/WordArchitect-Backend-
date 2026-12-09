import { getSupabaseClient } from "../lib/supabaseClient.js";
import { truncateToTokenBudget } from "../lib/tokenBudget.js";
import { renderTargets, type StyleTargets } from "../lib/styleMetrics.js";

// A book's agreed writing style (books.style_guide, set by New Project Setup
// or update_project_style) and its measured targets (books.style_targets,
// migration 039). Author's decision, 5 Dec: the style is used by Hanami and
// the reviewers, and for its book it REPLACES the writer's personal Writing
// Voice (which stays the default for books without a style). The measured
// targets (9 Dec) apply whichever of the two is in use.

export const BOOK_STYLE_TOKEN_BUDGET = 600;

export interface BookStyle {
  guide: string | null;
  targets: StyleTargets | null;
}

export async function getBookStyle(bookId: string): Promise<BookStyle> {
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

export function buildBookStyleSection(styleGuide: string | null): string {
  if (!styleGuide) return "";
  return truncateToTokenBudget(`## This Book's Style — Write In This Style\n\n${styleGuide}`, BOOK_STYLE_TOKEN_BUDGET);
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

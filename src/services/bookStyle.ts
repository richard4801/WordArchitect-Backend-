import { getSupabaseClient } from "../lib/supabaseClient.js";
import { truncateToTokenBudget } from "../lib/tokenBudget.js";

// A book's agreed writing style (books.style_guide, set by New Project Setup
// or update_project_style). Author's decision, 5 Dec: it is used by Hanami and
// the reviewers, and for its book it REPLACES the writer's personal Writing
// Voice (which stays the default for books without a style).

export const BOOK_STYLE_TOKEN_BUDGET = 600;

export async function getBookStyleGuide(bookId: string): Promise<string | null> {
  const { data, error } = await getSupabaseClient().from("books").select("style_guide").eq("id", bookId).maybeSingle();
  if (error) {
    // Column missing (migration 038 not run yet): no book style, not a failure.
    if (/style_guide/.test(error.message)) return null;
    throw new Error(`Failed to read the book's style: ${error.message}`);
  }
  const s = (data?.style_guide as string | null | undefined)?.trim();
  return s ? s : null;
}

export function buildBookStyleSection(styleGuide: string | null): string {
  if (!styleGuide) return "";
  return truncateToTokenBudget(`## This Book's Style — Write In This Style\n\n${styleGuide}`, BOOK_STYLE_TOKEN_BUDGET);
}


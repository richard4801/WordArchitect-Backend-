import { Router, type Request, type Response } from "express";
import { cleanTextForSave, cleanParagraphsForSave } from "../services/bannedTermsOnSave.js";
import { getSupabaseClient } from "../lib/supabaseClient.js";
import { ingestManuscriptText } from "../services/manuscriptIngest.js";
import { splitIntoChapterParagraphs, carryOverParagraphs } from "../lib/chapterParagraphs.js";
import { VALID_BEAT_STATUSES } from "../types/domain.js";
import type { BeatStatus } from "../types/domain.js";

export class ManuscriptChapterNotFoundError extends Error {
  constructor(bookId: string, chapterNumber: number) {
    super(
      `No manuscript_chapters row exists for book ${bookId}, chapter ${chapterNumber} — nothing to edit. Use save_manuscript_scene to create it first.`
    );
    this.name = "ManuscriptChapterNotFoundError";
  }
}

export const manuscriptChaptersRouter = Router();

function isParagraphsArray(value: unknown): value is Record<string, unknown>[] {
  return (
    Array.isArray(value) &&
    value.every((item) => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) return false;
      const paragraph = item as Record<string, unknown>;
      return typeof paragraph.id === "string" && typeof paragraph.text === "string";
    })
  );
}

// ============================================================================
// Parts (light chapter grouping — matches the frontend's ManuscriptPart)
// ============================================================================

// GET /api/v1/manuscript/parts?bookId=
manuscriptChaptersRouter.get("/manuscript/parts", async (req: Request, res: Response) => {
  const bookId = req.query.bookId;
  if (typeof bookId !== "string" || bookId.trim() === "") {
    res.status(400).json({ error: "bookId query parameter is required." });
    return;
  }

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("manuscript_parts")
    .select("*")
    .eq("book_id", bookId)
    .order("order_index", { ascending: true });

  if (error) {
    res.status(502).json({ error: "Failed to list manuscript parts." });
    return;
  }
  res.json({ parts: data });
});

// POST /api/v1/manuscript/parts
manuscriptChaptersRouter.post("/manuscript/parts", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (typeof body.bookId !== "string" || body.bookId.trim() === "") {
    res.status(400).json({ error: "bookId is required and must be a non-empty string." });
    return;
  }
  if (typeof body.title !== "string" || body.title.trim() === "") {
    res.status(400).json({ error: "title is required and must be a non-empty string." });
    return;
  }
  if (body.orderIndex !== undefined && typeof body.orderIndex !== "number") {
    res.status(400).json({ error: "orderIndex must be a number." });
    return;
  }

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("manuscript_parts")
    .insert({ book_id: body.bookId, title: body.title, order_index: body.orderIndex ?? 0 })
    .select("*")
    .single();

  if (error) {
    console.error("manuscript part creation failed:", error);
    res.status(502).json({ error: "Failed to create manuscript part." });
    return;
  }
  res.status(201).json({ part: data });
});

// PATCH /api/v1/manuscript/parts/:id
manuscriptChaptersRouter.patch("/manuscript/parts/:id", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const payload: Record<string, unknown> = {};

  if (body.title !== undefined) {
    if (typeof body.title !== "string" || body.title.trim() === "") {
      res.status(400).json({ error: "title must be a non-empty string." });
      return;
    }
    payload.title = body.title;
  }
  if (body.orderIndex !== undefined) {
    if (typeof body.orderIndex !== "number") {
      res.status(400).json({ error: "orderIndex must be a number." });
      return;
    }
    payload.order_index = body.orderIndex;
  }
  if (Object.keys(payload).length === 0) {
    res.status(400).json({ error: "No updatable fields were provided." });
    return;
  }

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("manuscript_parts")
    .update(payload)
    .eq("id", req.params.id)
    .select("*")
    .maybeSingle();

  if (error) {
    res.status(502).json({ error: "Failed to update manuscript part." });
    return;
  }
  if (!data) {
    res.status(404).json({ error: `No manuscript part found with id ${req.params.id}.` });
    return;
  }
  res.json({ part: data });
});

// DELETE /api/v1/manuscript/parts/:id — chapters referencing this part have
// part_id set to NULL (ON DELETE SET NULL), never deleted as a side effect.
manuscriptChaptersRouter.delete("/manuscript/parts/:id", async (req: Request, res: Response) => {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("manuscript_parts")
    .delete()
    .eq("id", req.params.id)
    .select("id")
    .maybeSingle();

  if (error) {
    res.status(502).json({ error: "Failed to delete manuscript part." });
    return;
  }
  if (!data) {
    res.status(404).json({ error: `No manuscript part found with id ${req.params.id}.` });
    return;
  }
  res.status(204).end();
});

// ============================================================================
// Chapters — the rich-editor source of truth
// ============================================================================

// GET /api/v1/manuscript/chapters?bookId= — metadata only (no paragraphs),
// for a chapter list/navigation view. Use GET /manuscript/chapters/:id for
// full content.
manuscriptChaptersRouter.get("/manuscript/chapters", async (req: Request, res: Response) => {
  const bookId = req.query.bookId;
  if (typeof bookId !== "string" || bookId.trim() === "") {
    res.status(400).json({ error: "bookId query parameter is required." });
    return;
  }

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("manuscript_chapters")
    .select(
      "id, user_id, book_id, part_id, number, title, heading, complete, synced_to_memory_at, content_updated_at, created_at, updated_at"
    )
    .eq("book_id", bookId)
    .order("number", { ascending: true });

  if (error) {
    res.status(502).json({ error: "Failed to list manuscript chapters." });
    return;
  }
  res.json({ chapters: data });
});

// GET /api/v1/manuscript/chapters/:id — full content, including paragraphs
// and its scene markers.
manuscriptChaptersRouter.get("/manuscript/chapters/:id", async (req: Request, res: Response) => {
  const supabase = getSupabaseClient();
  const { data: chapter, error } = await supabase
    .from("manuscript_chapters")
    .select("*")
    .eq("id", req.params.id)
    .maybeSingle();

  if (error) {
    res.status(502).json({ error: "Failed to fetch manuscript chapter." });
    return;
  }
  if (!chapter) {
    res.status(404).json({ error: `No manuscript chapter found with id ${req.params.id}.` });
    return;
  }

  const { data: scenes, error: scenesError } = await supabase
    .from("manuscript_scenes")
    .select("*")
    .eq("chapter_id", req.params.id)
    .order("order_index", { ascending: true });

  if (scenesError) {
    res.status(502).json({ error: "Failed to fetch chapter's scenes." });
    return;
  }

  res.json({ chapter, scenes });
});

// POST /api/v1/manuscript/chapters
manuscriptChaptersRouter.post("/manuscript/chapters", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;

  if (typeof body.userId !== "string" || body.userId.trim() === "") {
    res.status(400).json({ error: "userId is required and must be a non-empty string." });
    return;
  }
  if (typeof body.bookId !== "string" || body.bookId.trim() === "") {
    res.status(400).json({ error: "bookId is required and must be a non-empty string." });
    return;
  }
  if (typeof body.number !== "number" || !Number.isInteger(body.number) || body.number < 1) {
    res.status(400).json({ error: "number is required and must be a positive integer." });
    return;
  }
  if (body.partId !== undefined && body.partId !== null && typeof body.partId !== "string") {
    res.status(400).json({ error: "partId must be a string." });
    return;
  }
  if (body.paragraphs !== undefined && !isParagraphsArray(body.paragraphs)) {
    res.status(400).json({ error: "paragraphs must be an array of { id, text, ... } objects." });
    return;
  }

  const supabase = getSupabaseClient();
  const cleanedParagraphs = body.paragraphs
    ? await cleanParagraphsForSave(body.userId as string, body.paragraphs as { text?: unknown }[])
    : { paragraphs: [], changed: false, note: "" };
  const { data, error } = await supabase
    .from("manuscript_chapters")
    .insert({
      user_id: body.userId,
      book_id: body.bookId,
      part_id: body.partId ?? null,
      number: body.number,
      title: typeof body.title === "string" ? body.title : null,
      heading: typeof body.heading === "string" ? body.heading : null,
      complete: typeof body.complete === "boolean" ? body.complete : false,
      paragraphs: cleanedParagraphs.paragraphs,
    })
    .select("*")
    .single();

  if (error) {
    if (error.code === "23505") {
      res.status(409).json({ error: `Chapter ${body.number} already exists for this book.` });
      return;
    }
    console.error("manuscript chapter creation failed:", error);
    res.status(502).json({ error: "Failed to create manuscript chapter." });
    return;
  }
  res.status(201).json({ chapter: data, bannedTermsNote: cleanedParagraphs.note });
});

// PATCH /api/v1/manuscript/chapters/:id — this is the editor's autosave
// endpoint. Cheap and fast: it only ever touches this row, never
// manuscript_chunks/embeddings — see POST .../sync-to-memory for that.
manuscriptChaptersRouter.patch("/manuscript/chapters/:id", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const payload: Record<string, unknown> = {};

  if (body.partId !== undefined) {
    if (body.partId !== null && typeof body.partId !== "string") {
      res.status(400).json({ error: "partId must be a string or null." });
      return;
    }
    payload.part_id = body.partId;
  }
  if (body.number !== undefined) {
    if (typeof body.number !== "number" || !Number.isInteger(body.number) || body.number < 1) {
      res.status(400).json({ error: "number must be a positive integer." });
      return;
    }
    payload.number = body.number;
  }
  if (body.title !== undefined) {
    if (body.title !== null && typeof body.title !== "string") {
      res.status(400).json({ error: "title must be a string." });
      return;
    }
    payload.title = body.title;
  }
  if (body.heading !== undefined) {
    if (body.heading !== null && typeof body.heading !== "string") {
      res.status(400).json({ error: "heading must be a string." });
      return;
    }
    payload.heading = body.heading;
  }
  if (body.complete !== undefined) {
    if (typeof body.complete !== "boolean") {
      res.status(400).json({ error: "complete must be a boolean." });
      return;
    }
    payload.complete = body.complete;
  }
  if (body.paragraphs !== undefined) {
    if (!isParagraphsArray(body.paragraphs)) {
      res.status(400).json({ error: "paragraphs must be an array of { id, text, ... } objects." });
      return;
    }
    payload.paragraphs = body.paragraphs;
    // Only bumped when paragraphs are actually part of this update — a
    // plain title/heading/complete/part edit must NOT move this, since
    // it's specifically what sync-to-memory compares against
    // synced_to_memory_at to decide whether a resync is actually needed.
    payload.content_updated_at = new Date().toISOString();
  }
  if (Object.keys(payload).length === 0) {
    res.status(400).json({ error: "No updatable fields were provided." });
    return;
  }
  payload.updated_at = new Date().toISOString();

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("manuscript_chapters")
    .update(payload)
    .eq("id", req.params.id)
    .select("*")
    .maybeSingle();

  if (error) {
    if (error.code === "23505") {
      res.status(409).json({ error: `Chapter ${payload.number} already exists for this book.` });
      return;
    }
    console.error("manuscript chapter update failed:", error);
    res.status(502).json({ error: "Failed to update manuscript chapter." });
    return;
  }
  if (!data) {
    res.status(404).json({ error: `No manuscript chapter found with id ${req.params.id}.` });
    return;
  }
  res.json({ chapter: data });
});

// Replaces (not appends) an already-saved chapter's editor content with
// corrected text, addressed by bookId+chapterNumber rather than the
// manuscript_chapters row id (the MCP/Chat Assistant addressing scheme
// every other chapter-facing tool already uses -- see get_manuscript_
// chapter, save_manuscript_scene). This is the "fix something already
// saved" counterpart to save_manuscript_scene's append-only behavior and
// sync-to-memory's "replace Deep Past memory from current paragraphs"
// behavior: this one replaces the EDITOR's own paragraphs from rawText,
// nothing else.
//
// Deliberately requires the chapter to already exist -- editing content
// that was never saved isn't this tool's job (that's save_manuscript_
// scene, which creates the row). Deliberately does NOT touch
// manuscript_chunks/Deep Past retrieval memory, the same restraint the
// autosave PATCH route above already exercises for every other paragraph
// edit -- a correction here goes stale in retrieval until the writer (or
// a future MCP tool) explicitly resyncs via the existing sync-to-memory
// action, exactly the same as any other editor edit today.
//
// Regenerates every paragraph object from scratch via
// splitIntoChapterParagraphs, the same helper save_manuscript_scene's
// append path and bulk-import already use -- which means any existing
// per-paragraph metadata (inline comment threads, emphasis) on THIS
// chapter is not preserved across the edit. Nothing elsewhere in this
// codebase preserves that metadata across a full-paragraph rebuild either
// (bulk-import and save-scene's append both mint fresh paragraph objects
// too), so this doesn't introduce a new inconsistency -- it's a real,
// known limitation of a full-text replace rather than a true diff-based
// edit, worth knowing before using this on a chapter with real inline
// comments.
export async function editManuscriptChapterContent(
  bookId: string,
  chapterNumber: number,
  rawText: string
): Promise<{ paragraphCount: number; kept: number; changed: number; bannedTermsNote: string; memoryNote: string }> {
  const supabase = getSupabaseClient();
  const { data: existing, error: fetchErr } = await supabase
    .from("manuscript_chapters")
    .select("id, user_id, paragraphs")
    .eq("book_id", bookId)
    .eq("number", chapterNumber)
    .maybeSingle();
  if (fetchErr) throw new Error(`Failed to look up chapter: ${fetchErr.message}`);
  if (!existing) throw new ManuscriptChapterNotFoundError(bookId, chapterNumber);

  const cleaned = await cleanTextForSave(existing.user_id as string, rawText);
  // Unchanged paragraphs keep their ids and inline comments.
  const { paragraphs, kept, changed } = carryOverParagraphs(
    (existing.paragraphs ?? []) as Record<string, unknown>[],
    splitIntoChapterParagraphs(cleaned.text)
  );
  if (paragraphs.length === 0) throw new Error("The corrected chapter text is empty; nothing was changed.");
  const now = new Date().toISOString();
  const { error: updateErr } = await supabase
    .from("manuscript_chapters")
    .update({ paragraphs, content_updated_at: now, updated_at: now })
    .eq("id", existing.id);
  if (updateErr) throw new Error(`Failed to update chapter content: ${updateErr.message}`);

  // Bring the AI's memory of this chapter up to date too (10 Dec: an edit used
  // to leave manuscript_chunks stale, so reading the chapter back showed the
  // old text and Hanami's retrieval kept quoting it). New chunks are written
  // first and the old ones deleted after, so a failure keeps the old memory
  // rather than leaving none; the edit itself is already saved either way.
  let memoryNote = "";
  try {
    const { data: oldChunks, error: oldErr } = await supabase
      .from("manuscript_chunks")
      .select("id")
      .eq("book_id", bookId)
      .eq("chapter_number", chapterNumber);
    if (oldErr) throw new Error(oldErr.message);
    const text = paragraphs.map((p) => (typeof p.text === "string" ? p.text : "")).filter((t) => t.trim()).join("\n\n");
    await ingestManuscriptText({ userId: existing.user_id as string, bookId, chapterNumber, rawText: text, startingSceneOrder: 1 });
    const oldIds = (oldChunks ?? []).map((c) => c.id as string);
    for (let k = 0; k < oldIds.length; k += 100) {
      const { error: delErr } = await supabase.from("manuscript_chunks").delete().in("id", oldIds.slice(k, k + 100));
      if (delErr) throw new Error(delErr.message);
    }
    await supabase.from("manuscript_chapters").update({ synced_to_memory_at: new Date().toISOString() }).eq("id", existing.id);
    memoryNote = "The AI's memory of this chapter was updated to the new text.";
  } catch (err) {
    memoryNote = `WARNING: the chapter was saved, but updating the AI's memory of it failed (${err instanceof Error ? err.message : String(err)}); the app's "sync to memory" action will retry it.`;
  }

  return { paragraphCount: paragraphs.length, kept, changed, bannedTermsNote: cleaned.note, memoryNote };
}

// DELETE /api/v1/manuscript/chapters/:id — deletes this chapter's editor
// content, its scene markers and beats (ON DELETE CASCADE via their FKs to
// manuscript_chapters), AND its manuscript_chunks (Deep Past retrieval
// memory). manuscript_chunks has no FK to manuscript_chapters — it's
// matched by book_id + chapter number, not chapter_id — so it has to be
// deleted explicitly here rather than cascading automatically.
//
// Deliberately NOT treated like DELETE /books/:id, which never cascades
// into a book's Codex/notes/manuscript data: that non-cascading choice
// exists to stop a shallow "delete this project" action from silently
// wiping substantive, independent data underneath it. A chapter's chunks
// aren't independent data in that sense — they're a derived RAG index OF
// this exact chapter's content. Leaving them behind after the chapter
// itself is gone doesn't protect anything; it just lets deleted content
// keep quietly influencing future generations that should no longer be
// able to see it.
manuscriptChaptersRouter.delete("/manuscript/chapters/:id", async (req: Request, res: Response) => {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("manuscript_chapters")
    .delete()
    .eq("id", req.params.id)
    .select("id, book_id, number")
    .maybeSingle();

  if (error) {
    res.status(502).json({ error: "Failed to delete manuscript chapter." });
    return;
  }
  if (!data) {
    res.status(404).json({ error: `No manuscript chapter found with id ${req.params.id}.` });
    return;
  }

  const { error: chunkError } = await supabase
    .from("manuscript_chunks")
    .delete()
    .eq("book_id", data.book_id)
    .eq("chapter_number", data.number);

  if (chunkError) {
    // The chapter row is already gone at this point — surface the partial
    // failure clearly rather than a generic error, since the caller needs
    // to know memory cleanup didn't fully complete.
    console.error("Failed to delete manuscript_chunks after chapter deletion:", chunkError);
    res.status(502).json({
      error: "Chapter was deleted, but its manuscript memory could not be fully cleared. Please retry or check manually.",
    });
    return;
  }

  res.status(204).end();
});

// POST /api/v1/manuscript/chapters/:id/sync-to-memory — the explicit,
// writer-triggered bridge into Layer 2/3 memory. Reads this chapter's
// current paragraphs, joins them into plain text, DELETES any existing
// manuscript_chunks rows for this book_id + chapter number, then re-runs
// the normal chunk/embed/store pipeline against the fresh text. Replacing
// rather than appending means re-syncing an edited chapter can never leave
// stale/duplicate chunks from a previous draft sitting in Deep Past memory
// alongside the current one.
manuscriptChaptersRouter.post("/manuscript/chapters/:id/sync-to-memory", async (req: Request, res: Response) => {
  const supabase = getSupabaseClient();
  const { data: chapter, error: fetchError } = await supabase
    .from("manuscript_chapters")
    .select("*")
    .eq("id", req.params.id)
    .maybeSingle();

  if (fetchError) {
    res.status(502).json({ error: "Failed to fetch manuscript chapter." });
    return;
  }
  if (!chapter) {
    res.status(404).json({ error: `No manuscript chapter found with id ${req.params.id}.` });
    return;
  }

  // Real backend guard against redundant resyncs, not just a UI hint —
  // if this chapter was already synced and its paragraph text hasn't
  // changed since (content_updated_at, which only moves on an actual
  // paragraphs edit, not a title/heading/complete/part change), skip the
  // re-embed entirely rather than silently redoing (and re-billing) work
  // that wouldn't change anything. 200, not 201 — nothing was created.
  if (chapter.synced_to_memory_at) {
    const contentUpdatedAt = new Date((chapter.content_updated_at ?? chapter.updated_at) as string);
    const syncedAt = new Date(chapter.synced_to_memory_at as string);
    if (contentUpdatedAt <= syncedAt) {
      res.status(200).json({ alreadySynced: true, syncedAt: chapter.synced_to_memory_at });
      return;
    }
  }

  // Banned terms are fixed in the editor's text before it becomes memory; the
  // fixed paragraphs are written back so the editor shows what was saved.
  const cleanedSync = await cleanParagraphsForSave(chapter.user_id as string, (chapter.paragraphs ?? []) as Record<string, unknown>[]);
  if (cleanedSync.changed) {
    const { error: fixError } = await supabase
      .from("manuscript_chapters")
      .update({ paragraphs: cleanedSync.paragraphs, content_updated_at: new Date().toISOString() })
      .eq("id", chapter.id);
    if (fixError) {
      res.status(502).json({ error: `Failed to save the banned-term fixes: ${fixError.message}` });
      return;
    }
  }
  const paragraphs = cleanedSync.paragraphs;
  const rawText = paragraphs
    .map((p) => (typeof p.text === "string" ? p.text : ""))
    .filter((text) => text.trim() !== "")
    .join("\n\n");

  if (rawText.trim() === "") {
    res.status(400).json({ error: "This chapter has no paragraph text to sync." });
    return;
  }

  try {
    const { error: deleteError } = await supabase
      .from("manuscript_chunks")
      .delete()
      .eq("book_id", chapter.book_id)
      .eq("chapter_number", chapter.number);

    if (deleteError) {
      throw new Error(`Failed to clear previous chunks for this chapter: ${deleteError.message}`);
    }

    const chunks = await ingestManuscriptText({
      userId: chapter.user_id,
      bookId: chapter.book_id,
      chapterNumber: chapter.number,
      rawText,
      startingSceneOrder: 1,
    });

    const syncedAt = new Date().toISOString();
    await supabase.from("manuscript_chapters").update({ synced_to_memory_at: syncedAt }).eq("id", chapter.id);

    res.status(201).json({ chunks, syncedAt, bannedTermsNote: cleanedSync.note });
  } catch (error) {
    console.error("manuscript chapter sync-to-memory failed:", error);
    res.status(502).json({ error: "Failed to sync chapter into manuscript memory. Please try again." });
  }
});

// ============================================================================
// Scenes — lightweight navigation markers within a chapter
// ============================================================================

// GET /api/v1/manuscript/chapters/:chapterId/scenes
manuscriptChaptersRouter.get("/manuscript/chapters/:chapterId/scenes", async (req: Request, res: Response) => {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("manuscript_scenes")
    .select("*")
    .eq("chapter_id", req.params.chapterId)
    .order("order_index", { ascending: true });

  if (error) {
    res.status(502).json({ error: "Failed to list chapter scenes." });
    return;
  }
  res.json({ scenes: data });
});

// POST /api/v1/manuscript/chapters/:chapterId/scenes
manuscriptChaptersRouter.post("/manuscript/chapters/:chapterId/scenes", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;

  if (typeof body.title !== "string" || body.title.trim() === "") {
    res.status(400).json({ error: "title is required and must be a non-empty string." });
    return;
  }
  if (body.orderIndex !== undefined && typeof body.orderIndex !== "number") {
    res.status(400).json({ error: "orderIndex must be a number." });
    return;
  }

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("manuscript_scenes")
    .insert({ chapter_id: req.params.chapterId, title: body.title, order_index: body.orderIndex ?? 0 })
    .select("*")
    .single();

  if (error) {
    console.error("manuscript scene creation failed:", error);
    res.status(502).json({ error: "Failed to create scene." });
    return;
  }
  res.status(201).json({ scene: data });
});

// PATCH /api/v1/manuscript/scenes/:id
manuscriptChaptersRouter.patch("/manuscript/scenes/:id", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const payload: Record<string, unknown> = {};

  if (body.title !== undefined) {
    if (typeof body.title !== "string" || body.title.trim() === "") {
      res.status(400).json({ error: "title must be a non-empty string." });
      return;
    }
    payload.title = body.title;
  }
  if (body.orderIndex !== undefined) {
    if (typeof body.orderIndex !== "number") {
      res.status(400).json({ error: "orderIndex must be a number." });
      return;
    }
    payload.order_index = body.orderIndex;
  }
  if (Object.keys(payload).length === 0) {
    res.status(400).json({ error: "No updatable fields were provided." });
    return;
  }

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("manuscript_scenes")
    .update(payload)
    .eq("id", req.params.id)
    .select("*")
    .maybeSingle();

  if (error) {
    res.status(502).json({ error: "Failed to update scene." });
    return;
  }
  if (!data) {
    res.status(404).json({ error: `No scene found with id ${req.params.id}.` });
    return;
  }
  res.json({ scene: data });
});

// DELETE /api/v1/manuscript/scenes/:id
manuscriptChaptersRouter.delete("/manuscript/scenes/:id", async (req: Request, res: Response) => {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("manuscript_scenes")
    .delete()
    .eq("id", req.params.id)
    .select("id")
    .maybeSingle();

  if (error) {
    res.status(502).json({ error: "Failed to delete scene." });
    return;
  }
  if (!data) {
    res.status(404).json({ error: `No scene found with id ${req.params.id}.` });
    return;
  }
  res.status(204).end();
});

// ============================================================================
// Beats — Outliner cards under a chapter (Acts -> Chapters -> Beats). See
// GET /api/v1/outline/beats (src/routes/outline.ts) for the whole-book
// board view; these are the per-chapter CRUD endpoints, e.g. for the
// editor's own "Outline" side-panel tab.
// ============================================================================

// GET /api/v1/manuscript/chapters/:chapterId/beats
manuscriptChaptersRouter.get("/manuscript/chapters/:chapterId/beats", async (req: Request, res: Response) => {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("chapter_beats")
    .select("*")
    .eq("chapter_id", req.params.chapterId)
    .order("order_index", { ascending: true });

  if (error) {
    res.status(502).json({ error: "Failed to list chapter beats." });
    return;
  }
  res.json({ beats: data });
});

// POST /api/v1/manuscript/chapters/:chapterId/beats
manuscriptChaptersRouter.post("/manuscript/chapters/:chapterId/beats", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;

  if (typeof body.title !== "string" || body.title.trim() === "") {
    res.status(400).json({ error: "title is required and must be a non-empty string." });
    return;
  }
  if (body.outlineText !== undefined && typeof body.outlineText !== "string") {
    res.status(400).json({ error: "outlineText must be a string." });
    return;
  }
  if (body.orderIndex !== undefined && typeof body.orderIndex !== "number") {
    res.status(400).json({ error: "orderIndex must be a number." });
    return;
  }
  if (body.status !== undefined && !VALID_BEAT_STATUSES.includes(body.status as BeatStatus)) {
    res.status(400).json({ error: `status must be one of: ${VALID_BEAT_STATUSES.join(", ")}.` });
    return;
  }

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("chapter_beats")
    .insert({
      chapter_id: req.params.chapterId,
      title: body.title,
      outline_text: body.outlineText ?? "",
      order_index: body.orderIndex ?? 0,
      status: body.status ?? "not_started",
    })
    .select("*")
    .single();

  if (error) {
    console.error("chapter beat creation failed:", error);
    res.status(502).json({ error: "Failed to create beat." });
    return;
  }
  res.status(201).json({ beat: data });
});

// PATCH /api/v1/manuscript/beats/:id
manuscriptChaptersRouter.patch("/manuscript/beats/:id", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const payload: Record<string, unknown> = {};

  if (body.title !== undefined) {
    if (typeof body.title !== "string" || body.title.trim() === "") {
      res.status(400).json({ error: "title must be a non-empty string." });
      return;
    }
    payload.title = body.title;
  }
  if (body.outlineText !== undefined) {
    if (typeof body.outlineText !== "string") {
      res.status(400).json({ error: "outlineText must be a string." });
      return;
    }
    payload.outline_text = body.outlineText;
  }
  if (body.orderIndex !== undefined) {
    if (typeof body.orderIndex !== "number") {
      res.status(400).json({ error: "orderIndex must be a number." });
      return;
    }
    payload.order_index = body.orderIndex;
  }
  if (body.status !== undefined) {
    if (!VALID_BEAT_STATUSES.includes(body.status as BeatStatus)) {
      res.status(400).json({ error: `status must be one of: ${VALID_BEAT_STATUSES.join(", ")}.` });
      return;
    }
    payload.status = body.status;
  }
  if (body.linkedToManuscript !== undefined) {
    if (typeof body.linkedToManuscript !== "boolean") {
      res.status(400).json({ error: "linkedToManuscript must be a boolean." });
      return;
    }
    payload.linked_to_manuscript = body.linkedToManuscript;
  }
  if (Object.keys(payload).length === 0) {
    res.status(400).json({ error: "No updatable fields were provided." });
    return;
  }
  payload.updated_at = new Date().toISOString();

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("chapter_beats")
    .update(payload)
    .eq("id", req.params.id)
    .select("*")
    .maybeSingle();

  if (error) {
    res.status(502).json({ error: "Failed to update beat." });
    return;
  }
  if (!data) {
    res.status(404).json({ error: `No beat found with id ${req.params.id}.` });
    return;
  }
  res.json({ beat: data });
});

// DELETE /api/v1/manuscript/beats/:id
manuscriptChaptersRouter.delete("/manuscript/beats/:id", async (req: Request, res: Response) => {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("chapter_beats")
    .delete()
    .eq("id", req.params.id)
    .select("id")
    .maybeSingle();

  if (error) {
    res.status(502).json({ error: "Failed to delete beat." });
    return;
  }
  if (!data) {
    res.status(404).json({ error: `No beat found with id ${req.params.id}.` });
    return;
  }
  res.status(204).end();
});

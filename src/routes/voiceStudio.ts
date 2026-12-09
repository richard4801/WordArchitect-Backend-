import { Router, type Request, type Response } from "express";
import { renameBookCharacters, deleteDraftVoiceBible, validateRenames, RenameError } from "../services/characterRename.js";
import { getVoiceStudio, VoiceStudioError } from "../services/voiceStudio.js";

// Voice studio REST surface (see CLAUDE.md "Voice Studio"). The studio itself
// runs over MCP; these routes let the author (or a fix session) read it and
// carry approved voices through a cast rename without re-approval.
export const voiceStudioRouter = Router();

function fail(res: Response, err: unknown) {
  if (err instanceof RenameError || err instanceof VoiceStudioError) return res.status(400).json({ error: err.message });
  return res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
}

// GET /api/v1/voice-studio?bookId= → { bibles: [... with auditions] }
voiceStudioRouter.get("/voice-studio", async (req: Request, res: Response) => {
  const bookId = typeof req.query.bookId === "string" ? req.query.bookId : "";
  if (!bookId) return res.status(400).json({ error: "bookId is required." });
  try {
    const { bibles } = await getVoiceStudio(bookId);
    return res.json({ bibles });
  } catch (err) {
    return fail(res, err);
  }
});

// POST /api/v1/books/:id/rename-characters
// { renames: [{ from, to }], bibleIds: [..], codex?: boolean } → { report }
voiceStudioRouter.post("/books/:id/rename-characters", async (req: Request, res: Response) => {
  try {
    const renames = validateRenames(req.body?.renames);
    const bibleIds = Array.isArray(req.body?.bibleIds) ? (req.body.bibleIds as unknown[]).filter((x): x is string => typeof x === "string") : [];
    const report = await renameBookCharacters({ bookId: req.params.id!, renames, bibleIds, codex: req.body?.codex !== false });
    return res.json({ report });
  } catch (err) {
    return fail(res, err);
  }
});

// DELETE /api/v1/voice-studio/bibles/:id → drafts only
voiceStudioRouter.delete("/voice-studio/bibles/:id", async (req: Request, res: Response) => {
  try {
    const deleted = await deleteDraftVoiceBible(req.params.id!);
    return res.json({ deleted });
  } catch (err) {
    return fail(res, err);
  }
});

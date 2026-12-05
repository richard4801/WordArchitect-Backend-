import { Router, type Request, type Response } from "express";
import { PROCESS_VERSION, STEPS } from "../process/drafting.js";
import { renderProcessMarkdown, renderInstructions, SKILL_FILES, getSkillFile } from "../process/render.js";
import { getChapterWorkflow } from "../services/chapterWorkflow.js";
import { CRAFT_SKILL_KEYS, renderGuide } from "../skills/guides.js";
import { getSkill } from "../skills/registry.js";
import type { SkillKey } from "../skills/types.js";

// The drafting process and the Claude-side skill files, served from one
// source (src/process/). See CLAUDE.md "Drafting Process Module".
export const processRouter = Router();

// GET /api/v1/process            → the human document (text/markdown)
// GET /api/v1/process?format=json → { version, steps, instructions, markdown }
processRouter.get("/process", (req: Request, res: Response) => {
  if (req.query.format === "json") {
    res.json({ version: PROCESS_VERSION, steps: STEPS, instructions: renderInstructions(), markdown: renderProcessMarkdown() });
    return;
  }
  res.type("text/markdown; charset=utf-8").send(renderProcessMarkdown());
});

// GET /api/v1/skills → { version, skills: [{ name, description, downloadUrl }] }
processRouter.get("/skills", (_req: Request, res: Response) => {
  res.json({
    version: PROCESS_VERSION,
    skills: SKILL_FILES.map((s) => ({ name: s.name, description: s.description, downloadUrl: `/api/v1/skills/${s.name}/download` })),
  });
});

// GET /api/v1/skills/:name/download → SKILL.md as an attachment
processRouter.get("/skills/:name/download", (req: Request, res: Response) => {
  const skill = getSkillFile(String(req.params.name));
  if (!skill) {
    res.status(404).json({ error: `No skill named ${req.params.name}. Available: ${SKILL_FILES.map((s) => s.name).join(", ")}.` });
    return;
  }
  res.setHeader("Content-Disposition", `attachment; filename="${skill.name}-SKILL.md"`);
  res.type("text/markdown; charset=utf-8").send(skill.render());
});

// GET /api/v1/chapter-workflow?bookId=&chapterNumber= → steps, next step, approvals, calls
processRouter.get("/chapter-workflow", async (req: Request, res: Response) => {
  const bookId = typeof req.query.bookId === "string" ? req.query.bookId.trim() : "";
  const chapterNumber = Number(req.query.chapterNumber);
  if (!bookId || !Number.isInteger(chapterNumber)) {
    res.status(400).json({ error: "bookId and an integer chapterNumber are required." });
    return;
  }
  try {
    res.json(await getChapterWorkflow(bookId, chapterNumber));
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "Failed to read the chapter workflow." });
  }
});

// GET /api/v1/craft-skills → the craft skills Claude writes with (not the gatekeeper)
// GET /api/v1/craft-skills/:key → that skill's guide, exactly as Claude receives it
// (read-only, for the author to see what Claude is told; not logged as a load).
processRouter.get("/craft-skills", (_req: Request, res: Response) => {
  res.json({ skills: CRAFT_SKILL_KEYS.map((k) => ({ key: k, title: getSkill(k)?.title, url: `/api/v1/craft-skills/${k}` })) });
});
processRouter.get("/craft-skills/:key", (req: Request, res: Response) => {
  const def = getSkill(String(req.params.key) as SkillKey);
  if (!def || def.key === "gatekeeper") {
    res.status(404).json({ error: `No craft skill ${req.params.key}. Available: ${CRAFT_SKILL_KEYS.join(", ")}.` });
    return;
  }
  res.type("text/markdown; charset=utf-8").send(renderGuide(def));
});

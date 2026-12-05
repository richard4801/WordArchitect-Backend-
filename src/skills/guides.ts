import { getSupabaseClient } from "../lib/supabaseClient.js";
import { SKILLS, getSkill, hasSexualContent } from "./registry.js";
import { READ_WINDOW_HOURS, recordManuscriptRead } from "../services/manuscriptFirst.js";
import type { SkillDefinition, SkillKey } from "./types.js";

// Craft skills as guides Claude uses while it WRITES (author's decision, 5 Dec:
// "it should be a skill available to Claude itself, rather than just checkers.
// Every checker skill should be available to Claude except Gatekeeper. And
// each time it runs anything, it must be forced to use any skill it needs
// based on what it's about to write"). The guide is the same standard the
// skill's reviewer applies, rendered for a writer, so the two never drift.
// Loading is logged (manuscript_reads, tool "get_craft_skill"); the drafting
// tools refuse until every guide the text calls for was loaded in the last
// READ_WINDOW_HOURS. Same limit as the manuscript-first gate: the backend
// proves Claude loaded the guide, not that it followed it.

export const CRAFT_SKILL_KEYS: SkillKey[] = SKILLS.filter((s) => s.key !== "gatekeeper").map((s) => s.key);

export function isCraftSkillsGateEnabled(): boolean {
  return (process.env.CRAFT_SKILLS_GATE ?? "on").toLowerCase() !== "off";
}

// Reviewer-only phrasing ("n_a if ...") is dropped from the checklist.
function writerCheck(check: string): string {
  return check
    .replace(/\s*(?:Answer |Mark )?n_a\b[^.]*\.?/gi, "")
    .replace(/\s*Answer major only[^.]*\./gi, "")
    .trim();
}

export function renderGuide(skill: SkillDefinition): string {
  const checklist = skill.criteria.map((c) => `- ${c.title}: ${writerCheck(c.check)}`).join("\n");
  return [
    `# ${skill.title}: writing guide`,
    `Use this while you build the beat card, write the Hanami prompts (what to tell Hanami, what to forbid), correct what comes back, and decide what to stitch. It is the exact standard the ${skill.title} reviewer applies when the author asks for that review. Where it says "judge", read "make sure". The author's rulings (list_book_rulings) outrank it, and the manuscript outranks both.`,
    "",
    "## The standard",
    skill.guide ?? skill.rubric,
    "",
    "## Check before you send prompts or present a draft",
    checklist,
  ].join("\n");
}

// Which guides a piece of work calls for, from the text itself (not Claude's
// say-so), each with the reason.
export type DraftingAction = "card" | "beat" | "session";

const WEREWOLF = /\b(wolf|wolves|werewolf|alpha|pack|lycans?|luna|shift(?:ed|ing|s)?|mates?|mated|mating|moon|bond|rut|scent(?:ed)?)\b/i;
const ROMANCE = /\b(love[sd]?|lover|kiss(?:ed|es|ing)?|mate|bond|jealous\w*|desire[sd]?|husband|wife|married|marry|heart|wants? (?:him|her))\b/gi;
const SECRET = /\b(secrets?|reveal(?:s|ed|ing)?|lie[sd]?|lying|truth|hid(?:e|den|ing)?|pretend\w*|disguis\w*|doesn'?t know|don'?t know|confess\w*|found out|find out|suspect\w*)\b/i;

export function requiredGuides(text: string, action: DraftingAction): { key: SkillKey; why: string }[] {
  const out: { key: SkillKey; why: string }[] = [
    { key: "anti_slop", why: "every piece of prose" },
    { key: "fiction_fundamentals", why: "every piece of prose" },
  ];
  if (action !== "beat") out.push({ key: "serial_plotting", why: "a chapter's card or draft session (chapter endings, pull)" });
  if (WEREWOLF.test(text)) out.push({ key: "werewolf_genre", why: "the text involves wolves, packs, mates or the bond" });
  if ((text.match(ROMANCE)?.length ?? 0) >= 2) out.push({ key: "romance_craft", why: "the text turns on the relationship" });
  if (SECRET.test(text)) out.push({ key: "secrets_reveals", why: "a secret, lie or reveal is in play" });
  if (hasSexualContent(text)) out.push({ key: "smut", why: "the text has sexual content" });
  return out;
}

export async function recordGuideLoad(bookId: string, key: SkillKey): Promise<void> {
  await recordManuscriptRead({ bookId, tool: "get_craft_skill", query: key });
}

async function recentGuideLoadsDefault(bookId: string): Promise<Set<string>> {
  const since = new Date(Date.now() - READ_WINDOW_HOURS * 3600_000).toISOString();
  const { data, error } = await getSupabaseClient()
    .from("manuscript_reads")
    .select("query")
    .eq("book_id", bookId)
    .eq("tool", "get_craft_skill")
    .gte("created_at", since);
  if (error) throw new Error(`Failed to read the craft skill log: ${error.message}`);
  return new Set((data ?? []).map((r) => String(r.query)));
}

export async function craftSkillsRefusal(
  actionLabel: string,
  bookId: string,
  text: string,
  action: DraftingAction,
  deps: { recentLoads?: (bookId: string) => Promise<Set<string>>; enabled?: boolean; alsoRequire?: { key: SkillKey; why: string }[] } = {}
): Promise<string | null> {
  if (!(deps.enabled ?? isCraftSkillsGateEnabled())) return null;
  const loaded = await (deps.recentLoads ?? recentGuideLoadsDefault)(bookId);
  const required = requiredGuides(text, action);
  for (const extra of deps.alsoRequire ?? []) if (!required.some((g) => g.key === extra.key)) required.push(extra);
  const missing = required.filter((g) => !loaded.has(g.key));
  if (!missing.length) return null;
  return `${actionLabel} refused: this work calls for craft skills you haven't loaded in the last ${READ_WINDOW_HOURS} hours. Call get_craft_skill for each, use it to shape what you write, then try again:\n${missing
    .map((g) => `- ${g.key} (${getSkill(g.key)?.title}): ${g.why}`)
    .join("\n")}`;
}

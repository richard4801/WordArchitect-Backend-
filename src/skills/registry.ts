import type { RealPlanningStage } from "../types/domain.js";
import { gatekeeperSkill } from "./rubrics/gatekeeper.js";
import { antiSlopSkill } from "./rubrics/antiSlop.js";
import { werewolfGenreSkill } from "./rubrics/werewolfGenre.js";
import { romanceCraftSkill } from "./rubrics/romanceCraft.js";
import { smutSkill } from "./rubrics/smut.js";
import { serialPlottingSkill } from "./rubrics/serialPlotting.js";
import { secretsRevealsSkill } from "./rubrics/secretsReveals.js";
import { fictionFundamentalsSkill } from "./rubrics/fictionFundamentals.js";
import { currentMarketSkill } from "./rubrics/currentMarket.js";
import { translationFidelitySkill } from "./rubrics/translationFidelity.js";
import type { ReviewTargetType, SkillDefinition, SkillKey } from "./types.js";

// Sexual content detector. It no longer gates the smut REVIEWER (reviewers
// other than the gatekeeper run only when the author names them, 5 Dec): it
// decides when Claude must load the smut GUIDE before writing. The first
// week's data showed the old gate firing on 21 non-sexual chapters ("hips",
// "bed", "tongue", "No sex in this chapter"), so generic words are gone and a
// term right after "no", "not", "never" or "without" doesn't count.
const SEXUAL = /\b(naked|nude|undress(?:ed|ing)?|breasts?|nipples?|moan(?:ed|ing|s)?|aroused|arousal|erection|cock|cunt|pussy|clit(?:oris)?|orgasm(?:ed|s)?|came apart|climax(?:ed)?|sex|fuck(?:ed|ing|s)?|inside (?:me|her|him)|straddl\w*|thrust(?:ed|ing|s)?|knot(?:ted|ting)?|in rut|cum|come for me|wet for|spread (?:her|my|your) (?:legs|thighs))\b/gi;
const NEGATION = /\b(?:no|not|never|without|nothing|zero)\b(?:\W+\w+){0,2}\W+$/i;
export const MIN_SEXUAL_HITS = 2;

export function sexualContentHits(text: string): number {
  let hits = 0;
  for (const m of text.matchAll(SEXUAL)) {
    const before = text.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0);
    if (!NEGATION.test(before)) hits++;
  }
  return hits;
}

export function hasSexualContent(text: string): boolean {
  return sexualContentHits(text) >= MIN_SEXUAL_HITS;
}

// Every skill the backend knows, gatekeeper first. Adding a skill is a rubric
// file plus one line here.
export const SKILLS: SkillDefinition[] = [
  gatekeeperSkill,
  antiSlopSkill,
  werewolfGenreSkill,
  romanceCraftSkill,
  smutSkill,
  serialPlottingSkill,
  secretsRevealsSkill,
  fictionFundamentalsSkill,
  currentMarketSkill,
  translationFidelitySkill,
].sort((a, b) => a.priority - b.priority);

export function getSkill(key: SkillKey): SkillDefinition | undefined {
  // "erotic_heat" is the pre-5 Dec key of "smut", still on stored review rows.
  const k = key === "erotic_heat" ? "smut" : key;
  return SKILLS.find((s) => s.key === k);
}

// The stage table (docs/process/GATEKEEPER_CLASH_ANALYSIS.md section 4, approved).
export function skillAppliesTo(skill: SkillDefinition, targetType: ReviewTargetType, planningStage: RealPlanningStage | null): boolean {
  if (targetType === "planning_unit") return planningStage !== null && skill.planningStages.includes(planningStage);
  return skill.proseTargets.includes(targetType);
}

// Skill 08's facts are a dated snapshot; reviews after this many days say so.
export const MARKET_STALE_AFTER_DAYS = 90;

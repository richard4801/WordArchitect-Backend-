import type { ReviewTargetType } from "./types.js";

// Free, deterministic checks run before any reviewer subagent is launched
// (author's decision, 5 Dec): in the first week, most gatekeeper BLOCKs on the
// author's rulings were mechanical (a chapter under length, a missing POV name
// or closing * * *, the open-mouth pattern, "laid a hand on"), and each one
// cost a full review round. A check only runs when the book has a ruling it
// enforces, so a book without that rule is never held to it.

export interface PrecheckProblem {
  check: string;
  problem: string;
  examples: string[];
}

interface Check {
  id: string;
  // Which rulings switch this check on.
  enabledBy: RegExp;
  targets: ReviewTargetType[];
  run: (text: string, rules: string) => PrecheckProblem | null;
}

const PROSE: ReviewTargetType[] = ["prose_fragment", "prose_scene", "prose_chapter"];

function nonEmptyLines(text: string): string[] {
  return text.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean);
}

function stripDialogue(text: string): string {
  return text.replace(/["“][^"”]*["”]/g, " ");
}

function matches(text: string, re: RegExp, max = 3): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    out.push(text.slice(Math.max(0, i - 30), i + m[0].length + 30).replace(/\s+/g, " ").trim());
    if (out.length >= max) break;
  }
  return out;
}

function countWords(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

const CHECKS: Check[] = [
  {
    id: "length",
    // Any ruling of the form "about N to M words" (setup writes one from the
    // author's chapter-length answer; the older 800 to 1,300 ruling matches too).
    enabledBy: /\d[\d,]*\s*(?:to|-|–)\s*\d[\d,]*\s*words/i,
    targets: ["prose_chapter"],
    run(text, rules) {
      const m = rules.match(/(\d[\d,]*)\s*(?:to|-|–)\s*(\d[\d,]*)\s*words/i);
      if (!m) return null;
      const min = Number(m[1]!.replace(/,/g, ""));
      const max = Number(m[2]!.replace(/,/g, ""));
      const words = countWords(text);
      if (words >= min && words <= max) return null;
      return { check: "length", problem: `The chapter is ${words} words; the ruling asks for about ${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")} (splits are welcome).`, examples: [] };
    },
  },
  {
    id: "pov_first_line",
    enabledBy: /POV name on the first line/i,
    targets: ["prose_chapter"],
    run(text) {
      const first = nonEmptyLines(text)[0] ?? "";
      if (/^[A-Z][\p{L}'’-]+(?: [A-Z][\p{L}'’-]+){0,2}$/u.test(first)) return null;
      return { check: "pov_first_line", problem: "The first line is not the POV character's name on its own.", examples: [first.slice(0, 80)] };
    },
  },
  {
    id: "closing_mark",
    enabledBy: /\*\s*\*\s*\*/,
    targets: ["prose_chapter"],
    run(text) {
      const last = nonEmptyLines(text).at(-1) ?? "";
      if (/^\*\s*\*\s*\*$/.test(last)) return null;
      return { check: "closing_mark", problem: "The chapter does not end with * * *.", examples: [last.slice(-80)] };
    },
  },
  {
    id: "open_mouth",
    enabledBy: /mouth/i,
    targets: PROSE,
    run(text) {
      const ex = matches(text, /\b(?:open(?:ed|s|ing)?|shut(?:s|ting)?|clos(?:ed|es|ing)) (?:his|her|my|their|your) mouth\b|\bkept my mouth shut\b/gi);
      return ex.length ? { check: "open_mouth", problem: "The open-and-close-mouth pattern the rulings ban.", examples: ex } : null;
    },
  },
  {
    id: "hand_on",
    enabledBy: /hand\(?s?\)? on/i,
    targets: PROSE,
    run(text) {
      const ex = matches(text, /\b(?:put|puts|putting|laid|lay|lays|laying|placed|places|placing|rested|rests|resting) (?:his|her|my|their|your|a) hands? on\b/gi);
      return ex.length ? { check: "hand_on", problem: "The \"put/laid a hand on\" pattern the rulings ban: say plainly what was done.", examples: ex } : null;
    },
  },
  {
    id: "dashes",
    enabledBy: /no dashes/i,
    targets: PROSE,
    run(text) {
      // A dash cutting off dialogue ("I didn't—") is allowed: only dashes
      // outside quoted speech, or not at the end of it, count.
      const ex = matches(stripDialogue(text), /\s?[—–]\s?|\s-\s/g);
      return ex.length ? { check: "dashes", problem: "Dashes in narration (allowed only to cut off dialogue).", examples: ex } : null;
    },
  },
];

export function runPrecheck(text: string, targetType: ReviewTargetType, rulingTexts: string[]): PrecheckProblem[] {
  const rules = rulingTexts.join("\n");
  const problems: PrecheckProblem[] = [];
  for (const c of CHECKS) {
    if (!c.targets.includes(targetType) || !c.enabledBy.test(rules)) continue;
    const p = c.run(text, rules);
    if (p) problems.push(p);
  }
  return problems;
}

export function describePrecheck(problems: PrecheckProblem[]): string {
  return problems.map((p) => `- ${p.problem}${p.examples.length ? ` e.g. ${p.examples.map((e) => `"${e}"`).join(" | ")}` : ""}`).join("\n");
}

export function isPrecheckEnabled(): boolean {
  return (process.env.PRECHECK ?? "on").toLowerCase() !== "off";
}

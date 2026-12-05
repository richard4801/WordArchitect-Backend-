// Offline tests for skill reviews run by chat subagents: request → brief →
// submit (criteria complete, quotes verbatim, ladder) → the save gate. Uses
// an in-memory store: no API key, no database. Run: npm run test:skills
import assert from "node:assert/strict";
import {
  requestReviews,
  getReviewBrief,
  submitReviewVerdict,
  validateSubmission,
  checkReviewForAcceptance,
  findMissingQuotePieces,
  overallFromItems,
  SkillReviewGateError,
  PrecheckError,
  MAX_SUBMIT_ATTEMPTS,
  type ReviewStore,
} from "../src/services/skillReview.js";
import { antiSlopSkill } from "../src/skills/rubrics/antiSlop.js";
import { gatekeeperSkill } from "../src/skills/rubrics/gatekeeper.js";
import { translationFidelitySkill } from "../src/skills/rubrics/translationFidelity.js";
import { SKILLS, skillAppliesTo, hasSexualContent, getSkill } from "../src/skills/registry.js";
import { verifySources } from "../src/services/skillReview.js";
import { checkManuscriptFirst, extractNameCandidates } from "../src/services/manuscriptFirst.js";
import { scanForSlop } from "../src/skills/antiSlopScan.js";
import { runPrecheck } from "../src/skills/precheck.js";
import { formatRulings } from "../src/services/bookRulings.js";
import type { ReviewItemRow, SkillReviewRow } from "../src/skills/types.js";

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`ok  ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    throw err;
  }
}

function memoryStore(): ReviewStore {
  const reviews = new Map<string, SkillReviewRow>();
  const items = new Map<string, ReviewItemRow>();
  let n = 0;
  return {
    async insertReview(row) {
      const r = { ...row, id: `rev-${++n}`, created_at: "", override_reason: null, overridden_at: null } as SkillReviewRow;
      reviews.set(r.id, r);
      return r;
    },
    async insertItems(rows) {
      return rows.map((row) => {
        const i = { verdict: null, reason: null, reviewer_model: null, submit_attempts: 0, submitted_at: null, ...row, id: `item-${++n}`, created_at: "" } as ReviewItemRow;
        items.set(i.id, i);
        return i;
      });
    },
    async getReview(id) {
      const r = reviews.get(id);
      if (!r) throw new Error(`No skill review found with id ${id}.`);
      return r;
    },
    async getItem(id) {
      const i = items.get(id);
      if (!i) throw new Error(`No review brief found with id ${id}.`);
      return i;
    },
    async listItems(reviewId) {
      return [...items.values()].filter((i) => i.review_id === reviewId);
    },
    async updateItem(id, patch) {
      const i = { ...items.get(id)!, ...patch };
      items.set(id, i);
      return i;
    },
    async updateReview(id, patch) {
      reviews.set(id, { ...reviews.get(id)!, ...patch });
    },
    async listReviews() {
      return [...reviews.values()];
    },
  };
}

const TEXT =
  "I set the pie on her knee and didn't take my hand back.\n\nShe ate it anyway, glaring at me over the crust, and when she was done she balled up the paper and shoved it at my chest.";
const builtIn = async () => ({ rubric: antiSlopSkill.rubric, source: "built_in" as const });

function verdict(over: Record<string, { result: string; severity: string; evidence?: string }> = {}, drop: string[] = []) {
  return {
    criteria: antiSlopSkill.criteria
      .filter((c) => !drop.includes(c.id))
      .map((c) => ({ id: c.id, result: over[c.id]?.result ?? "met", severity: over[c.id]?.severity ?? "none", evidence: over[c.id]?.evidence ?? "", note: `note ${c.id}` })),
    mustFix: Object.entries(over)
      .filter(([, v]) => v.severity === "major")
      .map(([id]) => ({ criterionId: id, problem: `problem ${id}`, fix: `fix ${id}` })),
    summary: "Two sentences.",
  };
}

// --- validation -------------------------------------------------------------

await test("all met → passed", () => {
  const r = validateSubmission(antiSlopSkill, verdict(), TEXT);
  assert.ok(r.ok && r.status === "passed");
});
await test("a major from a craft skill is a FLAG, never a BLOCK (approved ladder)", () => {
  const r = validateSubmission(antiSlopSkill, verdict({ AS4: { result: "not_met", severity: "major", evidence: "balled up the paper" } }), TEXT);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.status, "flagged");
    assert.equal(r.verdict.findings[0]?.level, "FLAG");
  }
});
await test("minors become NOTEs and the item passes", () => {
  const r = validateSubmission(antiSlopSkill, verdict({ AS1: { result: "not_met", severity: "minor" }, AS3: { result: "not_met", severity: "minor" } }), TEXT);
  assert.ok(r.ok && r.status === "passed" && r.verdict.findings.every((f) => f.level === "NOTE"));
});
await test("minorOnly criterion can't be raised to FLAG", () => {
  const r = validateSubmission(antiSlopSkill, verdict({ AS11: { result: "not_met", severity: "major", evidence: "glaring at me" } }), TEXT);
  assert.ok(r.ok && r.status === "passed");
});
await test("a quote not in the text is rejected", () => {
  const r = validateSubmission(antiSlopSkill, verdict({ AS2: { result: "not_met", severity: "major", evidence: "his emerald eyes darkened" } }), TEXT);
  assert.ok(!r.ok && /not found verbatim/.test(r.errors.join(" ")));
});
await test("quotes match across curly quotes, case, whitespace and ellipsis elisions", () => {
  assert.deepEqual(findMissingQuotePieces("I set the pie … didn’t take my hand", TEXT.replace("didn't", "didn’t")), []);
  assert.deepEqual(findMissingQuotePieces("SHE ATE IT   anyway", TEXT), []);
});
await test("a major with no quote is rejected", () => {
  const r = validateSubmission(antiSlopSkill, verdict({ AS5: { result: "not_met", severity: "major" } }), TEXT);
  assert.ok(!r.ok && /needs an exact quote/.test(r.errors.join(" ")));
});
await test("missing criteria are rejected, naming them", () => {
  const r = validateSubmission(antiSlopSkill, verdict({}, ["AS7", "AS9"]), TEXT);
  assert.ok(!r.ok && /AS7, AS9/.test(r.errors.join(" ")));
});
await test("prose instead of JSON is rejected", () => {
  assert.ok(!validateSubmission(antiSlopSkill, "Looks fine to me.", TEXT).ok);
});

// --- the flow ---------------------------------------------------------------

await test("request → launch prompts that tell the subagent to fetch its own brief", async () => {
  const store = memoryStore();
  const { review, launches } = await requestReviews(
    { bookId: "b1", userId: "u1", text: TEXT, targetType: "prose_scene", chapterNumber: 3, onlySkills: ["anti_slop"] },
    { store, pack: null, rulings: "", resolveRubric: builtIn }
  );
  assert.equal(review.overall_status, "pending");
  assert.equal(launches.length, 1);
  assert.match(launches[0]!.prompt, new RegExp(`get_review_brief with briefId "${launches[0]!.briefId}"`));
  const brief = await getReviewBrief(launches[0]!.briefId, { store });
  assert.match(brief, /TEXT UNDER REVIEW/);
  assert.match(brief, /I set the pie on her knee/);
  assert.match(brief, /submit_review_verdict/);
});

await test("full flow: pending blocks save → submit → flagged saves with FLAGs listed", async () => {
  const store = memoryStore();
  const { review, launches } = await requestReviews({ bookId: "b1", userId: "u1", text: TEXT, targetType: "prose_scene", onlySkills: ["anti_slop"] }, { store, pack: null, rulings: "", resolveRubric: builtIn });
  await assert.rejects(
    checkReviewForAcceptance({ bookId: "b1", text: TEXT, skillReviewId: review.id }, { store }),
    (e: unknown) => e instanceof SkillReviewGateError && /no verdict yet/.test((e as Error).message)
  );
  const out = await submitReviewVerdict(
    { briefId: launches[0]!.briefId, verdict: JSON.stringify(verdict({ AS10: { result: "not_met", severity: "major", evidence: "shoved it at my chest" } })), reviewerModel: "Opus 5.5" },
    { store }
  );
  assert.ok(out.accepted);
  assert.equal(out.overall, "flagged");
  const gate = await checkReviewForAcceptance({ bookId: "b1", text: TEXT, skillReviewId: review.id }, { store });
  assert.equal(gate.overridden, false);
  assert.match(gate.note, /FLAGs to show the author/);
});

await test("an accepted verdict is final: a second submission is refused", async () => {
  const store = memoryStore();
  const { launches } = await requestReviews({ bookId: "b1", userId: "u1", text: TEXT, targetType: "prose_scene", onlySkills: ["anti_slop"] }, { store, pack: null, rulings: "", resolveRubric: builtIn });
  await submitReviewVerdict({ briefId: launches[0]!.briefId, verdict: verdict() }, { store });
  await assert.rejects(submitReviewVerdict({ briefId: launches[0]!.briefId, verdict: verdict() }, { store }), /final verdict/);
  await assert.rejects(getReviewBrief(launches[0]!.briefId, { store }), /final verdict/);
});

await test("invalid submissions get retries, then become reviewer_error → incomplete → override needed", async () => {
  const store = memoryStore();
  const { review, launches } = await requestReviews({ bookId: "b1", userId: "u1", text: TEXT, targetType: "prose_scene", onlySkills: ["anti_slop"] }, { store, pack: null, rulings: "", resolveRubric: builtIn });
  const bad = verdict({ AS2: { result: "not_met", severity: "major", evidence: "a quote that is not there" } });
  for (let i = 1; i < MAX_SUBMIT_ATTEMPTS; i++) {
    const out = await submitReviewVerdict({ briefId: launches[0]!.briefId, verdict: bad }, { store });
    assert.equal(out.accepted, false);
    assert.equal(out.attemptsLeft, MAX_SUBMIT_ATTEMPTS - i);
  }
  const last = await submitReviewVerdict({ briefId: launches[0]!.briefId, verdict: bad }, { store });
  assert.equal(last.item.status, "reviewer_error");
  assert.equal(last.overall, "incomplete");
  await assert.rejects(checkReviewForAcceptance({ bookId: "b1", text: TEXT, skillReviewId: review.id }, { store }), /INCOMPLETE/);
  const ok = await checkReviewForAcceptance({ bookId: "b1", text: TEXT, skillReviewId: review.id, writerOverride: "Reviewer kept misquoting; I read it myself." }, { store });
  assert.equal(ok.overridden, true);
  assert.equal((await store.getReview(review.id)).override_reason, "Reviewer kept misquoting; I read it myself.");
});

await test("a refusal is recorded as reviewer_error, never a pass", async () => {
  const store = memoryStore();
  const { launches } = await requestReviews({ bookId: "b1", userId: "u1", text: TEXT, targetType: "prose_scene", onlySkills: ["anti_slop"] }, { store, pack: null, rulings: "", resolveRubric: builtIn });
  const out = await submitReviewVerdict({ briefId: launches[0]!.briefId, verdict: JSON.stringify({ refused: true, reason: "content" }) }, { store });
  assert.equal(out.item.status, "reviewer_error");
  assert.equal(out.overall, "incomplete");
});

await test("gate: edited text, wrong book, unknown review are all refused", async () => {
  const store = memoryStore();
  const { review, launches } = await requestReviews({ bookId: "b1", userId: "u1", text: TEXT, targetType: "prose_scene", onlySkills: ["anti_slop"] }, { store, pack: null, rulings: "", resolveRubric: builtIn });
  await submitReviewVerdict({ briefId: launches[0]!.briefId, verdict: verdict() }, { store });
  await checkReviewForAcceptance({ bookId: "b1", text: `  ${TEXT}\n`, skillReviewId: review.id }, { store });
  await assert.rejects(checkReviewForAcceptance({ bookId: "b1", text: TEXT + " Then she left.", skillReviewId: review.id }, { store }), /hash/);
  await assert.rejects(checkReviewForAcceptance({ bookId: "b2", text: TEXT, skillReviewId: review.id }, { store }), /different book/);
  await assert.rejects(checkReviewForAcceptance({ bookId: "b1", text: TEXT, skillReviewId: "nope" }, { store }), SkillReviewGateError);
});

await test("overall status order: pending > blocked > incomplete > flagged > passed", () => {
  assert.equal(overallFromItems([{ status: "flagged" }, { status: "pending" }]), "pending");
  assert.equal(overallFromItems([{ status: "flagged" }, { status: "blocked" }, { status: "reviewer_error" }]), "blocked");
  assert.equal(overallFromItems([{ status: "flagged" }, { status: "reviewer_error" }]), "incomplete");
  assert.equal(overallFromItems([{ status: "passed" }, { status: "not_applicable" }, { status: "flagged" }]), "flagged");
  assert.equal(overallFromItems([{ status: "passed" }, { status: "not_applicable" }]), "passed");
});

await test("scan: catches stock phrases, ignores clean prose", () => {
  const sloppy =
    "Something flickered across his face. Her voice was barely above a whisper as she took a deep breath, his eyes never leaving hers. It was a pivotal moment, highlighting their evolving dynamic. Nothing would ever be the same.";
  const ids = scanForSlop(sloppy).hits.map((h) => h.id);
  for (const id of ["flicker", "barely_whisper", "deep_breath", "eyes_never_leaving", "pivotal", "highlighting", "evolving", "never_the_same"]) {
    assert.ok(ids.includes(id), `expected ${id}`);
  }
  assert.equal(scanForSlop(TEXT).totalHits, 0);
});


// --- all skills ---------------------------------------------------------------

await test("ten skills registered; the stage table routes them", () => {
  assert.equal(SKILLS.length, 10);
  const at = (t: Parameters<typeof skillAppliesTo>[1], st: Parameters<typeof skillAppliesTo>[2] = null) => SKILLS.filter((s) => skillAppliesTo(s, t, st)).map((s) => s.key).sort();
  assert.deepEqual(at("prose_fragment"), ["anti_slop", "gatekeeper", "smut", "translation_fidelity"]);
  assert.ok(at("beat_card").includes("werewolf_genre") && at("beat_card").includes("gatekeeper"));
  assert.deepEqual(at("planning_unit", "stage_1_summary"), ["anti_slop", "current_market", "werewolf_genre"]);
  for (const s of SKILLS) {
    const ids = s.criteria.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, `${s.key} has duplicate criterion ids`);
    assert.ok(s.criteria.length >= 7, `${s.key} has too few criteria`);
    if (s.maxLevel !== "BLOCK") assert.ok(s.criteria.every((c) => !c.blockOn), `${s.key} is a craft skill but marks blockOn`);
  }
});
await test("no rubric carries the other book's names", () => {
  const all = JSON.stringify(SKILLS.map((s) => [s.rubric, s.criteria]));
  for (const n of ["Maren", "Ronan", "Nadia", "Brida", "Ilsa", "Rhett", "Halvard", "Plump"]) assert.ok(!all.includes(n), n);
});
await test("sex detector: explicit text counts; generic words and 'no sex in this chapter' don't", () => {
  assert.ok(hasSexualContent("She was naked by the fire, and when he pushed inside her she moaned his name."));
  assert.ok(!hasSexualContent("He kissed her throat and her hips met his in bed, his tongue at her ear."));
  assert.ok(!hasSexualContent("No sex in this chapter. Not naked, never undressed."));
  assert.ok(!hasSexualContent("The map was of the southern ridge."));
});
await test("the old erotic_heat key still resolves (stored rows), to smut", () => {
  assert.equal(getSkill("erotic_heat")?.key, "smut");
});

// --- gatekeeper: BLOCK mapping and manuscript citations ------------------------

function gkVerdict(over: Record<string, { result: string; severity: string; evidence?: string; sources?: { chapter: number; quote: string }[] }> = {}) {
  return {
    criteria: gatekeeperSkill.criteria.map((c) => ({ id: c.id, result: over[c.id]?.result ?? "met", severity: over[c.id]?.severity ?? "none", evidence: over[c.id]?.evidence ?? "", note: "n", sources: over[c.id]?.sources })),
    mustFix: Object.entries(over).filter(([, v]) => v.severity === "major").map(([id]) => ({ criterionId: id, problem: "p", fix: "f" })),
    summary: "s",
  };
}
const KANE = "Kane looked up. \"Is Mina happy about it?\" he asked.";
await test("gatekeeper: a HARD contradiction is a BLOCK; a soft gap is a FLAG; voice is a FLAG", () => {
  const r = validateSubmission(gatekeeperSkill, gkVerdict({
    GK2: { result: "not_met", severity: "major", evidence: "Is Mina happy about it?", sources: [{ chapter: 560, quote: "Kane had never heard her name" }] },
    GK9: { result: "not_met", severity: "minor", evidence: "Kane looked up", sources: [{ chapter: 559, quote: "x y" }] },
    GK8: { result: "not_met", severity: "major", evidence: "he asked", sources: [{ chapter: 558, quote: "a b" }] },
  }), KANE);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.status, "blocked");
    assert.deepEqual(r.verdict.findings.map((f) => `${f.criterionId}:${f.level}`).sort(), ["GK2:BLOCK", "GK8:FLAG", "GK9:FLAG"]);
  }
});
await test("gatekeeper: a continuity finding without a manuscript source is rejected", () => {
  const r = validateSubmission(gatekeeperSkill, gkVerdict({ GK2: { result: "not_met", severity: "major", evidence: "Is Mina happy about it?" } }), KANE);
  assert.ok(!r.ok && /needs "sources"/.test(r.errors.join(" ")));
});
await test("gatekeeper: a source quote not in the cited chapter is rejected; a real one passes", async () => {
  const r = validateSubmission(gatekeeperSkill, gkVerdict({ GK2: { result: "not_met", severity: "major", evidence: "Is Mina happy about it?", sources: [{ chapter: 560, quote: "Kane had never heard her name" }] } }), KANE);
  assert.ok(r.ok);
  if (!r.ok) return;
  const chapters: Record<number, string> = { 560: "Jace kept Mina to himself. Kane had never heard her name, and Jace meant to keep it that way." };
  assert.deepEqual(await verifySources(r.verdict, "b1", async (_b, n) => chapters[n] ?? null), []);
  const bad = await verifySources(r.verdict, "b1", async () => "Something else entirely happened here.");
  assert.match(bad.join(" "), /not in chapter 560/);
  const none = await verifySources(r.verdict, "b1", async () => null);
  assert.match(none.join(" "), /no saved text/);
});

// --- the manuscript-first gate ----------------------------------------------------

await test("names: mid-sentence capitals are names, multi-word names join, labels and caps are ignored", () => {
  const c = extractNameCandidates("Narrator: Jace, first person, PAST TENSE. He walked into the Great Hall where Kane waited. Kill me quick, she said. Josie turned away.");
  assert.deepEqual(c.names, ["Great Hall", "Kane"]);
  // After a label colon or at a sentence start, the manuscript decides.
  assert.ok(c.initialOnly.includes("Jace") && c.initialOnly.includes("Josie") && c.initialOnly.includes("Kill"));
});
const codex = async () => [{ name: "Amara", aliases: ["Runa"] }];
await test("gate: refuses until every name has a recent lookup, and names what is missing", async () => {
  const text = "Runa stood at the gate while Kane watched from the yard, and Jace said nothing.";
  const deps = { codex, recentReads: async () => [{ tool: "search_manuscript", query: "Kane last scene with Elara", entry_name: null }], existsInManuscript: async () => true, usedAsNameInManuscript: async () => false };
  const r = await checkManuscriptFirst({ bookId: "b1", text }, deps);
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ["Amara", "Jace"]);
});
await test("gate: a Codex alias lookup or entry read satisfies the name; then it passes", async () => {
  const text = "Runa stood at the gate while Kane watched, and Jace said nothing.";
  const reads = [
    { tool: "search_manuscript", query: "Kane", entry_name: null },
    { tool: "search_manuscript", query: "Jace standing in the North", entry_name: null },
    { tool: "get_codex_entry", query: null, entry_name: "Amara" },
  ];
  const r = await checkManuscriptFirst({ bookId: "b1", text }, { codex, recentReads: async () => reads, existsInManuscript: async () => true, usedAsNameInManuscript: async () => false });
  assert.equal(r.ok, true);
});
await test("gate: a sentence-opening name counts when the manuscript uses it as a name; invented names are reported", async () => {
  const text = "Josie turned away. Samuel waited by the door with Kane.";
  const r = await checkManuscriptFirst(
    { bookId: "b1", text },
    { codex: async () => [], recentReads: async () => [], existsInManuscript: async (_b, n) => n !== "Samuel", usedAsNameInManuscript: async (_b, w) => w === "Josie" }
  );
  assert.deepEqual(r.missing.sort(), ["Josie", "Kane"]);
  // Samuel opens a sentence and the manuscript never uses it as a name, so it
  // isn't required; a mid-sentence invented name is required AND reported:
  const r2 = await checkManuscriptFirst(
    { bookId: "b1", text: "Kane waited by the door with Samuel." },
    { codex: async () => [], recentReads: async () => [], existsInManuscript: async (_b, n) => n !== "Samuel", usedAsNameInManuscript: async () => false }
  );
  assert.deepEqual(r2.notInManuscript, ["Samuel"]);
});

// --- translation books: fidelity reviewer only, with the source chapter ---------

const SPANISH = "Puse el pastel sobre su rodilla y no retiré la mano.\n\nSe lo comió de todos modos, fulminándome con la mirada.";
const ENGLISH_SOURCE = "I set the pie on her knee and didn't take my hand back.\n\nShe ate it anyway, glaring at me over the crust.";
const translationDeps = (store: ReviewStore, source: string | null = ENGLISH_SOURCE) => ({
  store,
  pack: null,
  rulings: "",
  resolveRubric: builtIn,
  translationSource: async () => ({ sourceBookId: "src-book", language: "es" }),
  sourceChapter: async (bookId: string, ch: number) => (bookId === "src-book" && ch === 392 ? source : null),
});

await test("a translation book is reviewed by the fidelity skill alone, and the brief carries the source chapter", async () => {
  const store = memoryStore();
  const r = await requestReviews({ bookId: "es-book", userId: "u", text: SPANISH, targetType: "prose_chapter", chapterNumber: 392 }, translationDeps(store));
  assert.deepEqual(r.launches.map((l) => l.skill), ["translation_fidelity"]);
  const skipped = r.items.filter((i) => i.status === "not_applicable");
  assert.equal(skipped.length, SKILLS.length - 1);
  assert.ok(skipped.every((i) => /Translation book/.test(i.reason ?? "")));
  const brief = await getReviewBrief(r.launches[0]!.briefId, { store });
  assert.match(brief, /SOURCE CHAPTER/);
  assert.match(brief, /glaring at me over the crust/);
  assert.match(brief, /TF1/);
  assert.match(brief, /Compare the whole translation/);
});
await test("a fragment of a translation is told to compare only the matching part", async () => {
  const store = memoryStore();
  const r = await requestReviews({ bookId: "es-book", userId: "u", text: SPANISH, targetType: "prose_scene", chapterNumber: 392 }, translationDeps(store));
  assert.match(await getReviewBrief(r.launches[0]!.briefId, { store }), /only PART of this chapter/);
});
await test("a translation review needs a chapter number and a saved source chapter", async () => {
  const store = memoryStore();
  await assert.rejects(requestReviews({ bookId: "es-book", userId: "u", text: SPANISH, targetType: "prose_chapter" }, translationDeps(store)), /pass chapterNumber/);
  await assert.rejects(requestReviews({ bookId: "es-book", userId: "u", text: SPANISH, targetType: "prose_chapter", chapterNumber: 392 }, translationDeps(store, null)), /no saved text in the source book/);
});
await test("an ordinary book never gets the fidelity skill", async () => {
  const store = memoryStore();
  const r = await requestReviews({ bookId: "b", userId: "u", text: TEXT, targetType: "prose_chapter", chapterNumber: 3 }, { store, pack: null, rulings: "", resolveRubric: builtIn, translationSource: async () => null });
  assert.ok(!r.launches.some((l) => l.skill === "translation_fidelity"));
  assert.ok(r.launches.some((l) => l.skill === "gatekeeper"));
  assert.match(r.items.find((i) => i.skill === "translation_fidelity")?.reason ?? "", /Not a translation book/);
});
await test("fidelity: a dropped sentence blocks; a nuance slip only flags; a clean translation passes and saves", async () => {
  const store = memoryStore();
  const mk = async () => requestReviews({ bookId: "es-book", userId: "u", text: SPANISH, targetType: "prose_chapter", chapterNumber: 392 }, translationDeps(store));
  const ans = (over: Record<string, { result: string; severity: string; evidence?: string }>) => ({
    criteria: translationFidelitySkill.criteria.map((c) => ({ id: c.id, result: over[c.id]?.result ?? "met", severity: over[c.id]?.severity ?? "none", evidence: over[c.id]?.evidence ?? "", note: "n" })),
    mustFix: Object.entries(over).filter(([, v]) => v.severity === "major").map(([id]) => ({ criterionId: id, problem: "p", fix: "f" })),
    summary: "s",
  });
  const a = await mk();
  await submitReviewVerdict({ briefId: a.launches[0]!.briefId, verdict: ans({ TF1: { result: "not_met", severity: "major", evidence: "Se lo comió de todos modos" } }) }, { store });
  assert.equal((await store.getReview(a.review.id)).overall_status, "blocked");
  await assert.rejects(checkReviewForAcceptance({ bookId: "es-book", text: SPANISH, skillReviewId: a.review.id }, { store }), SkillReviewGateError);

  const b = await mk();
  await submitReviewVerdict({ briefId: b.launches[0]!.briefId, verdict: ans({ TF6: { result: "not_met", severity: "major", evidence: "fulminándome con la mirada" } }) }, { store });
  const flagged = await checkReviewForAcceptance({ bookId: "es-book", text: SPANISH, skillReviewId: b.review.id }, { store });
  assert.equal(flagged.review.overall_status, "flagged");

  const c = await mk();
  await submitReviewVerdict({ briefId: c.launches[0]!.briefId, verdict: ans({}) }, { store });
  const ok = await checkReviewForAcceptance({ bookId: "es-book", text: SPANISH, skillReviewId: c.review.id }, { store });
  assert.equal(ok.review.overall_status, "passed");
});

// --- 5 Dec: gatekeeper by default, author's word, re-check changes, pre-check --

await test("by default only the gatekeeper runs; craft reviewers only when named", async () => {
  const store = memoryStore();
  const r = await requestReviews({ bookId: "b1", userId: "u", text: TEXT, targetType: "prose_chapter", chapterNumber: 9 }, { store, pack: null, rulings: "", resolveRubric: builtIn });
  assert.deepEqual(r.launches.map((l) => l.skill), ["gatekeeper"]);
  assert.ok(r.items.filter((i) => i.skill !== "gatekeeper" && i.skill !== "translation_fidelity").every((i) => /^Not requested/.test(i.reason ?? "")));
  const named = await requestReviews({ bookId: "b1", userId: "u", text: TEXT, targetType: "prose_chapter", chapterNumber: 9, onlySkills: ["anti_slop", "serial_plotting"] }, { store, pack: null, rulings: "", resolveRubric: builtIn });
  assert.deepEqual(named.launches.map((l) => l.skill).sort(), ["anti_slop", "serial_plotting"]);
});

await test("gatekeeper ladder: story ruling BLOCKs, style ruling and core prose failure FLAG", () => {
  const r = validateSubmission(gatekeeperSkill, gkVerdict({
    GK14: { result: "not_met", severity: "major", evidence: "Is Mina happy about it?" },
    GK17: { result: "not_met", severity: "major", evidence: "Kane looked up" },
    GK15: { result: "not_met", severity: "major", evidence: "he asked" },
  }), KANE);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.verdict.findings.map((f) => `${f.criterionId}:${f.level}`).sort(), ["GK14:BLOCK", "GK15:FLAG", "GK17:FLAG"]);
});

await test("rulings are listed as story (can block) and style (flag)", () => {
  const out = formatRulings([
    { ruling: "Don't reveal the pregnancy yet.", category: "ruling", source: null },
    { ruling: "No dashes.", category: "house_rule", source: "s13" },
  ]);
  assert.match(out, /Story rulings \(breaking one can BLOCK\):\n- \[ruling\] Don't reveal/);
  assert.match(out, /Style, voice and banned-pattern rulings \(breaking one is a FLAG\):\n- \[house_rule\] No dashes\. \(s13\)/);
});

await test("a brief issued before a rubric change is validated against its own criteria", () => {
  const ids = gatekeeperSkill.criteria.map((c) => c.id).filter((id) => id !== "GK17");
  const v = gkVerdict();
  v.criteria = v.criteria.filter((c) => c.id !== "GK17");
  assert.ok(!validateSubmission(gatekeeperSkill, v, KANE).ok);
  assert.ok(validateSubmission(gatekeeperSkill, v, KANE, ids).ok);
});

await test("the author's word overrides a pending or blocked review; no reason needed", async () => {
  const store = memoryStore();
  const { review } = await requestReviews({ bookId: "b1", userId: "u", text: TEXT, targetType: "prose_chapter", chapterNumber: 9 }, { store, pack: null, rulings: "", resolveRubric: builtIn });
  await assert.rejects(checkReviewForAcceptance({ bookId: "b1", text: TEXT, skillReviewId: review.id }, { store }), (e: Error) => /no verdict yet/.test(e.message) && /their words, quoted/.test(e.message) && !/reason in their own words/.test(e.message));
  const ok = await checkReviewForAcceptance({ bookId: "b1", text: TEXT, skillReviewId: review.id, writerOverride: "save it anyway" }, { store });
  assert.ok(ok.overridden);
  assert.match(ok.note, /Saved on the author's word \("save it anyway"\)/);
});

await test("re-review after fixes: only changed paragraphs, with the previous findings", async () => {
  const store = memoryStore();
  const first = await requestReviews({ bookId: "b1", userId: "u", text: TEXT, targetType: "prose_chapter", chapterNumber: 9, onlySkills: ["anti_slop"] }, { store, pack: null, rulings: "", resolveRubric: builtIn });
  await submitReviewVerdict({ briefId: first.launches[0]!.briefId, verdict: verdict({ AS4: { result: "not_met", severity: "major", evidence: "balled up the paper" } }) }, { store });
  const fixed = TEXT.replace("balled up the paper and shoved it at my chest", "folded the paper into a square and left it on my knee");
  await assert.rejects(requestReviews({ bookId: "b1", userId: "u", text: TEXT, targetType: "prose_chapter", chapterNumber: 9, onlySkills: ["anti_slop"], previousReviewId: first.review.id }, { store, pack: null, rulings: "", resolveRubric: builtIn }), /Nothing changed/);
  await assert.rejects(requestReviews({ bookId: "b1", userId: "u", text: fixed, targetType: "prose_chapter", chapterNumber: 10, previousReviewId: first.review.id }, { store, pack: null, rulings: "", resolveRubric: builtIn }), /chapter 9/);
  const again = await requestReviews({ bookId: "b1", userId: "u", text: fixed, targetType: "prose_chapter", chapterNumber: 9, onlySkills: ["anti_slop"], previousReviewId: first.review.id }, { store, pack: null, rulings: "", resolveRubric: builtIn });
  const brief = await getReviewBrief(again.launches[0]!.briefId, { store });
  assert.match(brief, /RE-REVIEW AFTER FIXES/);
  assert.match(brief, /FLAG \[AS4\] "balled up the paper"/);
  assert.match(brief, /\[1\] She ate it anyway[^\n]*folded the paper/);
  assert.doesNotMatch(brief.split("## Changed or added paragraphs")[1]!.split("## Paragraphs removed")[0]!, /I set the pie/);
});

const RULINGS = ["Chapters of about 800 to 1,300 words; splits are welcome.", "No open-and-close-mouth pattern.", "Never \"put his/her hand(s) on\" anyone.", "No dashes, except a dash for cut-off dialogue."];
await test("pre-check: refuses on the author's mechanical rulings before any reviewer runs", async () => {
  const store = memoryStore();
  const text = "Jace\n\nI opened my mouth and laid a hand on her arm — then stopped. \"I didn't—\"\n\n* * *";
  const deps = { store, pack: null, rulings: "", rulingTexts: RULINGS, resolveRubric: builtIn };
  await assert.rejects(requestReviews({ bookId: "b1", userId: "u", text, targetType: "prose_chapter", chapterNumber: 9 }, deps), (e: Error) => {
    assert.ok(e instanceof PrecheckError);
    const ids = (e as PrecheckError).problems.map((p) => p.check).sort();
    assert.deepEqual(ids, ["dashes", "hand_on", "length", "open_mouth"]);
    return true;
  });
  const ok = await requestReviews({ bookId: "b1", userId: "u", text, targetType: "prose_chapter", chapterNumber: 9, acceptPrecheck: "it's a short split chapter, keep it" }, deps);
  assert.equal(ok.launches.length, 1);
});
await test("pre-check: a book without those rulings is never held to them; cut-off dialogue dashes pass", () => {
  assert.deepEqual(runPrecheck("I opened my mouth. — ", "prose_scene", []), []);
  assert.deepEqual(runPrecheck("\"Wait, I didn't—\" She left.", "prose_scene", RULINGS), []);
  assert.deepEqual(runPrecheck("Short scene.", "prose_scene", RULINGS), []);
});

console.log(`\n${passed} passed`);

import { carryOverParagraphs } from "../src/lib/chapterParagraphs.js";
import { styleForHanami, narratorHint } from "../src/services/bookStyle.js";
import { applyRenames, findNames, renameBible, validateRenames } from "../src/services/characterRename.js";
import { listLibrary, searchLibrary, verifyCitation } from "../src/services/styleLibrary.js";
import { proposeVoiceBible, auditionVoice, recordVoiceReaction, approveVoiceBible, anchorLeaks, setVoiceAnchor, type VoiceStore, type VoiceBibleRow, type VoiceAuditionRow } from "../src/services/voiceStudio.js";
// Offline tests for the recorded Go, the per-chapter workflow and the process
// module. In-memory stores: no API key, no database. Run: npm run test:workflow
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  recordPromptApproval,
  beatShapeProblem,
  checkCallIsApproved,
  PromptApprovalError,
  type ApprovalStore,
  type PromptApprovalRow,
  type ApprovalCallRow,
} from "../src/services/promptApproval.js";
import { computeWorkflow, type WorkflowFacts } from "../src/services/chapterWorkflow.js";
import type { ReviewStore } from "../src/services/skillReview.js";
import { STEPS, PROCESS_VERSION } from "../src/process/drafting.js";
import { renderInstructions, renderProcessMarkdown, SKILL_FILES } from "../src/process/render.js";
import type { ReviewItemRow, SkillReviewRow } from "../src/skills/types.js";
import { requiredGuides, craftSkillsRefusal, renderGuide, CRAFT_SKILL_KEYS } from "../src/skills/guides.js";
import { SKILLS } from "../src/skills/registry.js";
import { startProjectSetup, answerProjectSetup, ProjectSetupError, SETUP_STEPS, type SetupStore, type ProjectSetupRow, type ProjectProfile } from "../src/services/projectSetup.js";
import { chooseStyleSection } from "../src/services/rag.js";
import { runPrecheck } from "../src/skills/precheck.js";
import { measureStyle, deriveRanges, checkStyleDrift, formatDriftNote, renderTargets, type StyleTargets } from "../src/lib/styleMetrics.js";

// A source passage for setup tests: the fixture repeated past 800 words.
const FIXTURE = readFileSync(new URL("./fixtures-style.txt", import.meta.url), "utf8");
const SOURCE = Array(6).fill(FIXTURE).join("\n\n");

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

const BOOK = "book-1";

function approvalStore(): ApprovalStore & { calls: ApprovalCallRow[] } {
  const approvals = new Map<string, PromptApprovalRow>();
  const calls: ApprovalCallRow[] = [];
  let n = 0;
  return {
    calls,
    async insertApproval(row) {
      const a = { ...row, id: `appr-${++n}`, created_at: new Date().toISOString() };
      approvals.set(a.id, a);
      return a;
    },
    async getApproval(id) {
      return approvals.get(id) ?? null;
    },
    async listApprovals(bookId, ch) {
      return [...approvals.values()].filter((a) => a.book_id === bookId && a.chapter_number === ch);
    },
    async insertCall(row) {
      const c = { ...row, id: `call-${++n}`, created_at: "" };
      calls.push(c);
      return c;
    },
    async listCalls(ids) {
      return calls.filter((c) => ids.includes(c.approval_id));
    },
  };
}

// A review store holding one card review with items of the given statuses.
function cardReviewStore(statuses: ReviewItemRow["status"][], opts: { targetType?: string; chapter?: number | null; book?: string } = {}): ReviewStore & { review: SkillReviewRow } {
  const review = {
    id: "card-rev",
    book_id: opts.book ?? BOOK,
    target_type: opts.targetType ?? "beat_card",
    chapter_number: opts.chapter === undefined ? 594 : opts.chapter,
    overall_status: "pending",
    override_reason: null,
    overridden_at: null,
  } as unknown as SkillReviewRow;
  const items = statuses.map((status, i) => ({ id: `it-${i}`, review_id: review.id, status, brief: { title: `s${i}` } }) as unknown as ReviewItemRow);
  return {
    review,
    async insertReview() { throw new Error("unused"); },
    async insertItems() { throw new Error("unused"); },
    async getReview(id) { if (id !== review.id) throw new Error(`No skill review found with id ${id}.`); return review; },
    async getItem() { throw new Error("unused"); },
    async listItems() { return items; },
    async updateItem() { throw new Error("unused"); },
    async updateReview(_id, patch) { Object.assign(review, patch); },
    async listReviews() { return [review]; },
  };
}

const BEATS = [
  { label: "M1 The hall empties", sceneBeat: "Continue, past tense, first person, two paragraphs. The hall empties around Jace: the elders file out past him without a word, the last torch gutters, and he stays on the bench turning the iron ring over in his fingers. STOP at the doors.", compiledContext: "Narrator: Jace..." },
  { label: "M2 The yard", sceneBeat: "Continue. He reaches the yard as the gate guards change; the woman by the well lifts her head, and the wind brings her scent across the frozen mud before he sees her face clearly. STOP on him knowing her.", compiledContext: "Narrator: Jace... Story so far: ..." },
];

async function main() {
  // ---------------- record_prompt_approval ----------------
  await test("Go: refused without the author's words", async () => {
    await assert.rejects(
      recordPromptApproval({ userId: "u", bookId: BOOK, chapterNumber: 594, cardReviewId: "card-rev", beats: BEATS, writerApproval: "  " }, { store: approvalStore(), reviews: cardReviewStore(["passed"]) }),
      PromptApprovalError
    );
  });

  await test("Go: refused without a card review when the gate is on", async () => {
    await assert.rejects(
      recordPromptApproval({ userId: "u", bookId: BOOK, chapterNumber: 594, beats: BEATS, writerApproval: "Go" }, { store: approvalStore(), reviews: cardReviewStore(["passed"]), cardGate: true }),
      /hasn't been reviewed/
    );
  });

  await test("Go: refused while a card reviewer is pending", async () => {
    await assert.rejects(
      recordPromptApproval({ userId: "u", bookId: BOOK, chapterNumber: 594, cardReviewId: "card-rev", beats: BEATS, writerApproval: "Go" }, { store: approvalStore(), reviews: cardReviewStore(["passed", "pending"]), cardGate: true }),
      /without a verdict/
    );
  });

  await test("Go: a pending card review goes ahead on the author's words", async () => {
    const { note } = await recordPromptApproval(
      { userId: "u", bookId: BOOK, chapterNumber: 594, cardReviewId: "card-rev", beats: BEATS, writerApproval: "Go", writerOverride: "go ahead, don't wait for it" },
      { store: approvalStore(), reviews: cardReviewStore(["passed", "pending"]), cardGate: true }
    );
    assert.match(note, /author's word: "go ahead, don't wait for it"/);
  });

  await test("Go: a prose review, another book or another chapter is refused", async () => {
    const base = { userId: "u", bookId: BOOK, chapterNumber: 594, cardReviewId: "card-rev", beats: BEATS, writerApproval: "Go" };
    await assert.rejects(recordPromptApproval(base, { store: approvalStore(), reviews: cardReviewStore(["passed"], { targetType: "prose_chapter" }), cardGate: true }), /not a beat_card review/);
    await assert.rejects(recordPromptApproval(base, { store: approvalStore(), reviews: cardReviewStore(["passed"], { book: "other" }), cardGate: true }), /different book/);
    await assert.rejects(recordPromptApproval(base, { store: approvalStore(), reviews: cardReviewStore(["passed"], { chapter: 12 }), cardGate: true }), /chapter 12/);
  });

  await test("Go: a BLOCKED card needs the author's override, which is stored", async () => {
    const reviews = cardReviewStore(["blocked", "passed"]);
    const base = { userId: "u", bookId: BOOK, chapterNumber: 594, cardReviewId: "card-rev", beats: BEATS, writerApproval: "Go" };
    await assert.rejects(recordPromptApproval(base, { store: approvalStore(), reviews, cardGate: true }), /BLOCKED/);
    const { note } = await recordPromptApproval({ ...base, writerOverride: "He can know her name, she told him in 560" }, { store: approvalStore(), reviews, cardGate: true });
    assert.match(note, /over a blocked card review on the author's word/);
    assert.equal(reviews.review.override_reason, "He can know her name, she told him in 560");
  });

  // ---------------- checkCallIsApproved ----------------
  const store = approvalStore();
  const { approval } = await recordPromptApproval(
    { userId: "u", bookId: BOOK, chapterNumber: 594, cardReviewId: "card-rev", beats: BEATS, writerApproval: "Go, send them" },
    { store, reviews: cardReviewStore(["passed", "flagged"]), cardGate: true }
  );

  await test("Go: an approved beat is sent (whitespace-insensitive) and logged", async () => {
    const rewrapped = BEATS[1]!.sceneBeat.replace(/ /g, "\n ");
    const covered = await checkCallIsApproved({ bookId: BOOK, approvalId: approval.id, sceneBeat: rewrapped, compiledContext: "new anchor" }, { store });
    assert.equal(covered.beat.index, 1);
    assert.equal(covered.kind, "approved");
    assert.equal(store.calls.at(-1)!.compiled_context, "new anchor");
  });

  await test("Go: an unapproved beat is refused, naming the approved ones", async () => {
    await assert.rejects(
      checkCallIsApproved({ bookId: BOOK, approvalId: approval.id, sceneBeat: "Write the whole chapter.", compiledContext: "" }, { store }),
      (err: Error) => err instanceof PromptApprovalError && /M1 The hall empties/.test(err.message) && /new Go/.test(err.message)
    );
  });

  await test("Go: a rerun needs a real beat index and a reason, and is logged as a rerun", async () => {
    await assert.rejects(checkCallIsApproved({ bookId: BOOK, approvalId: approval.id, sceneBeat: "fix para 2", compiledContext: "", rerunOfBeat: 7, rerunReason: "x" }, { store }), /no beat 7/);
    await assert.rejects(checkCallIsApproved({ bookId: BOOK, approvalId: approval.id, sceneBeat: "fix para 2", compiledContext: "", rerunOfBeat: 0 }, { store }), /rerunReason/);
    const covered = await checkCallIsApproved({ bookId: BOOK, approvalId: approval.id, sceneBeat: "Rewrite only paragraph 2 from his angle.", compiledContext: "...", rerunOfBeat: 0, rerunReason: "author comment: his perception should differ" }, { store });
    assert.equal(covered.kind, "rerun");
    assert.equal(store.calls.at(-1)!.rerun_reason, "author comment: his perception should differ");
  });

  await test("Go: unknown approval or another book's approval is refused", async () => {
    await assert.rejects(checkCallIsApproved({ bookId: BOOK, approvalId: "nope", sceneBeat: BEATS[0]!.sceneBeat, compiledContext: "" }, { store }), /no approval/);
    await assert.rejects(checkCallIsApproved({ bookId: "other", approvalId: approval.id, sceneBeat: BEATS[0]!.sceneBeat, compiledContext: "" }, { store }), /different book/);
  });

  // ---------------- computeWorkflow ----------------
  const empty: WorkflowFacts = { chapterNumber: 594, recentReads: 0, cardReviews: [], approvals: [], calls: [], draftSessions: [], proseReviews: [], savedWordCount: 0 };
  const at = (f: Partial<WorkflowFacts>) => computeWorkflow({ ...empty, ...f });

  await test("Workflow: walks the steps in order and names the next one", () => {
    assert.match(at({}).nextStep, /Read the manuscript first/);
    assert.match(at({ recentReads: 4 }).nextStep, /beat card .* request_reviews .* beat_card/);
    const card = { id: "c", overall_status: "pending" as const, override_reason: null, created_at: "" };
    assert.match(at({ recentReads: 4, cardReviews: [card] }).nextStep, /Wait for every card reviewer/);
    assert.match(at({ recentReads: 4, cardReviews: [{ ...card, overall_status: "blocked" }] }).nextStep, /BLOCKED/);
    const passedCard = { ...card, overall_status: "flagged" as const };
    assert.match(at({ recentReads: 4, cardReviews: [passedCard] }).nextStep, /record_prompt_approval/);
    const go = { id: "a", writer_approval: "Go", beats: approval.beats, created_at: "", card_review_id: "c" };
    assert.match(at({ recentReads: 4, cardReviews: [passedCard], approvals: [go] }).nextStep, /one at a time/);
    const calls = [0, 1].map((i) => ({ approval_id: "a", beat_index: i, kind: "approved" as const, rerun_reason: null, created_at: "" }));
    assert.match(at({ recentReads: 4, cardReviews: [passedCard], approvals: [go], calls }).nextStep, /prose_chapter/);
    const prose = { id: "p", overall_status: "passed" as const, override_reason: null, target_type: "prose_chapter" as const, created_at: "" };
    assert.match(at({ recentReads: 4, cardReviews: [passedCard], approvals: [go], calls, proseReviews: [prose] }).nextStep, /Save only when they say so/);
    const done = at({ savedWordCount: 1100, draftSessions: [{ id: "s", status: "in_progress", iteration_count: 3, label: null }] });
    assert.match(done.nextStep, /ledger note .* finish_scene_draft_session/);
    assert.ok(done.steps.every((s) => s.status === "done"));
  });

  await test("Workflow: half the approved beats sent is in progress, not done", () => {
    const passedCard = { id: "c", overall_status: "passed" as const, override_reason: null, created_at: "" };
    const go = { id: "a", writer_approval: "Go", beats: approval.beats, created_at: "", card_review_id: "c" };
    const w = at({ recentReads: 1, cardReviews: [passedCard], approvals: [go], calls: [{ approval_id: "a", beat_index: 0, kind: "approved", rerun_reason: null, created_at: "" }] });
    assert.equal(w.steps.find((s) => s.id === "drafting")!.status, "in_progress");
  });

  // ---------------- process module ----------------
  const toolsSource = readFileSync(new URL("../src/mcp/tools.ts", import.meta.url), "utf8");
  const registered = new Set([...toolsSource.matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map((m) => m[1]!));

  await test("Process: 12 steps, unique ids, every named tool really exists", () => {
    assert.equal(STEPS.length, 12);
    assert.equal(new Set(STEPS.map((s) => s.id)).size, 12);
    for (const s of STEPS) for (const t of s.tools) assert.ok(registered.has(t), `step ${s.n} names a tool that doesn't exist: ${t}`);
    for (const t of ["get_drafting_process", "get_chapter_workflow", "record_prompt_approval"]) assert.ok(registered.has(t), t);
  });

  await test("Process: connect instructions are short and carry the hard rules", () => {
    const i = renderInstructions();
    assert.ok(i.length < 3500, `instructions are ${i.length} chars`);
    assert.match(i, new RegExp(PROCESS_VERSION.replace(/\./g, "\\.")));
    for (const must of ["record_prompt_approval", "request_reviews", "source of truth", "get_chapter_workflow"]) assert.ok(i.includes(must), must);
  });

  await test("Process: the document carries the corrected facts, not the stale ones", () => {
    const md = renderProcessMarkdown();
    assert.match(md, /Sao10K-L3\.1-70B-Hanami-x1/);
    assert.match(md, /figures of speech only if fresh/i);
    assert.match(md, /requires bookId/);
    assert.doesNotMatch(md, /No similes\./);
    for (const s of STEPS) assert.ok(md.includes(s.title), s.title);
  });

  await test("Process: every skill file has valid front matter and names real tools", () => {
    for (const f of SKILL_FILES) {
      const text = f.render();
      assert.match(text, new RegExp(`^---\\nname: ${f.name}\\ndescription: ".+"\\n---\\n`));
      for (const m of text.matchAll(/`([a-z]+_[a-z_]+)`/g)) {
        const name = m[1]!;
        if (["beat_card", "prose_scene", "prose_chapter", "prose_fragment", "writer_override"].includes(name)) continue;
        assert.ok(registered.has(name), `${f.name} names ${name}, which is not a registered tool`);
      }
    }
  });

  await test("Process: nothing from the other book leaks in", () => {
    const all = [renderProcessMarkdown(), ...SKILL_FILES.map((f) => f.render())].join("\n");
    assert.doesNotMatch(all, /Lycan King|Plump Obsession/);
  });

  // ---------------- craft skills as Claude's guides ----------------
  await test("Guides: every reviewer skill except the gatekeeper is loadable", () => {
    assert.ok(!CRAFT_SKILL_KEYS.includes("gatekeeper"));
    assert.equal(CRAFT_SKILL_KEYS.length, SKILLS.length - 1);
    assert.ok(CRAFT_SKILL_KEYS.includes("smut"));
  });

  await test("Guides: required skills come from the text, not Claude's say-so", () => {
    const keys = (t: string, a: "card" | "beat" | "session" = "beat") => requiredGuides(t, a).map((g) => g.key).sort();
    assert.deepEqual(keys("Jace walks to the market and buys bread."), ["anti_slop", "fiction_fundamentals"]);
    assert.ok(keys("The alpha caught her scent across the pack's yard.").includes("werewolf_genre"));
    assert.ok(keys("She kept the secret of the letter from him.").includes("secrets_reveals"));
    assert.ok(keys("She was naked, and when he pushed inside her she moaned.").includes("smut"));
    assert.ok(!keys("No sex in this chapter.").includes("smut"));
    assert.ok(keys("Anything", "card").includes("serial_plotting"));
  });

  await test("Guides: drafting refuses until each required guide was loaded, naming the missing ones", async () => {
    const text = "She was naked, and when he pushed inside her she moaned. The alpha's bond burned.";
    const refusal = await craftSkillsRefusal("Sending this to Hanami", BOOK, text, "beat", { enabled: true, recentLoads: async () => new Set(["anti_slop"]) });
    assert.ok(refusal && /fiction_fundamentals/.test(refusal) && /smut/.test(refusal) && /werewolf_genre/.test(refusal) && !/- anti_slop/.test(refusal));
    const all = new Set(requiredGuides(text, "beat").map((g) => g.key as string));
    assert.equal(await craftSkillsRefusal("x", BOOK, text, "beat", { enabled: true, recentLoads: async () => all }), null);
    assert.equal(await craftSkillsRefusal("x", BOOK, text, "beat", { enabled: false }), null);
  });

  await test("Guides: a guide is the reviewer's standard written for the writer, without reviewer-only clauses", () => {
    const g = renderGuide(SKILLS.find((k) => k.key === "secrets_reveals")!);
    assert.match(g, /writing guide/);
    assert.match(g, /Check before you send prompts/);
    assert.doesNotMatch(g.split("## Check before")[1]!, /\bn_a\b/);
  });

  // ---------------- new project setup ----------------
  function setupStore() {
    const setups = new Map<string, ProjectSetupRow>();
    const books = new Map<string, Record<string, unknown>>();
    const rulings: { bookId: string; ruling: string; category: string }[] = [];
    let n = 0;
    const store: SetupStore = {
      async insertSetup(row) { const r = { id: `setup-${++n}`, user_id: row.user_id, book_id: null, step_index: 0, answers: [], status: "active" as const, created_at: "", updated_at: "" }; setups.set(r.id, r); return r; },
      async getSetup(id) { return setups.get(id) ?? null; },
      async latestActive(userId) { return [...setups.values()].find((x) => x.user_id === userId && x.status === "active") ?? null; },
      async updateSetup(id, patch) { const r = { ...setups.get(id)!, ...patch }; setups.set(id, r); return r; },
      async createBook(row) { const id = `book-${++n}`; books.set(id, { ...row, project_profile: {} }); return { id }; },
      async updateBook(id, patch) { books.set(id, { ...books.get(id)!, ...patch }); },
      async getProfile(id) { return (books.get(id)?.project_profile ?? {}) as ProjectProfile; },
      async addRuling(bookId, ruling, category) { rulings.push({ bookId, ruling, category }); },
      async loadSourceText() { return SOURCE; },
      async saveTargets(id, t) { books.set(id, { ...books.get(id)!, style_targets: t }); },
    };
    return { store, books, rulings };
  }

  await test("Setup: one question at a time; each answer is applied; style replaces the Voice", async () => {
    const { store, books, rulings } = setupStore();
    const noGate = async () => null;
    const start = await startProjectSetup("u1", { store });
    assert.match(start.prompt, /working title/);
    assert.doesNotMatch(start.prompt, /premise|genre|tense/i, "only the current question is revealed");
    const id = start.setup.id;
    const say = (answer: string, values: Record<string, unknown>, skip?: boolean) => answerProjectSetup({ setupId: id, answer, values, skip }, { store, craftGate: noGate });

    let r = await say("Call it Bitter Moon", { title: "Bitter Moon" });
    const bookId = r.setup.book_id!;
    assert.equal(books.get(bookId)!.title, "Bitter Moon");
    assert.match(r.prompt, /what the story is about/);
    r = await say("A cursed luna...", { premise: "A cursed luna hunts the alpha who rejected her." });
    r = await say("Werewolf romance, rejected mate", { genre: "Paranormal romance", subgenres: ["werewolf", "rejected mate"] });
    await assert.rejects(say("Second person", { pov: "second" }), ProjectSetupError);
    r = await say("First person, just her", { pov: "First Person", povCharacters: ["Isla"] });
    assert.equal(books.get(bookId)!.pov, "first");
    r = await say("Past", { tense: "past tense" });
    assert.equal(books.get(bookId)!.tense, "past");
    r = await say("Fully explicit", { heat: "explicit" });
    r = await say("Dark and tense", { tone: "dark, tense" });
    r = await say("GoodNovel, 1,000 to 1,500 words", { platform: "GoodNovel", minWords: 1000, maxWords: 1500 });
    assert.ok(rulings.some((x) => x.ruling === "Chapters of about 1000 to 1500 words; splits are welcome." && x.category === "house_rule"));
    r = await say("No limits", { limits: [] }, true);
    r = await say("The quick questions", { path: "questions" });
    assert.match(r.prompt, /which writing the style should be modelled on/);
    await assert.rejects(say("this bit", { text: "Too short." }), /at least 800/);
    r = await say("Use my chapters 3 to 5 from the last book", { sourceBookId: "old-book", chapterNumbers: [3, 4, 5], sourceLabel: "the author's chapters 3-5" });
    assert.match(r.applied, /Measured the author's chapters 3-5/);
    assert.ok((books.get(bookId)!.style_targets as StyleTargets).ranges.pctLongSentences);
    assert.match(r.prompt, /Fit the decision to the measured targets[\s\S]*share of long sentences/);
    // Style decisions, one at a time; the sex-scene step appears because heat is explicit.
    const styleIds: string[] = [];
    while (!r.done && !/Final style check/.test(r.prompt)) {
      const stepId = SETUP_STEPS[r.setup.step_index]!.id;
      styleIds.push(stepId);
      r = await say("Yes, that", { decision: `Decision for ${stepId}.` });
    }
    assert.ok(styleIds.includes("style_sex"));
    assert.match(r.prompt, /Narration: Decision for style_narration\./);
    r = await say("Looks right", {});
    assert.ok(r.done);
    assert.match(String(books.get(bookId)!.style_guide), /Sex scenes: Decision for style_sex\./);
    assert.doesNotMatch(r.prompt, /start_planning|create_planning_run/);
    assert.match(r.prompt, /Don't start planning on your own/);
  });

  await test("Setup: no sex-scene style step for a closed-door book; required steps can't be skipped", async () => {
    const { store } = setupStore();
    const { setup } = await startProjectSetup("u2", { store });
    const say = (values: Record<string, unknown>, skip?: boolean) => answerProjectSetup({ setupId: setup.id, answer: "x", values, skip }, { store, craftGate: async () => null });
    await assert.rejects(say({}, true), /can't be skipped/);
    let r = await say({ title: "T" });
    for (const v of [{ premise: "p" }, { genre: "g" }, { pov: "third" }, { tense: "present" }, { heat: "closed-door" }, { tone: "light" }, { platform: "x" }]) r = await say(v);
    r = await say({}, true);
    r = await say({ path: "questions" });
    r = await say({}, true);
    const ids: string[] = [];
    while (!/Final style check/.test(r.prompt)) { ids.push(SETUP_STEPS[r.setup.step_index]!.id); r = await say({ decision: "d" }); }
    assert.ok(!ids.includes("style_sex"));
  });

  await test("Setup: a style decision is refused until the craft guides are loaded; starting again resumes", async () => {
    const { store } = setupStore();
    const { setup } = await startProjectSetup("u3", { store });
    const gate = async () => "Recording a style decision refused: load smut";
    let r = await answerProjectSetup({ setupId: setup.id, answer: "T", values: { title: "T" } }, { store });
    for (const v of [{ premise: "p" }, { genre: "g" }, { pov: "first" }, { tense: "past" }, { heat: "none" }, { tone: "t" }, { platform: "x" }]) r = await answerProjectSetup({ setupId: setup.id, answer: "x", values: v }, { store });
    r = await answerProjectSetup({ setupId: setup.id, answer: "none", values: {}, skip: true }, { store });
    r = await answerProjectSetup({ setupId: setup.id, answer: "questions", values: { path: "questions" } }, { store });
    r = await answerProjectSetup({ setupId: setup.id, answer: "no source", values: {}, skip: true }, { store });
    await assert.rejects(answerProjectSetup({ setupId: setup.id, answer: "ok", values: { decision: "d" } }, { store, craftGate: gate }), /load smut/);
    const again = await startProjectSetup("u3", { store });
    assert.equal(again.setup.id, setup.id);
    assert.match(again.prompt, /resuming/);
  });

  await test("Style: the book's style replaces the Writing Voice; without one the Voice applies", () => {
    assert.equal(chooseStyleSection("Short sentences.", "Long lush prose.").source, "book");
    assert.match(chooseStyleSection("Short sentences.", "Long lush prose.").section, /This Book's Style[\s\S]*Short sentences/);
    assert.equal(chooseStyleSection(null, "Long lush prose.").source, "voice");
    assert.equal(chooseStyleSection(null, null).source, "none");
  });

  await test("Pre-check: chapter length comes from the book's own ruling", () => {
    const ok = "Isla\n\n" + "word ".repeat(1100) + "\n\n* * *";
    assert.deepEqual(runPrecheck(ok, "prose_chapter", ["Chapters of about 1000 to 1500 words; splits are welcome."]), []);
    assert.equal(runPrecheck("Isla\n\nshort\n\n* * *", "prose_chapter", ["Chapters of about 1000 to 1500 words; splits are welcome."])[0]?.check, "length");
  });

  // ---------------- measured style (Writing Style Library method) ----------------
  await test("Style metrics: the port matches the library's Python script on the fixture", () => {
    // Expected values from running the library's measure.py on scripts/fixtures-style.txt.
    const m = measureStyle(FIXTURE);
    assert.deepEqual(
      [m.words, m.sentences, m.sentMedian, m.burstiness, m.pctShortSentences, m.pctLongSentences, m.pctOneSentenceParas, m.dialogueSharePct, m.lyAdverbsPer1k, m.similesPer1k, m.emDashPer1k, m.paraMedian],
      [168, 13, 9, 0.88, 31, 23, 50, 15, 11.9, 11.9, 0, 24]
    );
  });

  await test("Style targets: ranges come from the source; drift is reported against them", () => {
    const src = measureStyle(SOURCE);
    const t: StyleTargets = { source: "the fixture", measuredAt: "", sourceMetrics: src, ranges: deriveRanges(src) };
    assert.match(renderTargets(t), /share of long sentences \(25 words or more\), %: \d+ to \d+/);
    // A choppy draft: many very short sentences, none long.
    const choppy = Array(60).fill("He stopped. She looked. Nobody spoke. The door shut.").join("\n\n");
    const r = checkStyleDrift(choppy, t);
    assert.ok(r.drift.some((d) => d.key === "pctShortSentences" && d.direction === "too high"));
    assert.ok(r.drift.some((d) => d.key === "pctLongSentences" && d.direction === "too low"));
    assert.match(formatDriftNote(r, t), /very short sentences.*too high/);
    // The source itself sits inside its own ranges; a tiny draft isn't judged.
    assert.equal(checkStyleDrift(SOURCE, t).drift.length, 0);
    assert.equal(formatDriftNote(checkStyleDrift("Short.", t), t), "");
  });

  await test("Style: measured targets reach Hanami whether the book has its own style or uses the Voice", () => {
    const src = measureStyle(SOURCE);
    const t: StyleTargets = { source: "the fixture", measuredAt: "", sourceMetrics: src, ranges: deriveRanges(src) };
    assert.match(chooseStyleSection("Plain.", null, t).section, /This Book's Style[\s\S]*Measured Style Targets/);
    assert.match(chooseStyleSection(null, "Voice.", t).section, /Writer's Voice[\s\S]*Measured Style Targets/);
    assert.doesNotMatch(chooseStyleSection(null, "Voice.").section, /Measured/);
  });

  // ---------------- voice studio ----------------
  function voiceStore() {
    const bibles = new Map<string, VoiceBibleRow>();
    const auditions = new Map<string, VoiceAuditionRow>();
    const books = new Map<string, Record<string, unknown>>();
    let n = 0;
    const store: VoiceStore = {
      async listBibles(b) { return [...bibles.values()].filter((x) => x.book_id === b).sort((a, c) => a.version - c.version); },
      async getBible(id) { return bibles.get(id) ?? null; },
      async insertBible(row) { const r = { ...row, id: `vb-${++n}`, created_at: "", status: "draft" as const, approved_words: null }; bibles.set(r.id, r); return r; },
      async updateBible(id, patch) { bibles.set(id, { ...bibles.get(id)!, ...patch }); },
      async listAuditions(b) { return [...auditions.values()].filter((x) => x.book_id === b); },
      async getAudition(id) { return auditions.get(id) ?? null; },
      async insertAudition(row) { const r = { ...row, id: `au-${++n}`, created_at: "", author_reaction: null }; auditions.set(r.id, r); return r; },
      async updateAudition(id, patch) { auditions.set(id, { ...auditions.get(id)!, ...patch }); },
      async updateBook(id, patch) { books.set(id, { ...(books.get(id) ?? {}), ...patch }); },
    };
    return { store, bibles, books };
  }
  const CITE = { path: "style-library/01_first-person.md", quote: "First person is not one point of view." };
  const rules = (k: number, src = CITE) => Array.from({ length: k }, (_, i) => ({ rule: `Rule number ${i + 1}: keep sentences plain.`, example: "I counted the stairs because counting was easier than thinking.", sources: [src] }));

  await test("Voice studio: the library lists, searches and checks citations", () => {
    const lib = listLibrary();
    assert.ok(lib.some((e) => e.path === CITE.path && e.kind === "guide"));
    assert.ok(lib.some((e) => e.kind === "sample"));
    assert.ok(lib.some((e) => e.kind === "research"));
    assert.equal(verifyCitation(CITE), null);
    assert.match(String(verifyCitation({ path: CITE.path, quote: "First person is always one point of view." })), /Not found/);
    assert.match(String(verifyCitation({ path: "../../package.json", quote: "the name of the package" })), /./);
    assert.ok(searchLibrary("experiencing self").length > 0);
  });

  await test("Voice studio: a bible needs real citations; later versions must say what changed", async () => {
    const { store } = voiceStore();
    await assert.rejects(proposeVoiceBible({ bookId: "b1", rules: rules(3) }, store), /4 to 15 rules/);
    await assert.rejects(proposeVoiceBible({ bookId: "b1", rules: rules(5, { path: CITE.path, quote: "This sentence is not in the guide anywhere." }) }, store), /Not found/);
    await assert.rejects(proposeVoiceBible({ bookId: "b1", rules: [...rules(4), { rule: "No source", example: "x y z", sources: [] }] as never }, store), /at least one citation/);
    const v1 = await proposeVoiceBible({ bookId: "b1", narrator: "Isla", rules: rules(5) }, store);
    assert.equal(v1.bible.version, 1);
    assert.match(v1.rendered, /Narrator: Isla[\s\S]*1\. Rule number 1[\s\S]*Like this:/);
    assert.doesNotMatch(v1.rendered, /01_first-person/, "sources never reach Hanami");
    await assert.rejects(proposeVoiceBible({ bookId: "b1", narrator: "Isla", rules: rules(5) }, store), /changeNotes/);
    const v2 = await proposeVoiceBible({ bookId: "b1", narrator: "Isla", rules: rules(6), changeNotes: "Shorter, per the author." }, store);
    assert.equal(v2.bible.version, 2);
  });

  await test("Voice studio: audition, reaction, approval sets style, anchor and targets", async () => {
    const { store, bibles, books } = voiceStore();
    const v1 = (await proposeVoiceBible({ bookId: "b2", narrator: "Isla", rules: rules(5) }, store)).bible;
    let sent = "";
    const gen = async (sys: string, user: string) => { sent = sys + user; return SOURCE; };
    const deps = { store, generate: gen, narration: async () => ({ pov: "first" as const, tense: "past" as const }), targets: async () => null };
    await assert.rejects(auditionVoice({ bibleId: v1.id, scene: "She waits at a bus stop in the rain at night.", authorWords: "" }, deps), /authorWords/);
    await assert.rejects(approveVoiceBible({ bibleId: v1.id, authorWords: "yes" }, store), /Audition this version/);
    const { audition } = await auditionVoice({ bibleId: v1.id, scene: "She waits at a bus stop in the rain at night.", authorWords: "go" }, deps);
    assert.match(sent, /This Book's Voice[\s\S]*Rule number 1/);
    assert.match(sent, /first person/i);
    await recordVoiceReaction({ auditionId: audition.id, reaction: "Too cold, warm her up." }, store);
    const anchor = SOURCE.split(/\s+/).slice(0, 120).join(" ");
    await assert.rejects(approveVoiceBible({ bibleId: v1.id, authorWords: "yes", anchorText: anchor }, store), /no longer taken at approval/);
    const r = await approveVoiceBible({ bibleId: v1.id, authorWords: "That's her." }, store);
    // The anchor comes only from the book's own saved chapters.
    const chaptersText = async () => SOURCE;
    await assert.rejects(setVoiceAnchor({ bookId: "b2", text: "An audition line that was never in any chapter of the book ".repeat(8), authorWords: "this one" }, { store, chaptersText, savedChapterNumbers: async () => [1] }), /saved chapters/);
    await setVoiceAnchor({ bookId: "b2", text: anchor, authorWords: "this one" }, { store, chaptersText, savedChapterNumbers: async () => [1] });
    assert.equal(bibles.get(v1.id)!.status, "approved");
    assert.match(String(books.get("b2")!.style_guide), /Rule number 1/);
    assert.equal(books.get("b2")!.voice_anchor, anchor);
    assert.ok((books.get("b2")!.style_targets as StyleTargets).ranges.sentMedian);
    assert.ok(r.notes.some((x) => /rules only|Approved|style/.test(x)));
    // The anchor reaches Hanami with the book's style, never with the Voice.
    assert.match(chooseStyleSection("Guide.", null, null, anchor).section, /Never Its Content[\s\S]*EXAMPLE START/);
    assert.doesNotMatch(chooseStyleSection(null, "Voice.", null, anchor).section, /EXAMPLE START/);
    // A copied line from the anchor is caught.
    assert.equal(anchorLeaks(`New words here. ${anchor.split(" ").slice(10, 22).join(" ")} and more.`, anchor).length, 1);
    assert.equal(anchorLeaks("Entirely different words that share nothing with it at all today.", anchor).length, 0);
  });

  await test("Setup: the voice studio path skips the quick style questions", async () => {
    const { store } = setupStore();
    const { setup } = await startProjectSetup("u9", { store });
    const say = (values: Record<string, unknown>, skip?: boolean) => answerProjectSetup({ setupId: setup.id, answer: "x", values, skip }, { store, craftGate: async () => null });
    let r = await say({ title: "T" });
    for (const v of [{ premise: "p" }, { genre: "g" }, { pov: "first" }, { tense: "past" }, { heat: "explicit" }, { tone: "dark" }, { platform: "x" }]) r = await say(v);
    r = await say({}, true);
    assert.match(r.prompt, /voice studio/);
    await assert.rejects(say({ path: "maybe" }), /studio/);
    r = await say({ path: "studio" });
    assert.equal(r.done, true);
    assert.match(r.prompt, /propose_voice_bible/);
  });

  await test("Cast rename: whole words, possessives, no chaining, citations untouched", () => {
    const rn = validateRenames([{ from: "Lyra", to: "Tess" }, { from: "Kael", to: "Corin" }, { from: "Tess", to: "Ada" }]);
    assert.equal(applyRenames("Lyra's knife; Lyrical Kael. Tess.", rn), "Tess's knife; Lyrical Corin. Ada.");
    const b = renameBible({ narrator: "Lyra", summary: "Lyra tells it.", rules: [{ n: 1, rule: "Lyra mocks Kael.", example: "Kael, again.", sources: [{ path: "p", quote: "Lyra in a quote" }] }] }, rn);
    assert.equal(b.narrator, "Tess");
    assert.equal(b.rules[0]!.rule, "Tess mocks Corin.");
    assert.equal(b.rules[0]!.sources[0]!.quote, "Lyra in a quote");
    assert.throws(() => validateRenames([{ from: "A", to: "A" }]), /itself/);
    assert.deepEqual(findNames("no names here, Lyrical", ["Lyra"]), []);
  });

  await test("Beat shape: a boilerplate-only beat is refused; a real shape passes", async () => {
    assert.ok(beatShapeProblem("Continue the story, past tense, first person (Tess), one paragraph, then STOP when Elliot points the camera at Celeste."));
    assert.equal(beatShapeProblem(BEATS[0]!.sceneBeat), null);
    await assert.rejects(
      recordPromptApproval({ userId: "u", bookId: BOOK, chapterNumber: 594, cardReviewId: "card-rev", beats: [{ label: "thin", sceneBeat: "Continue, past tense, one paragraph, then STOP.", compiledContext: "" }], writerApproval: "Go" }, { store: approvalStore(), reviews: cardReviewStore(["passed"]), cardGate: true }),
      /almost nothing about what happens/
    );
  });

  await test("Voice to Hanami: example sentences stripped; only the named narrator's voice", () => {
    const guide = "Narrator: Tess.\n\n1. Dry about hurt.\n   Like this: My elbow came up under his jaw.\n\n---\n\nNarrator: Corin.\n\n1. Clipped.\n   Like this: He drew the knife.";
    const s = styleForHanami(guide, narratorHint("NARRATOR: Tess, eighteen. FIRST PERSON"));
    assert.match(s, /Dry about hurt/);
    assert.doesNotMatch(s, /elbow|Corin|knife/);
    assert.match(styleForHanami(guide, null), /Corin/);
    assert.doesNotMatch(styleForHanami(guide, null), /Like this/);
  });

  await test("Edit: unchanged paragraphs keep their ids and comments", () => {
    const old = [{ id: "p1", text: "First  line.", comments: [{ by: "author" }] }, { id: "p2", text: "Second line." }];
    const r = carryOverParagraphs(old, [{ id: "n1", text: "First line." }, { id: "n2", text: "Second line, fixed." }, { id: "n3", text: "New end." }]);
    assert.equal(r.kept, 1);
    assert.equal(r.changed, 2);
    assert.equal(r.paragraphs[0]!.id, "p1");
    assert.deepEqual(r.paragraphs[0]!.comments, [{ by: "author" }]);
    assert.equal(r.paragraphs[1]!.id, "n2");
  });

  console.log(`\n${passed} passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

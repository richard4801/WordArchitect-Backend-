import { getSupabaseClient } from "../lib/supabaseClient.js";
import { verifyCitation, type Citation } from "./styleLibrary.js";
import { measureStyle, deriveRanges, describeMetrics, renderTargets, MIN_SOURCE_WORDS, type StyleMetrics, type StyleTargets } from "../lib/styleMetrics.js";
import { buildTargetsSection, stripVoiceExamples, loadChaptersText } from "./bookStyle.js";
import { buildSystemPrompt } from "../routes/generateProse.js";
import { appendNarrationReminder, type NarrationSetting } from "../lib/narration.js";
import { getBookNarrationSetting } from "./narrationSetting.js";
import { generateHanamiProse } from "./llm.js";

// The Voice Studio (author's decision, 9 Dec): "if I want to start a new book,
// I work with Claude to figure out a voice that would fit the writing. And we
// fine tune till we get exactly what I want ... not ... feedback based on its
// stock training, but real data". So:
//   - a voice is a VERSIONED bible of numbered rules, each with an example
//     sentence and at least one citation into the style library
//     (docs/style-library, docs/skill-research); the backend checks every
//     quoted citation is really in the file, so a rule can't rest on Claude's
//     memory alone;
//   - each version is AUDITIONED: Hanami writes a short passage in it from a
//     scene the author picked, the passage is measured, and the author's
//     reaction is stored; the next version must say what it changed and why;
//   - the approved version becomes the book's style (books.style_guide), a
//     short passage from an approved audition becomes the voice ANCHOR sent
//     with every Hanami call (rhythm and attitude only, never content), and
//     the auditions, once long enough, become the measured targets.
// Library samples are reference for Claude only and are never sent to Hanami;
// the anchor must come from this book's own auditions.

export class VoiceStudioError extends Error {}

export const MIN_RULES = 4;
export const MAX_RULES = 15;
const MAX_RULE_WORDS = 45;
const MAX_EXAMPLE_WORDS = 45;
export const MAX_ANCHOR_WORDS = 350;
const MIN_ANCHOR_WORDS = 80;
const AUDITION_WORDS = "about 300 to 400 words";

export interface VoiceRule {
  n: number;
  rule: string;
  example: string;
  sources: Citation[];
}

export interface VoiceBibleRow {
  id: string;
  book_id: string;
  narrator: string;
  version: number;
  rules: VoiceRule[];
  summary: string | null;
  change_notes: string | null;
  status: "draft" | "approved" | "superseded";
  approved_words: string | null;
  created_at: string;
}

export interface VoiceAuditionRow {
  id: string;
  voice_bible_id: string;
  book_id: string;
  scene: string;
  text: string;
  metrics: StyleMetrics | null;
  author_reaction: string | null;
  created_at: string;
}

export interface VoiceStore {
  listBibles(bookId: string): Promise<VoiceBibleRow[]>;
  getBible(id: string): Promise<VoiceBibleRow | null>;
  insertBible(row: Omit<VoiceBibleRow, "id" | "created_at" | "status" | "approved_words">): Promise<VoiceBibleRow>;
  updateBible(id: string, patch: Partial<VoiceBibleRow>): Promise<void>;
  listAuditions(bookId: string): Promise<VoiceAuditionRow[]>;
  getAudition(id: string): Promise<VoiceAuditionRow | null>;
  insertAudition(row: Omit<VoiceAuditionRow, "id" | "created_at" | "author_reaction">): Promise<VoiceAuditionRow>;
  updateAudition(id: string, patch: Partial<VoiceAuditionRow>): Promise<void>;
  updateBook(bookId: string, patch: Record<string, unknown>): Promise<void>;
}

const sb = () => getSupabaseClient();
function must<T>(r: { data: T | null; error: { message: string } | null }, what: string): T {
  if (r.error) {
    if (/voice_bibles|voice_auditions|voice_anchor/.test(r.error.message)) throw new VoiceStudioError(`The voice studio isn't set up in the database yet (run migration 040). ${r.error.message}`);
    throw new Error(`Failed to ${what}: ${r.error.message}`);
  }
  return r.data as T;
}

export const supabaseVoiceStore: VoiceStore = {
  async listBibles(bookId) {
    return must(await sb().from("voice_bibles").select("*").eq("book_id", bookId).order("narrator").order("version"), "list voice bibles") ?? [];
  },
  async getBible(id) {
    return must(await sb().from("voice_bibles").select("*").eq("id", id).maybeSingle(), "read the voice bible");
  },
  async insertBible(row) {
    return must(await sb().from("voice_bibles").insert(row).select("*").single(), "save the voice bible");
  },
  async updateBible(id, patch) {
    must(await sb().from("voice_bibles").update(patch).eq("id", id).select("id"), "update the voice bible");
  },
  async listAuditions(bookId) {
    return must(await sb().from("voice_auditions").select("*").eq("book_id", bookId).order("created_at"), "list auditions") ?? [];
  },
  async getAudition(id) {
    return must(await sb().from("voice_auditions").select("*").eq("id", id).maybeSingle(), "read the audition");
  },
  async insertAudition(row) {
    return must(await sb().from("voice_auditions").insert(row).select("*").single(), "save the audition");
  },
  async updateAudition(id, patch) {
    must(await sb().from("voice_auditions").update(patch).eq("id", id).select("id"), "update the audition");
  },
  async updateBook(bookId, patch) {
    must(await sb().from("books").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", bookId).select("id"), "update the book");
  },
};

const wc = (s: string) => (s.match(/\S+/g) ?? []).length;
const clean = (s: unknown) => (typeof s === "string" ? s.trim() : "");

// What Hanami (and the reviewers, via books.style_guide) are given: the rules
// and their examples. The sources stay in the studio; they are for the author
// and Claude, and naming a published author to Hanami invites imitation of
// content rather than of technique.
export function renderVoiceBible(b: Pick<VoiceBibleRow, "narrator" | "summary" | "rules">): string {
  const head = b.narrator ? `Narrator: ${b.narrator}.` : "";
  const lines = b.rules.map((r) => `${r.n}. ${r.rule}\n   Like this: ${r.example}`);
  return [head, b.summary ?? "", lines.join("\n")].filter(Boolean).join("\n\n");
}

export interface ProposeParams {
  bookId: string;
  narrator?: string | undefined;
  summary?: string | undefined;
  changeNotes?: string | undefined;
  rules: { rule?: unknown; example?: unknown; sources?: unknown }[];
}

export async function proposeVoiceBible(p: ProposeParams, store: VoiceStore = supabaseVoiceStore): Promise<{ bible: VoiceBibleRow; rendered: string }> {
  const narrator = clean(p.narrator);
  if (!Array.isArray(p.rules) || p.rules.length < MIN_RULES || p.rules.length > MAX_RULES) {
    throw new VoiceStudioError(`A voice bible needs ${MIN_RULES} to ${MAX_RULES} rules (about a dozen is right); got ${Array.isArray(p.rules) ? p.rules.length : 0}.`);
  }
  const problems: string[] = [];
  const rules: VoiceRule[] = p.rules.map((r, i) => {
    const n = i + 1;
    const rule = clean(r.rule);
    const example = clean(r.example);
    if (!rule) problems.push(`Rule ${n}: the rule text is missing.`);
    else if (wc(rule) > MAX_RULE_WORDS) problems.push(`Rule ${n}: keep the rule under ${MAX_RULE_WORDS} words; make it a concrete instruction, not an essay.`);
    if (!example) problems.push(`Rule ${n}: needs an example sentence written in the voice (original, not copied from a sample).`);
    else if (wc(example) > MAX_EXAMPLE_WORDS) problems.push(`Rule ${n}: keep the example under ${MAX_EXAMPLE_WORDS} words.`);
    const sources = (Array.isArray(r.sources) ? r.sources : []).map((s) => ({ path: clean((s as Citation)?.path), quote: clean((s as Citation)?.quote) }));
    if (sources.length === 0) problems.push(`Rule ${n}: needs at least one citation { path, quote } from the style library; a rule can't rest on general knowledge alone.`);
    for (const s of sources) {
      const bad = verifyCitation(s);
      if (bad) problems.push(`Rule ${n}: ${bad}`);
    }
    return { n, rule, example, sources };
  });
  const existing = (await store.listBibles(p.bookId)).filter((b) => b.narrator === narrator);
  const version = existing.reduce((m, b) => Math.max(m, b.version), 0) + 1;
  const changeNotes = clean(p.changeNotes);
  if (version > 1 && !changeNotes) {
    problems.push(`This is version ${version}: changeNotes must say what changed from version ${version - 1} and why (which of the author's reactions, which library evidence).`);
  }
  if (problems.length) throw new VoiceStudioError(`The voice bible wasn't saved:\n- ${problems.join("\n- ")}`);
  const bible = await store.insertBible({
    book_id: p.bookId,
    narrator,
    version,
    rules,
    summary: clean(p.summary) || null,
    change_notes: changeNotes || null,
  });
  return { bible, rendered: renderVoiceBible(bible) };
}

export interface AuditionDeps {
  store?: VoiceStore;
  generate?: (systemPrompt: string, userMessage: string) => Promise<string>;
  narration?: (bookId: string) => Promise<NarrationSetting | null>;
  targets?: (bookId: string) => Promise<StyleTargets | null>;
}

// One Hanami call: the bible as the book's style, the author's scene as the
// beat. The author must have seen the scene and said go (their words are
// stored on the audition), the same rule as every other Hanami call.
export async function auditionVoice(
  p: { bibleId: string; scene: string; authorWords: string },
  deps: AuditionDeps = {}
): Promise<{ audition: VoiceAuditionRow; note: string }> {
  const store = deps.store ?? supabaseVoiceStore;
  const bible = await store.getBible(p.bibleId);
  if (!bible) throw new VoiceStudioError(`No voice bible with id ${p.bibleId}.`);
  const scene = clean(p.scene);
  if (wc(scene) < 8) throw new VoiceStudioError("scene is required: the neutral scene the author picked for the audition, in a sentence or two.");
  if (!clean(p.authorWords)) throw new VoiceStudioError("authorWords is required: the author's go for this audition, quoted. Nothing goes to Hanami without it.");
  const narration = deps.narration ? await deps.narration(bible.book_id) : await getBookNarrationSetting(bible.book_id);
  const targets = deps.targets ? await deps.targets(bible.book_id) : null;
  // Rules only, as drafting sends them: example sentences get copied as events.
  const style = `## This Book's Voice — Write In This Voice\n\n${stripVoiceExamples(renderVoiceBible(bible))}`;
  const context = [style, buildTargetsSection(targets)].filter(Boolean).join("\n\n");
  const systemPrompt = buildSystemPrompt(context, narration);
  const beat = `${scene}\n\nWrite ${AUDITION_WORDS} of this scene, in the voice above. Invent no backstory beyond what the scene needs.`;
  const userMessage = narration ? appendNarrationReminder(beat, narration) : beat;
  const text = (await (deps.generate ?? ((s, u) => generateHanamiProse(s, u)))(systemPrompt, userMessage)).trim();
  if (!text) throw new VoiceStudioError("Hanami returned nothing; try the audition again.");
  const metrics = measureStyle(text);
  const audition = await store.insertAudition({ voice_bible_id: bible.id, book_id: bible.book_id, scene: `${scene}\n\n[author's go: "${clean(p.authorWords)}"]`, text, metrics });
  const note = `Measured (${metrics.words} words, rough at this length):\n${describeMetrics(metrics)}\nShow the author the passage exactly as Hanami wrote it, then ask how it sounds and record their reaction (record_voice_reaction).`;
  return { audition, note };
}

export async function recordVoiceReaction(p: { auditionId: string; reaction: string }, store: VoiceStore = supabaseVoiceStore): Promise<VoiceAuditionRow> {
  const a = await store.getAudition(p.auditionId);
  if (!a) throw new VoiceStudioError(`No audition with id ${p.auditionId}.`);
  const reaction = clean(p.reaction);
  if (!reaction) throw new VoiceStudioError("reaction is required: the author's words about the audition, quoted.");
  const merged = a.author_reaction ? `${a.author_reaction}\n${reaction}` : reaction;
  await store.updateAudition(a.id, { author_reaction: merged });
  return { ...a, author_reaction: merged };
}

const normWords = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").split(/\s+/).filter(Boolean);

export interface ApproveParams {
  bibleId: string;
  authorWords: string;
  // A passage from one of this bible's auditions, chosen with the author.
  anchorText?: string | undefined;
  // Measure this bible's auditions into style targets (default: when they
  // add up to enough words).
  setTargets?: boolean | undefined;
}

export async function approveVoiceBible(p: ApproveParams, store: VoiceStore = supabaseVoiceStore): Promise<{ bible: VoiceBibleRow; styleGuide: string; notes: string[] }> {
  const bible = await store.getBible(p.bibleId);
  if (!bible) throw new VoiceStudioError(`No voice bible with id ${p.bibleId}.`);
  const words = clean(p.authorWords);
  if (!words) throw new VoiceStudioError("authorWords is required: the author's approval, quoted.");
  const auditions = (await store.listAuditions(bible.book_id)).filter((a) => a.voice_bible_id === bible.id);
  if (auditions.length === 0) throw new VoiceStudioError("Audition this version at least once (audition_voice) before approving it; a voice is approved on what it sounds like, not on its rules.");
  const notes: string[] = [];
  const patch: Record<string, unknown> = {};

  // The anchor is no longer set at approval from an audition (LEARNINGS
  // 2026-12-09: an audition's mare and stable boy leaked into a chapter); it
  // is chosen later from the book's own saved chapters with setVoiceAnchor.
  if (clean(p.anchorText)) throw new VoiceStudioError("anchorText is no longer taken at approval: an audition's content leaks into chapters. Approve without it; once the author has a saved chapter they like, set_voice_anchor takes a passage from it.");
  // Every approved voice of the book, one per narrator, makes up the style.
  const all = await store.listBibles(bible.book_id);
  const approved = all.filter((b) => b.status === "approved" && b.narrator !== bible.narrator);
  const styleGuide = [...approved, bible].map(renderVoiceBible).join("\n\n---\n\n");
  patch.style_guide = styleGuide;

  const auditionText = auditions.map((a) => a.text).join("\n\n");
  const m = measureStyle(auditionText);
  const wantTargets = p.setTargets ?? m.words >= MIN_SOURCE_WORDS;
  if (wantTargets) {
    if (m.words < MIN_SOURCE_WORDS) throw new VoiceStudioError(`This version's auditions add up to ${m.words} words; targets need at least ${MIN_SOURCE_WORDS}. Run another audition or leave setTargets off.`);
    const targets: StyleTargets = { source: `voice studio auditions, ${bible.narrator || "narrator"} v${bible.version}`, measuredAt: new Date().toISOString(), sourceMetrics: m, ranges: deriveRanges(m) };
    patch.style_targets = targets;
    notes.push(`Measured targets set from the auditions:\n${renderTargets(targets)}`);
  } else {
    notes.push(`Targets not changed (auditions add up to ${m.words} words; ${MIN_SOURCE_WORDS} are needed to measure them).`);
  }

  await store.updateBook(bible.book_id, patch);
  for (const b of all) {
    if (b.narrator === bible.narrator && b.id !== bible.id && b.status !== "superseded") await store.updateBible(b.id, { status: "superseded" });
  }
  await store.updateBible(bible.id, { status: "approved", approved_words: words });
  notes.push("The book's style is now this voice: Hanami, the drift check and the reviewers use it. A deliberate change later (the voice shifting over the arc) is a new version, approved the same way.");
  return { bible: { ...bible, status: "approved", approved_words: words }, styleGuide, notes };
}

export const VOICE_STUDIO_METHOD = [
  "Voice studio method:",
  "1. Load the craft guides the book calls for, and read the library: list_style_library, search_style_library, read_style_library. The first-person guide and the genre voice brief are the core; samples show technique.",
  `2. propose_voice_bible: ${MIN_RULES} to ${MAX_RULES} numbered rules (about a dozen), each a concrete, checkable instruction with an original example sentence and at least one citation { path, quote } copied exactly from the library. Show the author the rules and say where each came from.`,
  "3. Ask the author for a neutral scene (not a plot moment of the book) and their go, then audition_voice. Show Hanami's passage exactly as written.",
  "4. record_voice_reaction with the author's words. Revise: propose_voice_bible again with changeNotes saying which reaction and which evidence drove each change. Audition again. Repeat until the author says it's right.",
  "5. approve_voice_bible with the author's words (and, with 800+ audition words, the measured targets). Hanami gets the rules only; the example sentences stay here, because Hanami copies examples into scenes as events.",
  "6. Later, once the author has a saved chapter they love, set_voice_anchor can take a passage from it as the anchor. Optional; never from an audition or the library.",
  "Never tell Hanami to write like a named author, and never send library samples to Hanami.",
].join("\n");

export async function getVoiceStudio(bookId: string, store: VoiceStore = supabaseVoiceStore): Promise<{ bibles: (VoiceBibleRow & { auditions: VoiceAuditionRow[] })[]; method: string }> {
  const [bibles, auditions] = await Promise.all([store.listBibles(bookId), store.listAuditions(bookId)]);
  return { bibles: bibles.map((b) => ({ ...b, auditions: auditions.filter((a) => a.voice_bible_id === b.id) })), method: VOICE_STUDIO_METHOD };
}

// Runs of 8+ words a draft shares with the anchor: the anchor is an example
// of the voice, and Hanami copying its lines is a leak worth flagging.
export function anchorLeaks(draft: string, anchor: string, run = 8): string[] {
  const a = normWords(anchor);
  if (a.length < run) return [];
  const grams = new Set<string>();
  for (let i = 0; i + run <= a.length; i++) grams.add(a.slice(i, i + run).join(" "));
  const d = normWords(draft);
  const hits: string[] = [];
  let i = 0;
  while (i + run <= d.length) {
    if (grams.has(d.slice(i, i + run).join(" "))) {
      let j = i + run;
      while (j < d.length && grams.has(d.slice(j - run + 1, j + 1).join(" "))) j++;
      hits.push(d.slice(i, j).join(" "));
      i = j;
    } else i++;
  }
  return hits;
}

// The voice anchor, chosen by the author from the book's OWN saved chapters
// (never an audition, never the library), or cleared with text null.
export async function setVoiceAnchor(
  p: { bookId: string; text: string | null; authorWords: string; chapterNumbers?: number[] | undefined },
  deps: { store?: VoiceStore; chaptersText?: (bookId: string, numbers: number[]) => Promise<string>; savedChapterNumbers?: (bookId: string) => Promise<number[]> } = {}
): Promise<{ note: string }> {
  const store = deps.store ?? supabaseVoiceStore;
  if (!clean(p.authorWords)) throw new VoiceStudioError("authorWords is required: the author's choice, quoted.");
  if (p.text === null || !clean(p.text)) {
    await store.updateBook(p.bookId, { voice_anchor: null });
    return { note: "Voice anchor cleared; Hanami gets the voice rules only." };
  }
  const text = clean(p.text);
  const n = wc(text);
  if (n < MIN_ANCHOR_WORDS || n > MAX_ANCHOR_WORDS) throw new VoiceStudioError(`The anchor should be ${MIN_ANCHOR_WORDS} to ${MAX_ANCHOR_WORDS} words; got ${n}.`);
  const numbers = p.chapterNumbers?.length ? p.chapterNumbers : deps.savedChapterNumbers ? await deps.savedChapterNumbers(p.bookId) : await savedChapterNumbersOf(p.bookId);
  const source = await (deps.chaptersText ?? loadChaptersText)(p.bookId, numbers);
  if (!normWords(source).join(" ").includes(normWords(text).join(" "))) {
    throw new VoiceStudioError("The anchor must be copied exactly from one of this book's saved chapters (the author's own text). Auditions and library samples are never used.");
  }
  await store.updateBook(p.bookId, { voice_anchor: text });
  return { note: `Voice anchor set (${n} words, from the book's own chapters). Hanami gets it with every call as an example of rhythm, never of content.` };
}

async function savedChapterNumbersOf(bookId: string): Promise<number[]> {
  const { data, error } = await getSupabaseClient().from("manuscript_chapters").select("number").eq("book_id", bookId);
  if (error) throw new Error(`Failed to list chapters: ${error.message}`);
  return (data ?? []).map((r) => r.number as number);
}

import { getSupabaseClient } from "../lib/supabaseClient.js";
import { normalizePov, normalizeTense } from "../lib/narration.js";
import { addBookRuling } from "./bookRulings.js";
import { craftSkillsRefusal } from "../skills/guides.js";
import { measureStyle, deriveRanges, renderTargets, describeMetrics, MIN_SOURCE_WORDS, type StyleTargets } from "../lib/styleMetrics.js";
import { loadChaptersText, saveBookStyleTargets } from "./bookStyle.js";

// New Project Setup (author's decision, 5 Dec): "when a new project is
// started, Claude should set the POV and other things by asking questions ...
// it shouldn't ask in barraging lists, it should be one after the other", and
// "with the skills it has access to, it should be able to help me set up a
// writing style that fits the project after I have provided it with what the
// story is about". So:
//   - the BACKEND holds the question order; Claude only ever receives the one
//     question it should ask now, and the next is revealed only after the
//     author's answer is recorded (no list to barrage with);
//   - each answer is applied as it comes in (the book is created at the
//     title; POV and tense switch the narration check on; limits become story
//     rulings; chapter length becomes a ruling the free pre-check enforces);
//   - the style is agreed one decision at a time, after Claude has loaded the
//     craft guides the premise calls for, and saved to books.style_guide,
//     which Hanami and the reviewers use (and which replaces the writer's
//     Writing Voice for this book).
// Setup ends with the book ready. It never starts planning (author: planning
// is "an option when it seems like I have nothing").

export type SetupStepKind = "fact" | "style" | "style_confirm";

export interface SetupStep {
  id: string;
  kind: SetupStepKind;
  // What Claude should find out, in one question.
  ask: string;
  // What Claude passes in `values` (besides the author's words).
  values: string;
  optional?: boolean;
  // Style steps run only when this returns true for the answers so far.
  when?: (profile: ProjectProfile) => boolean;
}

export interface ProjectProfile {
  premise?: string;
  genre?: string;
  subgenres?: string[];
  povCharacters?: string[];
  heat?: string;
  tone?: string;
  platform?: string;
  minWords?: number;
  maxWords?: number;
  limits?: string[];
  style?: Record<string, string>;
  // The measured targets, rendered, once a style source was measured.
  styleTargets?: string;
  // "studio": the voice is built in the voice studio (9 Dec), so the quick
  // style questions are skipped; "questions": the quick questions below.
  voicePath?: "studio" | "questions";
}

const QUICK_STYLE = (p: ProjectProfile) => p.voicePath !== "studio";

const EXPLICIT = /explicit|graphic|open[- ]door|high|steamy|spicy|smut|erotic/i;

export const SETUP_STEPS: SetupStep[] = [
  { id: "title", kind: "fact", ask: "the book's working title", values: '{ "title": "..." }' },
  {
    id: "premise",
    kind: "fact",
    ask: "what the story is about: who it follows, what they want, what stands in the way, and roughly where it's heading",
    values: '{ "premise": "<the author\'s premise, in their words or a faithful summary they agreed to>", "tagline": "<optional one-line hook>" }',
  },
  { id: "genre", kind: "fact", ask: "the genre and any subgenres or tropes it leans on", values: '{ "genre": "...", "subgenres": ["..."] }' },
  {
    id: "pov",
    kind: "fact",
    ask: "whose eyes the story is told through: first person or third, and one point-of-view character or several (who)",
    values: '{ "pov": "first" | "third", "povCharacters": ["..."] }',
  },
  { id: "tense", kind: "fact", ask: "whether it is told in past tense or present tense", values: '{ "tense": "past" | "present" }' },
  {
    id: "heat",
    kind: "fact",
    ask: "how explicit the sex is on the page: none, closed-door, some, or fully explicit",
    values: '{ "heat": "none" | "closed-door" | "some" | "explicit" }',
  },
  { id: "tone", kind: "fact", ask: "the tone and mood the book should have (for example dark, tense, funny, tender)", values: '{ "tone": "..." }' },
  {
    id: "chapters",
    kind: "fact",
    ask: "where it will be published and how long a chapter should run, in words",
    values: '{ "platform": "...", "minWords": 0, "maxWords": 0 }',
  },
  {
    id: "limits",
    kind: "fact",
    ask: "anything that must never happen or be shown in this book (hard limits); it's fine to have none",
    values: '{ "limits": ["..."] }  (empty array for none)',
    optional: true,
  },
  {
    id: "voice_path",
    kind: "fact",
    ask: "how to settle the book's voice: in the voice studio (recommended for a new book: you propose a voice bible whose every rule cites the style library, Hanami auditions it on a scene they pick, and you refine it together until it's exactly right), or with the quick style questions (one decision at a time, no auditions)",
    values: '{ "path": "studio" | "questions" }',
  },
  {
    id: "style_source",
    kind: "fact",
    when: QUICK_STYLE,
    ask: "which writing the style should be modelled on: chapters of one of their own books they love (which book and chapters), or a passage they paste (at least 800 words). The backend measures it (sentence lengths, short and long sentences, one-line paragraphs, adverbs, similes) and those numbers become targets Hanami aims at; it's fine to have none",
    values: '{ "sourceBookId": "<book the chapters are in>", "chapterNumbers": [0], "sourceLabel": "<how to name it>" }  or  { "text": "<the pasted passage>", "sourceLabel": "..." }',
    optional: true,
  },
  { id: "style_narration", kind: "style", when: QUICK_STYLE, ask: "the narration: how close the narrator's voice sits, how much of their inner thought we hear, how plain or lush the language is", values: '{ "decision": "<the agreed decision, as an instruction>" }' },
  { id: "style_rhythm", kind: "style", when: QUICK_STYLE, ask: "sentence rhythm and paragraphing (long and flowing, short and punchy, or a mix, and when)", values: '{ "decision": "..." }' },
  { id: "style_dialogue", kind: "style", when: QUICK_STYLE, ask: "dialogue: how much of each scene it carries, how people speak in this world, and how lines are tagged", values: '{ "decision": "..." }' },
  { id: "style_description", kind: "style", when: QUICK_STYLE, ask: "description and figures of speech: how much setting and body detail, and whether metaphors are welcome", values: '{ "decision": "..." }' },
  { id: "style_emotion", kind: "style", when: QUICK_STYLE, ask: "emotion: whether feelings are named or shown through the body and action, and how raw the dark moments get", values: '{ "decision": "..." }' },
  {
    id: "style_sex",
    kind: "style",
    ask: "sex scenes: the words used for bodies and acts, how long scenes run, and what each one must carry (load the smut guide first)",
    values: '{ "decision": "..." }',
    when: (p) => QUICK_STYLE(p) && (EXPLICIT.test(p.heat ?? "") || /some/i.test(p.heat ?? "")),
  },
  { id: "style_hooks", kind: "style", when: QUICK_STYLE, ask: "chapter openings and endings: how a chapter starts and what it ends on", values: '{ "decision": "..." }' },
  {
    id: "style_confirm",
    kind: "style_confirm",
    when: QUICK_STYLE,
    ask: "whether the whole style guide, assembled from the decisions so far, reads right; show it to the author once, whole, and save it when they approve or after their changes",
    values: '{ "styleGuide": "<only if the author changed the assembled text: the full final text>" }',
  },
];

const STYLE_LABEL: Record<string, string> = {
  style_narration: "Narration",
  style_rhythm: "Rhythm and paragraphs",
  style_dialogue: "Dialogue",
  style_description: "Description and figures of speech",
  style_emotion: "Emotion",
  style_sex: "Sex scenes",
  style_hooks: "Chapter openings and endings",
};

export interface SetupAnswer {
  stepId: string;
  authorWords: string;
  values: Record<string, unknown>;
  skipped: boolean;
  at: string;
}

export interface ProjectSetupRow {
  id: string;
  user_id: string;
  book_id: string | null;
  step_index: number;
  answers: SetupAnswer[];
  status: "active" | "done" | "abandoned";
  created_at: string;
  updated_at: string;
}

export interface SetupStore {
  insertSetup(row: { user_id: string }): Promise<ProjectSetupRow>;
  getSetup(id: string): Promise<ProjectSetupRow | null>;
  latestActive(userId: string): Promise<ProjectSetupRow | null>;
  updateSetup(id: string, patch: Partial<ProjectSetupRow>): Promise<ProjectSetupRow>;
  createBook(row: { user_id: string; title: string }): Promise<{ id: string }>;
  updateBook(id: string, patch: Record<string, unknown>): Promise<void>;
  getProfile(bookId: string): Promise<ProjectProfile>;
  addRuling(bookId: string, ruling: string, category: string, source: string): Promise<void>;
  loadSourceText(bookId: string, chapterNumbers: number[]): Promise<string>;
  saveTargets(bookId: string, targets: StyleTargets): Promise<void>;
}

export const supabaseSetupStore: SetupStore = {
  async insertSetup(row) {
    const { data, error } = await getSupabaseClient().from("project_setups").insert(row).select("*").single();
    if (error) throw new Error(`Failed to start project setup: ${error.message}`);
    return data as ProjectSetupRow;
  },
  async getSetup(id) {
    const { data, error } = await getSupabaseClient().from("project_setups").select("*").eq("id", id).maybeSingle();
    if (error) throw new Error(`Failed to load project setup: ${error.message}`);
    return (data as ProjectSetupRow | null) ?? null;
  },
  async latestActive(userId) {
    const { data, error } = await getSupabaseClient()
      .from("project_setups")
      .select("*")
      .eq("user_id", userId)
      .eq("status", "active")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`Failed to load project setup: ${error.message}`);
    return (data as ProjectSetupRow | null) ?? null;
  },
  async updateSetup(id, patch) {
    const { data, error } = await getSupabaseClient()
      .from("project_setups")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw new Error(`Failed to save project setup: ${error.message}`);
    return data as ProjectSetupRow;
  },
  async createBook(row) {
    const { data, error } = await getSupabaseClient().from("books").insert(row).select("id").single();
    if (error) throw new Error(`Failed to create the book: ${error.message}`);
    return { id: data.id as string };
  },
  async updateBook(id, patch) {
    const { error } = await getSupabaseClient().from("books").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) throw new Error(`Failed to update the book: ${error.message}`);
  },
  async getProfile(bookId) {
    const { data, error } = await getSupabaseClient().from("books").select("project_profile").eq("id", bookId).maybeSingle();
    if (error) throw new Error(`Failed to read the book's profile: ${error.message}`);
    return ((data?.project_profile as ProjectProfile | null) ?? {}) as ProjectProfile;
  },
  async addRuling(bookId, ruling, category, source) {
    await addBookRuling({ bookId, ruling, category, source });
  },
  loadSourceText: loadChaptersText,
  saveTargets: saveBookStyleTargets,
};

export class ProjectSetupError extends Error {}

// ---------------------------------------------------------------------------
// Which step comes next.
// ---------------------------------------------------------------------------

function nextStepIndex(from: number, profile: ProjectProfile): number {
  let i = from;
  while (i < SETUP_STEPS.length && SETUP_STEPS[i]!.when && !SETUP_STEPS[i]!.when!(profile)) i++;
  return i;
}

export function assembleStyleGuide(profile: ProjectProfile): string {
  const style = profile.style ?? {};
  return Object.entries(STYLE_LABEL)
    .filter(([id]) => style[id])
    .map(([id, label]) => `${label}: ${style[id]}`)
    .join("\n");
}

const ONE_QUESTION =
  "Ask the author ONLY this, as one natural question in your own words, then STOP and wait for their answer. Do not list or preview later questions. If the answer is vague, ask one follow-up about this same thing before recording it.";

export function describeStep(setup: ProjectSetupRow, profile: ProjectProfile): string {
  const step = SETUP_STEPS[setup.step_index];
  if (!step) return "Setup is complete.";
  const n = setup.answers.length + 1;
  const lines = [`Project setup ${setup.id}, question ${n}${setup.book_id ? ` (book ${setup.book_id})` : ""}.`];
  if (step.kind === "fact") {
    lines.push(`Find out: ${step.ask}.`, ONE_QUESTION);
  } else if (step.kind === "style") {
    lines.push(
      `Style decision: ${step.ask}.`,
      ...(profile.styleTargets ? [`Fit the decision to the measured targets the author chose:\n${profile.styleTargets}`] : []),
      "Before proposing, make sure you have loaded the craft guides this premise calls for (list_craft_skills with the premise names them; get_craft_skill loads each). Then propose ONE concrete decision for this, fitted to the premise, genre, POV, heat and tone the author gave, with a one-line example sentence in that style. Ask the author to accept it or change it, then STOP and wait. Record the decision exactly as agreed, written as an instruction a writer could follow."
    );
  } else {
    const draft = assembleStyleGuide(profile);
    lines.push(`Final style check: ${step.ask}.`, "The assembled style guide:", draft || "(no style decisions recorded)", ONE_QUESTION);
  }
  if (step.optional) lines.push("The author may skip this one (pass skip: true).");
  lines.push(`When they answer, call answer_project_setup with setupId ${setup.id}, answer (their words, quoted exactly) and values ${step.values}.`);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// start / answer / get
// ---------------------------------------------------------------------------

export async function startProjectSetup(userId: string, deps: { store?: SetupStore } = {}): Promise<{ setup: ProjectSetupRow; prompt: string }> {
  const store = deps.store ?? supabaseSetupStore;
  const existing = await store.latestActive(userId);
  if (existing) {
    // One setup at a time: resume, never start a second one silently.
    const profile = existing.book_id ? await store.getProfile(existing.book_id) : {};
    return { setup: existing, prompt: `An unfinished project setup exists; resuming it.\n${describeStep(existing, profile)}` };
  }
  const setup = await store.insertSetup({ user_id: userId });
  return { setup, prompt: describeStep(setup, {}) };
}

export async function getProjectSetup(params: { setupId?: string | undefined; userId?: string | undefined }, deps: { store?: SetupStore } = {}): Promise<{ setup: ProjectSetupRow; prompt: string } | null> {
  const store = deps.store ?? supabaseSetupStore;
  const setup = params.setupId ? await store.getSetup(params.setupId) : params.userId ? await store.latestActive(params.userId) : null;
  if (!setup) return null;
  const profile = setup.book_id ? await store.getProfile(setup.book_id) : {};
  return { setup, prompt: describeStep(setup, profile) };
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

export interface AnswerParams {
  setupId: string;
  answer: string;
  values?: Record<string, unknown> | undefined;
  skip?: boolean | undefined;
}

export interface AnswerDeps {
  store?: SetupStore;
  // The craft-guide gate for style steps (injectable for tests).
  craftGate?: (bookId: string, text: string) => Promise<string | null>;
}

export async function answerProjectSetup(params: AnswerParams, deps: AnswerDeps = {}): Promise<{ setup: ProjectSetupRow; prompt: string; applied: string; done: boolean }> {
  const store = deps.store ?? supabaseSetupStore;
  const setup = await store.getSetup(params.setupId);
  if (!setup) throw new ProjectSetupError(`No project setup with id ${params.setupId}.`);
  if (setup.status !== "active") throw new ProjectSetupError(`This project setup is ${setup.status}.`);
  const step = SETUP_STEPS[setup.step_index];
  if (!step) throw new ProjectSetupError("This setup has no question left.");
  const words = params.answer?.trim() ?? "";
  if (!words) throw new ProjectSetupError("answer is required: the author's own words, quoted exactly.");
  const values = params.values ?? {};
  if (params.skip && !step.optional) throw new ProjectSetupError(`"${step.id}" can't be skipped; the book needs it.`);

  let bookId = setup.book_id;
  let profile: ProjectProfile = bookId ? await store.getProfile(bookId) : {};
  const bookPatch: Record<string, unknown> = {};
  let applied = "";

  if (!params.skip) {
    switch (step.id) {
      case "title": {
        const title = str(values.title);
        if (!title) throw new ProjectSetupError('values.title is required.');
        bookId = (await store.createBook({ user_id: setup.user_id, title })).id;
        applied = `Created the book "${title}" (bookId ${bookId}).`;
        break;
      }
      case "premise": {
        const premise = str(values.premise);
        if (!premise) throw new ProjectSetupError("values.premise is required.");
        profile.premise = premise;
        const tagline = str(values.tagline);
        if (tagline) bookPatch.tagline = tagline;
        applied = "Saved the premise.";
        break;
      }
      case "genre": {
        const genre = str(values.genre);
        if (!genre) throw new ProjectSetupError("values.genre is required.");
        const subgenres = Array.isArray(values.subgenres) ? (values.subgenres as unknown[]).map(str).filter((x): x is string => !!x) : [];
        bookPatch.genre = genre;
        bookPatch.subgenres = subgenres;
        profile.genre = genre;
        profile.subgenres = subgenres;
        applied = `Genre: ${[genre, ...subgenres].join(", ")}.`;
        break;
      }
      case "pov": {
        const pov = normalizePov(str(values.pov) ?? null);
        if (!pov) throw new ProjectSetupError('values.pov must be "first" or "third" (second person isn\'t supported by the narration check).');
        bookPatch.pov = pov;
        const chars = Array.isArray(values.povCharacters) ? (values.povCharacters as unknown[]).map(str).filter((x): x is string => !!x) : [];
        profile.povCharacters = chars;
        applied = `POV: ${pov} person${chars.length ? ` (${chars.join(", ")})` : ""}.`;
        break;
      }
      case "tense": {
        const tense = normalizeTense(str(values.tense) ?? null);
        if (!tense) throw new ProjectSetupError('values.tense must be "past" or "present".');
        bookPatch.tense = tense;
        applied = `Tense: ${tense}. The narration check is now on for this book.`;
        break;
      }
      case "heat":
      case "tone": {
        const v = str(values[step.id]);
        if (!v) throw new ProjectSetupError(`values.${step.id} is required.`);
        profile[step.id] = v;
        applied = `${step.id === "heat" ? "Heat" : "Tone"}: ${v}.`;
        break;
      }
      case "chapters": {
        const platform = str(values.platform);
        const min = Number(values.minWords);
        const max = Number(values.maxWords);
        if (platform) profile.platform = platform;
        if (Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min) {
          profile.minWords = min;
          profile.maxWords = max;
          await store.addRuling(bookId!, `Chapters of about ${min} to ${max} words; splits are welcome.`, "house_rule", "project setup");
          applied = `Chapters of about ${min} to ${max} words (the free pre-check enforces it)${platform ? `; platform ${platform}` : ""}.`;
        } else {
          applied = platform ? `Platform: ${platform}; no chapter length set.` : "No chapter length set.";
        }
        break;
      }
      case "limits": {
        const limits = Array.isArray(values.limits) ? (values.limits as unknown[]).map(str).filter((x): x is string => !!x) : [];
        profile.limits = limits;
        for (const l of limits) await store.addRuling(bookId!, l, "ruling", "project setup (hard limit)");
        applied = limits.length ? `${limits.length} hard limit(s) saved as story rulings (the gatekeeper blocks on them).` : "No hard limits.";
        break;
      }
      case "voice_path": {
        const path = str(values.path);
        if (path !== "studio" && path !== "questions") throw new ProjectSetupError('values.path must be "studio" or "questions".');
        profile.voicePath = path;
        applied = path === "studio" ? "The voice will be built in the voice studio." : "The voice will be set with the quick style questions.";
        break;
      }
      case "style_source": {
        const chapters = Array.isArray(values.chapterNumbers) ? (values.chapterNumbers as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
        const text = str(values.text) ?? (chapters.length ? await store.loadSourceText(str(values.sourceBookId) ?? bookId!, chapters) : "");
        if (!text) throw new ProjectSetupError("Pass values.chapterNumbers (with sourceBookId if the chapters are in another book) or values.text; or skip if the author has no source.");
        const m = measureStyle(text);
        if (m.words < MIN_SOURCE_WORDS) throw new ProjectSetupError(`That source is only ${m.words} words; it needs at least ${MIN_SOURCE_WORDS} for stable numbers. Ask for more chapters or a longer passage.`);
        const label = str(values.sourceLabel) ?? (chapters.length ? `chapters ${chapters.join(", ")}` : "a passage the author chose");
        const targets: StyleTargets = { source: label, measuredAt: new Date().toISOString(), sourceMetrics: m, ranges: deriveRanges(m) };
        await store.saveTargets(bookId!, targets);
        profile.styleTargets = renderTargets(targets);
        applied = `Measured ${label}:\n${describeMetrics(m)}\n${profile.styleTargets}\nTell the author these numbers in plain words; the style decisions next are fitted to them.`;
        break;
      }
      case "style_confirm": {
        const finalText = str(values.styleGuide) ?? assembleStyleGuide(profile);
        if (!finalText) throw new ProjectSetupError("There are no style decisions to save.");
        bookPatch.style_guide = finalText;
        applied = "Saved the book's style guide. Hanami and the reviewers use it from now on, in place of the personal Writing Voice for this book.";
        break;
      }
      default: {
        // A style decision.
        const decision = str(values.decision);
        if (!decision) throw new ProjectSetupError("values.decision is required: the agreed decision, written as an instruction.");
        // The style is built from the craft guides the project calls for; an
        // explicit book needs the smut guide even if its premise names no act.
        const explicit = EXPLICIT.test(profile.heat ?? "") || /some/i.test(profile.heat ?? "");
        const gate =
          deps.craftGate ??
          ((b: string, t: string) =>
            craftSkillsRefusal("Recording a style decision", b, t, "card", explicit ? { alsoRequire: [{ key: "smut", why: "the book's heat level is explicit" }] } : {}));
        const refusal = await gate(bookId!, [profile.premise, profile.genre, ...(profile.subgenres ?? []), profile.heat, profile.tone].filter(Boolean).join("\n"));
        if (refusal) throw new ProjectSetupError(refusal);
        profile.style = { ...(profile.style ?? {}), [step.id]: decision };
        applied = `${STYLE_LABEL[step.id]}: ${decision}`;
      }
    }
  } else {
    applied = `Skipped ${step.id}.`;
  }

  if (bookId) {
    bookPatch.project_profile = profile;
    await store.updateBook(bookId, bookPatch);
  }
  const answers: SetupAnswer[] = [...setup.answers, { stepId: step.id, authorWords: words, values, skipped: !!params.skip, at: new Date().toISOString() }];
  const nextIndex = nextStepIndex(setup.step_index + 1, profile);
  const done = nextIndex >= SETUP_STEPS.length;
  const updated = await store.updateSetup(setup.id, { book_id: bookId, step_index: nextIndex, answers, status: done ? "done" : "active" });
  const studio = profile.voicePath === "studio";
  const prompt = done && studio
    ? `Setup is complete; the book exists (bookId ${bookId}). Now open the voice studio with the author: get_voice_studio { bookId } shows the method. Load the craft guides the book calls for, read the style library (list_style_library, search_style_library, read_style_library), then propose a first voice bible (propose_voice_bible), every rule citing the library. Ask the author for a neutral scene to audition it on. Don't start planning.`
    : done
    ? `Setup is complete. The book is ready (bookId ${bookId}). Tell the author it's set up and carry on with whatever they want next. Don't start planning on your own; suggest the Planning Engine only if they seem to have nothing to go on.`
    : describeStep(updated, profile);
  return { setup: updated, prompt, applied, done };
}

// The drafting process, as one versioned source of truth. Ported from the
// author's "How Claude Drafts Your Chapters with Hanami" (docs/process/
// claude-hanami-drafting-process.pdf, 26 Nov 2026), with the facts that have
// changed since corrected (see CORRECTIONS below). Everything a connected
// Claude is told about the process is rendered from this file:
//   - the MCP `instructions` every client receives at connect,
//   - the MCP prompt `chapter_workflow` and the tool `get_drafting_process`,
//   - GET /api/v1/process (the human document),
//   - GET /api/v1/skills/:name/download (the Claude-side SKILL.md files).
// Book-specific rules (house rules, banned patterns, voice rulings) are NOT
// here: they are data in book_rulings, shown to every reviewer.
// Bump PROCESS_VERSION whenever any of this changes.

export const PROCESS_VERSION = "2026-12-10.1";

export interface ProcessStep {
  n: number;
  id: string;
  title: string;
  rule: string;
  source: string;
  tools: string[];
  // What the backend refuses if this step is skipped (empty = Claude's
  // discipline, not enforced).
  enforced: string;
}

export const ROLES: { party: string; role: string }[] = [
  { party: "The author", role: "Author and final authority. Gives the plot and rulings, approves cards and Hanami prompts (\"Go\"), comments on drafts, edits directly, and says when to save." },
  { party: "Claude (the drafting session)", role: "Researches the manuscript, builds the card, writes the Hanami prompts, sends them one beat at a time, corrects what comes back, assembles the chapter, answers comments, and saves with a ledger note." },
  { party: "Hanami", role: "The prose model behind generate_prose_direct (Sao10K-L3.1-70B-Hanami-x1 on Infermatic). Writes the first draft of every passage from the prompts it is given. Stateless: it remembers nothing between calls." },
  { party: "Reviewer subagents", role: "Independent reviewers, each a subagent the drafting Claude launches but does not control. The gatekeeper runs at every gate (card and prose); the craft reviewers run only when the author asks for one by name. Each fetches its own brief from the backend and submits a verdict the backend validates." },
  { party: "Craft skills", role: "The same standards as the craft reviewers, written for the writer: Claude loads the ones the work calls for (get_craft_skill) and writes the card, the prompts and the corrections by them. The backend decides which are required from the text itself." },
  { party: "WordArchitect (the backend)", role: "Holds the manuscript, Codex, notes, rulings and draft sessions; runs Hanami calls; enforces banned terms (Ghost Editor), the narration switch, the manuscript-first gate, the recorded Go and the review gate." },
];

export const STEPS: ProcessStep[] = [
  {
    n: 1,
    id: "manuscript_context",
    title: "Manuscript context first",
    rule: "Before carding, drafting or answering anything about the story, query the manuscript on everything mentioned: where the story stands, the POV character's current state, every person, place and object in the scene. The manuscript is the source of truth; memory and summaries are suspect. A name not in the Codex is looked up in the manuscript, not skipped. Search three phrasings before calling anything unsupported. A character's claim is not a fact.",
    source: "Author rulings, 18 Nov and 26 Nov",
    tools: ["search_manuscript", "get_manuscript_chapter", "get_codex_entry", "list_book_rulings"],
    enforced: "generate_prose_direct, start_scene_draft_session, request_reviews and save_manuscript_scene refuse until every name in the text has a lookup in the last 6 hours, and list the missing ones (and any name the manuscript has never mentioned).",
  },
  {
    n: 2,
    id: "timeline",
    title: "Timeline and travel times",
    rule: "Check the timeline and the pinned ledger notes so the day, the time of day and who is where all hold.",
    source: "Process, 26 Nov",
    tools: ["list_notes", "search_manuscript"],
    enforced: "",
  },
  {
    n: 3,
    id: "plot_check",
    title: "Plot check with the author",
    rule: "Lay out what the page supports, a rough shape, and the questions the checks raise. Flag plot problems the moment you see them and offer ideas.",
    source: "Author preference",
    tools: [],
    enforced: "",
  },
  {
    n: 4,
    id: "card",
    title: "Beat card (MOMENT pattern)",
    rule: "Load the craft skills the chapter calls for first (list_craft_skills with the planned content names them; get_craft_skill loads each) and build the card by them. POV, time, place, who is present, who is off the page, likely length, the hard facts Hanami must hold, the moments M1, M2, ... in order, the card's own rules, and the items still open. The card is for the author and for Claude; Hanami never sees it, only prompts built from it.",
    source: "Process, 26 Nov; craft skills as Claude's own (author, 5 Dec)",
    tools: ["list_craft_skills", "get_craft_skill"],
    enforced: "record_prompt_approval, generate_prose_direct and start_scene_draft_session refuse until every craft skill the text calls for (decided from the text: anti-slop and fundamentals always; smut when there is sexual content; werewolf genre, romance craft, secrets and reveals, serial pull when the text involves them) was loaded in the last 6 hours.",
  },
  {
    n: 5,
    id: "card_review",
    title: "Gatekeeper on the card",
    rule: "Call request_reviews with targetType beat_card and the chapter number; by default only the gatekeeper runs. Add a craft reviewer only when the author asks for it by name (skills). Launch one subagent per launch prompt. Apply the fixes to the card and report each one to the author. To re-check after fixes, pass previousReviewId: only the changed paragraphs are reviewed.",
    source: "Process, 26 Nov; gatekeeper-only by default (author, 5 Dec)",
    tools: ["request_reviews", "get_skill_review"],
    enforced: "record_prompt_approval refuses without a beat_card review for the chapter; a BLOCKED, incomplete or unfinished review goes ahead only on the author's words, quoted (writerOverride; no reason needed).",
  },
  {
    n: 6,
    id: "go",
    title: "Show the author the exact prompts and wait for Go",
    rule: "Nothing goes to Hanami until the author has seen the exact prompts (compiledContext and sceneBeat for every beat) and said Go. Then call record_prompt_approval with the beats and the author's words, quoted exactly. A new beat or a changed fact needs a new Go.",
    source: "Author rule; recorded Go decided 26 Nov",
    tools: ["record_prompt_approval"],
    enforced: "generate_prose_direct requires approvalId and refuses a sceneBeat that is not an approved beat or a declared rerun of one (rerunOfBeat + rerunReason). The author's quote and every call are listed by get_chapter_workflow.",
  },
  {
    n: 7,
    id: "one_beat",
    title: "Feed Hanami one beat at a time",
    rule: "Never the whole chapter in one call. Give shape, not script, so Hanami finds its own words; dialogue already on the page or set by the author is quoted exactly.",
    source: "Author rules",
    tools: ["generate_prose_direct", "start_scene_draft_session"],
    enforced: "",
  },
  {
    n: 8,
    id: "correct",
    title: "Correct what comes back",
    rule: "Mechanical fixes, narrow reruns of single paragraphs, and your own stitches where nothing else works. Rule 8b: don't throw away a good pass; rerun only when a pass is broken throughout. Report every change, including your own lines, and log each pass with record_scene_draft_iteration.",
    source: "Author rule 8b",
    tools: ["generate_prose_direct", "record_scene_draft_iteration", "diff_drafts"],
    enforced: "",
  },
  {
    n: 9,
    id: "assemble",
    title: "Assemble and present the whole chapter once",
    rule: "Present the chapter whole, not in bits.",
    source: "Author rule",
    tools: [],
    enforced: "",
  },
  {
    n: 10,
    id: "prose_review",
    title: "Gatekeeper on the prose",
    rule: "Call request_reviews with targetType prose_chapter (or prose_scene) on the exact assembled text; by default only the gatekeeper runs, plus any craft reviewer the author asks for by name. A free pre-check on the author's mechanical rulings (length, POV first line, * * *, banned patterns, dashes) runs first and refuses before any reviewer is launched: fix what it finds, or pass acceptPrecheck with the author's words. Apply the gatekeeper's fixes and report them. After an edit, re-check with previousReviewId: only the changed paragraphs are reviewed.",
    source: "Process, 26 Nov",
    tools: ["request_reviews", "get_skill_review"],
    enforced: "save_manuscript_scene requires skillReviewId for the exact text being saved (content hash). Only the gatekeeper can BLOCK, and only on a hard contradiction with the manuscript or a broken story ruling; style rulings and prose problems are FLAGs.",
  },
  {
    n: 11,
    id: "author_read",
    title: "The author reads and comments",
    rule: "Put the draft where the author reads and comments. Answer each comment in its own thread; report what changed.",
    source: "Process, 26 Nov",
    tools: [],
    enforced: "",
  },
  {
    n: 12,
    id: "save",
    title: "Save when the author says so",
    rule: "Check the chapter slot is empty (get_manuscript_chapter), give it a specific title (never a generic one), put the POV name on the first line and end with * * *. Save, write a pinned ledger note that includes the TIMING, then finish the draft session.",
    source: "Author rules",
    tools: ["get_manuscript_chapter", "save_manuscript_scene", "create_note", "finish_scene_draft_session"],
    enforced: "save_manuscript_scene refuses if the text differs from what was reviewed, and on a BLOCKED, incomplete or unfinished review until the author says to save anyway: pass their words, quoted, as writerOverride (no reason needed).",
  },
];

// Starting a new book (author's decision, 5 Dec).
export const NEW_PROJECT_RULES: string[] = [
  "When the author starts a new book, call start_project_setup. The backend gives you ONE question at a time; ask only that question, in your own words, and wait. Never list or preview questions.",
  "Record each answer with answer_project_setup (their words quoted, plus the values the question names). The book is created at the title; POV and tense switch on the narration check; hard limits become story rulings; chapter length becomes a ruling.",
  "Once the author has said what the story is about, load the craft guides the premise calls for and agree the project's writing style with them one decision at a time, each with a one-line example. The approved style is saved to the book and replaces the personal Writing Voice for that book, for Hanami and the reviewers.",
  "Setup also asks which writing the style should be modelled on (chapters the author loves, or a pasted passage of 800+ words). The backend measures it and saves ranges (sentence lengths, short and long sentences, one-line paragraphs, adverbs, similes) that Hanami receives as numbers. Explain the numbers to the author in plain words. For an existing book, measure_style_source then set_style_targets does the same.",
  "Setup asks how to settle the voice: the voice studio (recommended for a new book) or the quick style questions. In the studio you work from the style library, not from general knowledge: list_style_library, search_style_library, read_style_library. propose_voice_bible saves a version of about a dozen numbered rules, each a concrete instruction with an original example and a citation quoted exactly from the library (the backend checks every quote). The author picks a neutral scene and says go; audition_voice has Hanami write it in that voice; show it exactly as written; record_voice_reaction stores their words. Revise (changeNotes say what changed and why) and audition again until the author says it is right, then approve_voice_bible with their words and a passage they liked as the anchor. get_voice_studio shows every version and resumes. Never tell Hanami to write like a named author, and never send library samples to Hanami.",
  "Setup ends with the book ready. Don't start planning on your own; follow the conversation, and suggest the Planning Engine only when the author seems to have nothing to go on.",
];

export const CALL_TEMPLATE = `compiledContext:
Narrator: <POV name>, <first/third> person (<I, me / he, she>), <PAST/PRESENT> TENSE (<three example verbs>).
[who they are, where they are, what they know right now]

FACTS THAT MUST BE RIGHT:
- <EVERY person who appears or is mentioned>: who they are to the narrator,
  the back-story that bears on this scene (family, history, rank), what they
  know right now, how they speak. Family members who exist and who doesn't.
- <the place, the time, the objects in play>, stated as facts.
- What has NOT happened yet / must NOT be revealed in this passage.
No dashes. Figures of speech only if fresh. Never use <the book's banned words>.
No invented names, hair or eye colours. No one-line paragraphs.
[colour note: whose moment this is; give their angle]

Story so far:
[the last paragraph or two of ACCEPTED prose, verbatim]   <- the anchor
[first call of a chapter: the previous chapter's last paragraphs; chapter 1:
 the author's opening lines, or the first beat written by hand]

sceneBeat:   (the scene itself, in order; 20+ words of story, usually 100+)
Begin/Continue in <name>'s voice, <person>, <TENSE>. <place, moment>.
About <N> words, then STOP.
Shape: [who comes in, who does what, what each one says (gist), what the
narrator notices and thinks, in order: the whole passage, not a label]
STOP <exact stop point>. <what must NOT happen yet>

Also pass: userId, bookId, approvalId (and rerunOfBeat + rerunReason for a rerun).`;

export const CALL_PRINCIPLES: string[] = [
  "One beat per call. Hanami's scope discipline drops sharply past about one paragraph's worth of instruction.",
  "An anchor in real prose. End compiledContext with actual accepted sentences, not a summary; a summary as \"story so far\" makes it run on into new scenes.",
  "The beat goes in sceneBeat, never buried in compiledContext (it then treats the beat as already done and writes past it). The sceneBeat carries the whole shape of the passage in order, not a one-line \"continue, then STOP\": generate_prose_direct and record_prompt_approval refuse a beat with under 20 words of story. On the first Tess chapter, 18-word beats with the events moved into compiledContext had Hanami inventing on 8 of 18 calls; the previous session's beats ran a median 141 words.",
  "A full FACTS THAT MUST BE RIGHT block every call: every person who appears or is mentioned, who they are to the narrator, the back-story that bears on the scene, what they know now. A bare list of who exists is not enough: whatever is missing (parents, an illness, a holiday, grades) Hanami makes up. This matters most on a new book, where nothing has been written yet.",
  "A real story-so-far from the first call: the previous chapter's closing paragraphs, or for chapter 1 the author's opening lines. With nothing to continue from, Hanami skips the opening and invents.",
  "Explicit STOP and \"not yet\" lines, e.g. \"STOP on him knowing her. Do not describe any smell yet.\"",
  "Facts stated as facts (\"She is STILL FULLY CLOTHED\"); without them Hanami moves events early.",
  "Shape, not script: what happens and what the narrator notices; the wording is Hanami's.",
  "Restate the bans every call: Hanami invents small physical details unless told not to, every time.",
  "Spell out person and tense in compiledContext even when the book's narration switch is set; the switch also injects and verifies it, but the anchor is what holds it.",
];

export const CORRECTION_KINDS: { kind: string; when: string }[] = [
  { kind: "Mechanical fix", when: "A word, a clause, tense or punctuation is wrong but the passage works." },
  { kind: "Narrow rerun", when: "One paragraph is broken, or the author asked for a rewrite of one paragraph (generate_prose_direct with rerunOfBeat + rerunReason)." },
  { kind: "Full rerun of a beat", when: "The pass is broken throughout (rule 8b)." },
  { kind: "Claude stitch", when: "Hanami won't produce the line after a rerun, or a short bridge is needed. Always reported to the author." },
  { kind: "Author's edits", when: "The author edits directly; their text is used verbatim." },
];

export const HANAMI_BEHAVIOUR: { behaviour: string; response: string }[] = [
  { behaviour: "Runs past the stop line into invented plot", response: "Discard; add a hard limit and an explicit STOP." },
  { behaviour: "Invents named characters", response: "Discard; beat in sceneBeat, anchored in prose; \"no invented names\" every call." },
  { behaviour: "Invents family, back-story or events to fill gaps (parents, an illness, a holiday)", response: "Discard; state the missing facts in FACTS THAT MUST BE RIGHT and put the passage's events, in order, in the sceneBeat." },
  { behaviour: "Copies example sentences or sample passages it was given as if they were events", response: "Never put example prose in a prompt (the backend already strips the voice bible's examples)." },
  { behaviour: "Tense and person drift", response: "Spell out the tense with example verbs; convert by hand when the content is good." },
  { behaviour: "Echoes the prompt (bracket notes come back as prose)", response: "Reject; rephrase the beat as plain shape." },
  { behaviour: "Invents physical detail (hair, eyes, scars, objects)", response: "Cut, and restate the ban every call." },
  { behaviour: "Breaks facts on the page", response: "Rerun with the facts stated; or cut." },
  { behaviour: "Stock phrases and stale similes", response: "Cut or make plain (the anti-slop reviewer and the scan note on every draft flag them)." },
  { behaviour: "Tells the conclusion", response: "Cut; show it through the body instead." },
  { behaviour: "Won't make a character admit something", response: "Claude stitch, reported to the author." },
];

export const CRAFT_RULES: string[] = [
  "Person and tense as the book sets them. No dashes, except a dash for cut-off dialogue; ellipses for trailing words.",
  "No stock phrases. Figures of speech only if fresh (the author reversed the blanket simile ban).",
  "No invented eye or hair colours, names or history. A POV character can't name places nobody told them about, and can't see a look, only what a face does.",
  "Secrets show as shape until another character's mouth lands them; the narrator doesn't conclude a reveal for the reader.",
  "A blow needs a trigger and the other person's reaction, written through the body. Every turn gets a beat of stillness.",
  "No filler that re-narrates. Recognition is a process. Each POV colours the moment; don't re-run another POV's scene.",
  "Chapters of about 800 to 1,300 words; splits are welcome.",
  "The book's own rulings (list_book_rulings) rank above every craft rule: author rulings > manuscript facts > craft > market.",
];

export const SAVING_RULES: string[] = [
  "Slot check: get_manuscript_chapter returns no content for the chapter before saving a NEW chapter.",
  "Editing a chapter that is already saved is allowed and normal: get_manuscript_chapter for the current text (it includes the author's own edits in the app), make the change, show the author exactly what changes, and on their go call edit_manuscript_chapter with the COMPLETE chapter and their words quoted. Never use save_manuscript_scene on a saved chapter: it appends, so the chapter would hold two copies.",
  "A specific title, never a generic one; the POV name on the first line; end with * * *.",
  "Save the author's edited text verbatim with save_manuscript_scene (skillReviewId of the final text).",
  "A pinned ledger note with the TIMING, the beats, the rulings made, the next step and carry-forward rules.",
  "Mark the draft session done with finish_scene_draft_session.",
];

// What changed since the PDF was written (26 Nov), so a session working from
// an old copy is corrected.
export const CORRECTIONS: string[] = [
  "Since 10 Dec: Claude can edit saved chapters with edit_manuscript_chapter (full corrected text + the author's words). Unchanged paragraphs keep their comments, and the AI's memory of the chapter is updated in the same call. get_manuscript_chapter now reads the editor's text, so it shows the author's own app edits.",
  "Since 9 Dec (.3): the book's voice reaches Hanami as rules only, never the voice bible's example sentences (Hanami copied one, an elbow to the jaw, into a scene), and only the voice of the narrator named in the call. The anchor passage comes only from the book's own saved chapters (set_voice_anchor), never an audition. Beats need the scene's shape, at least 20 words of story.",
  "Hanami is Sao10K-L3.1-70B-Hanami-x1 on Infermatic (api.totalgpt.ai), called at temperature 1.3 with the provider's sampler preset (min_p 0.02, top_p 0.95, top_k 40, repetition penalty 1.05). The model name is not in the tool's response; it is fixed in the backend.",
  "generate_prose_direct requires bookId as well as userId. With bookId, the book's narration switch (POV + tense, when both are set on the book) is injected and the result is checked and corrected automatically.",
  "\"No similes\" is replaced by \"figures of speech only if fresh\".",
  "The gatekeeper and the craft skills now run as backend-defined reviewers: request_reviews returns one launch prompt per skill; launch one subagent per prompt; each subagent calls get_review_brief and submit_review_verdict itself.",
  "Banned terms are fixed sentence by sentence by a backend editor (Ghost Editor) before the text reaches you; the response says what it changed and warns about anything it couldn't fix.",
  "Every Hanami call needs a recorded Go (record_prompt_approval) and every save needs a review of the exact text.",
  "9 Dec: a book can carry measured style targets; every Hanami draft and every chapter review ends with a free style check against them ([Style check: ...]). Treat drift like the anti-slop note: a pointer to fix with a narrow rerun or show the author, not a verdict.",
  "5 Dec: only the gatekeeper runs by default; craft reviewers run when the author names them; the author's words alone override a block; re-reviews after fixes cover only the changed paragraphs; a free pre-check runs first; story rulings can BLOCK, style rulings only FLAG; the craft skills are Claude's own writing guides, loaded before writing; the heat skill is renamed smut and rebuilt from new research on how to write sex scenes; banned terms are fixed in the text at every save, not only in Hanami's output (the result says what changed: tell the author).",
];

export const LIMITS: string[] = [
  "The backend proves an agent asked the manuscript, not that it used the answer.",
  "The backend can't prove the author said the words quoted as their Go; it stores the quote for the author to check.",
  "A reviewer subagent could in principle be faked by the drafting session; the server-built brief, the verbatim-quote check and the stored record make that hard and visible, not impossible.",
];

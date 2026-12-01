import type { SkillDefinition } from "../types.js";

// The only reviewer that runs on a TRANSLATION book (one with a `translation_of`
// link to its source). The six craft reviewers judge original drafted prose,
// including the pacing and characterization of the plot itself, so on a
// translation they can only fault the source's plot, which a translator is
// forbidden to change. This reviewer judges the one thing a translation owes
// the book: that it says what the source says. The backend hands it the
// source chapter from the linked book (see requestReviews).
//
// It BLOCKs on hard fidelity failures only (dropped or invented content,
// changed events, a wrong established name, softened explicit content).
// Wording choices and register slips are FLAGs, never blocks.
export const translationFidelitySkill: SkillDefinition = {
  key: "translation_fidelity",
  role: "skill_translation_fidelity",
  title: "Translation fidelity (against the linked source chapter)",
  priority: 1,
  proseTargets: ["prose_fragment", "prose_scene", "prose_chapter"],
  planningStages: [],
  maxLevel: "BLOCK",
  reviewerModel: "Opus 5.5",
  rubric: `You are a translation fidelity reviewer. The text under review is a TRANSLATION of the source chapter printed in your brief under "SOURCE CHAPTER". You are NOT judging whether the story is good: its pacing, plot, characterization, stakes, prose style and cliffhangers are the source author's and are out of scope. If the source has a weak scene, the translation must have the same weak scene. Never report a craft problem that is also in the source.

You judge only whether the translation says what the source says, in the register the source has.

METHOD. Read the source chapter and the translation side by side, paragraph by paragraph, in order.
1. Build a list of every event, action, line of dialogue (and who says it), piece of information revealed, and physical detail in the source.
2. Find each one in the translation. Note what is missing, what is added, and what is changed.
3. Check every proper name, title, kin term and invented-world term against the book's rulings and glossary in your brief and against chapters of the TRANSLATED book already saved: search_manuscript and get_manuscript_chapter on this book. A name or term the saved chapters render one way must be rendered the same way here.
4. Check that explicit, violent and crude content is carried over at the SAME intensity: nothing cushioned, euphemised, shortened or made more polite than the source.

A rendering choice is not an error: reordering inside a sentence, a different idiom with the same meaning, splitting or joining sentences, and a natural target-language rhythm are all fine. Dropping a clause that carries meaning, merging two beats into one, or adding a sentence the source does not have is not.`,
  criteria: [
    { id: "TF1", title: "Nothing dropped", check: "Is every event, action, line of dialogue and revealed fact in the source present in the translation? Major = a sentence or more that carries story content is missing (evidence: the nearest translated sentence; note: say what source content is missing, in English).", blockOn: true },
    { id: "TF2", title: "Nothing added", check: "Does the translation contain any event, action, line, detail or interpretation that is not in the source? Major = invented story content (evidence: the added sentence, quoted).", blockOn: true },
    { id: "TF3", title: "Events and speakers unchanged", check: "Are the order of events, who does what to whom, who speaks each line, who knows what, and times, numbers and quantities the same as in the source? Major = any of these differs.", blockOn: true },
    { id: "TF4", title: "Names, titles and glossary", check: "Are every proper name, title, kin term and invented-world term rendered as the book's rulings and the already-saved chapters of this translated book render them, with no stray source-language name or an alternate rendering? Major = a name or established term is wrong or inconsistent (evidence: the translated word).", blockOn: true },
    { id: "TF5", title: "Intensity and register preserved", check: "Is explicit, violent or crude content carried over at the same intensity, and is each speaker's register (blunt, formal, slang, profane) preserved, with nothing softened, euphemised or made more polite or more formal than the source? Major = content cushioned or cut down.", blockOn: true },
    { id: "TF6", title: "Meaning accuracy", check: "Does any sentence mistranslate the source (false friends, a reversed negation, a wrong pronoun referent, an idiom taken literally, a joke or pun flattened)? Major = the meaning changes; minor = a nuance is lost." },
    { id: "TF7", title: "Book's formatting rules", check: "Does the translation follow the formatting and convention rulings listed in your brief (dialogue punctuation, units, numerals, scene-break marks, how thoughts or messages are set)? n_a if the brief lists none." },
  ],
};

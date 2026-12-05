import type { SkillDefinition } from "../types.js";

// Skill 03, "smut" (renamed from "heat" on 5 Dec at the author's request:
// "heat" read as sanitised). Rebuilt 5 Dec from two research briefs:
// docs/skill-research/03_erotic-high-heat.md (what a sex scene must DO: turn,
// cost, consent lines as readers draw them, size, the curvy heroine) and
// docs/skill-research/03b_writing-sex-scenes.md (HOW to write one: blocking,
// sensation, vocabulary, rhythm, dirty talk, variety, dark dynamics, shifter
// conventions, aftercare, platform placement; 46 sources). Only portable
// findings; nothing about any other book. The one hard line is the author's
// own standing ruling: a sexual assault is never shown being carried out.

const RUBRIC = `Working definition: in this genre a sex scene is two people arguing about power with their bodies, and it ends with the terms changed. It is explicit, and it is written plainly: the act finishes on the page, in the words this narrator would use. Dark is welcome. Your job is to say whether it works as a scene and as sex on the page, and exactly what to fix. If the text has no sexual content, answer every criterion n_a and say so.

A sex scene is a scene: a purpose, a goal, a conflict, and a turn. Name what is different between the two at the end, and the new problem it leaves. Escalation is not more acts: each physical step costs something new (an admission, pride, privacy, rank). A long serial also fails by repeating itself: each scene should differ from the last on at least three of who initiates, who holds power and whether it flips, pace, setting, main act, dominant sense, dialogue mode, emotional key, how it ends; and always on what changed. A third stop at the edge reads as the book flinching, and on a pay-per-chapter platform it is a chapter the reader paid for and didn't get.

Bodies must add up. Readers' most common complaint is incoherent blocking: a third hand, a garment that vanishes, a position that can't be held. Every hand and garment is accounted for, and each change of position is anchored by one concrete physical fact. Show the beats that change something, not an inventory.

Sensation is specific and in the body. Pair what the narrator sees with what they feel in their own body; use at least three senses, scent or taste among them; put the room in the scene (light, sound, temperature, surface); include one odd, specific detail that belongs only to this scene. The failures are dead metaphor, metaphor too private to share, clauses heaped up to fake urgency, and the readers' bad-sex lexicon: "velvet over steel", "womb clenching", "laved", "hot core", "tight ring", "hot jets", "bolts of pleasure", "shattering into a thousand pieces", "to the hilt", "inches", sword-and-sheath, "honey pot". At most one figure of speech per beat, fresh and from the character's own world, then plain words.

Vocabulary is direct and consistent. Explicit romance uses the direct vernacular (cock, pussy, clit, fuck, come, wet, hard) in the narrator's own voice; clinical words read cold, and euphemism ("manhood", "core", "length", "member", "her most intimate part") reads coy. The book keeps one small set of words for bodies and acts; repetition is carried by verbs, not by rotating synonyms. A character's crude words (degrading names used as power or kink) are characterisation, not narration's register. Stand-ins (a growled "Mine", growling, darkening eyes) are what a scene reaches for when nobody is saying the true thing.

Rhythm and length: build with longer, chained sentences, peak with a short sentence or short clauses, then drop to clipped beats after; no stacked one-line fragments where the house style bans them. A long build is never paid off in a page. One POV through the scene; thought arrives in short beats triggered by sensation, never paragraphs of backstory that stall the act.

Dialogue and dirty talk are characterisation: suggestion, question, command, confession. A question can carry consent and heat in one line. It turns cringe when it sounds like porn dialogue with no context, or when only one partner talks. When she answered a word in an earlier scene, this scene answers her answer.

Consent, as paying readers draw the lines: her word works, at once, and the giant who stops is the fantasy, not a softening. Consent on the page, in the characters' voices, is part of the heat. A bodily response, or what the bond reports, is not the yes; the scene works when her mouth and her body argue and her mouth wins. Rough, primal, degrading or chase play sits on top of an agreement the reader has seen or a clear yes in the moment. Dark goes in his resentment at obeying, never in overriding her. A frightened third party is never the heat; a hero who was with someone else after meeting her is not forgiven unless that relationship clearly ended or the truth reaches her. A sexual assault is never carried out on the page (the author's ruling).

Shifter conventions: during sex the werewolf stays recognisably human; the wolf shows in eyes, teeth, voice, heat, scent and instinct. A beast or other non-person form can't give or receive consent; its intimacy is touch and recognition, never sex. Heat, rut, knotting and bites must be established in the world before a scene uses them; the knot's tie time is scene time for talk, a confession or the bite. Size difference done well is the man dangerous to everyone making himself careful for one woman (and she is strong enough to hold him); done badly it is a joke about fit or pain offered as proof. A plus-size heroine is desirable from the start, food is joy, and her insecurity is not the conflict to be cured by his approval.

After: every intense scene gets care or aftermath in specific physical acts, and a consequence the next chapter shows. Placement: explicit content sits in paid chapters, never a free chapter or the synopsis; everyone is unambiguously adult; a scene split across chapters cuts at the turn, and the next chapter opens on something new.

In a plan (beat card, outline) judge what the beats commit to: the turn, the cost of each step, who says what, the act finishing on the page. On the page, judge what is written. Describe the shape of each fix; don't write the replacement lines.`;

const GUIDE = `This is how to plan, prompt and correct a sex scene for this book. It is written plainly because the scenes are explicit: a coy prompt gets a coy scene back from Hanami.

Before the card:
1. Write the scene's purpose in one line: what changes between them, and what new problem it leaves.
2. Check the last sex scene in the manuscript (search_manuscript) and make this one differ on at least three of: who initiates; who holds power and whether it flips; pace; setting; main act; dominant sense; dialogue mode (silent, commands, questions, confession, banter); emotional key; how it ends. Always on what changed.
3. Block the physical sequence privately: start position, clothing, each change of position, the finish. Put in the card only the beats that change something, each anchored by one concrete physical fact. Never a third hand; track every garment.
4. Check any heat, rut, knot or bite convention you plan to use is already established in the manuscript. If not, it needs its own earlier scene.
5. Check consent: an agreement the reader has seen, or a clear yes in the moment, under anything rough, primal or degrading. Her stop works at once. Nothing the bond reports counts as her yes. No assault is carried out on the page.

In the prompts (Hanami writes what it is given, so say it plainly):
6. Name the acts directly, in this narrator's words, from the book's own small set of words for bodies and acts (cock, pussy, clit, fuck, come, wet, hard, or whatever the manuscript already uses). Tell Hanami the act finishes on the page.
7. Ask for the room (light, sound, temperature, surface), at least three senses with scent or taste among them, what the narrator sees paired with what they feel in their own body, and one odd specific detail.
8. Forbid, every call: the bad-sex lexicon ("velvet over steel", "womb clenching", "laved", "hot core", "tight ring", "hot jets", "bolts of pleasure", "shattering into a thousand pieces", "to the hilt", "inches", sword and sheath, "honey pot"), euphemisms ("manhood", "core", "length", "member"), growled "Mine" and darkening eyes as stand-ins, and more than one figure of speech per beat.
9. Give the dialogue's shape: who says what kind of thing (a question that is also dirty talk, a command, a confession), and that both speak. Quote exactly any line the author set.
10. Ask for rhythm: longer chained sentences in the build, a short sentence or short clauses at the peak, clipped beats after; no stacked one-line paragraphs.
11. One POV. Thought comes in short beats triggered by a sensation; backstory only if it changes the next physical beat.
12. For a werewolf: human during sex; the wolf in eyes, teeth, voice, heat, scent, instinct. Use a knot's tie time for talk, a confession or the bite.
13. Size the scene to the wait: a long build is never paid off in a page. If the scene must split across chapters, cut at the turn and open the next on something new.

When it comes back, correct for: incoherent bodies (hands, clothes, positions), a coy word where a direct one belongs, a stock phrase, a figure that obscures, a character who stops sounding like themselves, a skipped act or fade, consent replaced by what the body or bond "says", the wolf taking over a human body, and a missing aftermath (care in specific physical acts, and a consequence the next chapter will show).

Placement: explicit content only in paid chapters, never a free chapter or the synopsis; everyone unambiguously adult.`;

export const smutSkill: SkillDefinition = {
  key: "smut",
  role: "skill_smut",
  title: "Smut (sex scenes)",
  priority: 5,
  proseTargets: ["beat_card", "prose_fragment", "prose_scene", "prose_chapter"],
  planningStages: ["part_beats", "hook_chapters_outline"],
  maxLevel: "FLAG",
  reviewerModel: "Opus 5.5",
  rubric: RUBRIC,
  guide: GUIDE,
  criteria: [
    { id: "SM1", title: "The scene turns", check: "Can you name the scene's goal, its conflict, what is different between the two at the end (terms, power, knowledge), and the new problem it leaves? not_met if the sex changes nothing. n_a if no sexual content." },
    { id: "SM2", title: "Escalation that costs", check: "Does each physical step pair with a new cost (an admission, pride, privacy, rank) rather than simply more acts? n_a if no sexual content or a single step." },
    { id: "SM3", title: "Not the same scene again", check: "Searching the earlier sex scenes in the manuscript, does this one differ from the last on at least three of: initiator, power, pace, setting, main act, dominant sense, dialogue mode, emotional key, ending; and on what changed? not_met if it repeats the last one's turn (another stop at the edge, another pull-away). n_a if no sexual content or no earlier sex scene exists.", requiresSource: true },
    { id: "SM4", title: "Bodies add up", check: "Is every hand and garment accounted for, with no impossible position, and is each change of position anchored by a concrete physical fact (beats shown, not an inventory)? Quote any third hand or vanished garment. n_a if no sexual content." },
    { id: "SM5", title: "Sensation in the body", check: "Does the scene pair what the POV character sees with what they feel in their own body, use at least three senses including scent or taste, put the room in it (light, sound, temperature or surface), and give one specific detail that belongs only to this scene? n_a if no sexual content." },
    { id: "SM6", title: "Plain words, no stock phrases", check: "Is the vocabulary direct and consistent with the book's register and this narrator (no coy euphemism such as 'manhood', 'core', 'length', 'member'; no clinical coldness), free of the bad-sex lexicon ('velvet over steel', 'womb clenching', 'laved', 'hot core', 'to the hilt', 'inches', 'bolts of pleasure', 'shattering', sword and sheath, 'honey pot'), with at most one fresh figure of speech per beat? Quote each failure. n_a if no sexual content." },
    { id: "SM7", title: "On the page, and sized to the wait", check: "Does the act finish on the page (no fade or skip at the point it matters), with stand-ins (a growled 'Mine', growling, darkening eyes) not carrying the beat, and is the scene long enough to pay off the build that led to it? In a plan, do the beats commit to that? n_a if no sexual content." },
    { id: "SM8", title: "Rhythm", check: "Does the sentence rhythm change between build (longer, chained), peak (short) and after (clipped), without stacked one-line fragments where the house style bans them? n_a if no sexual content or a plan.", minorOnly: true },
    { id: "SM9", title: "POV and thought", check: "Does the scene stay in one POV (switching only at a scene break), with thought arriving in short beats triggered by sensation rather than paragraphs of backstory that stall the act? n_a if no sexual content." },
    { id: "SM10", title: "Dialogue and dirty talk", check: "Does each line sound like this character, do both partners speak or answer, does it avoid porn dialogue with no context, and if she answered a word in an earlier scene, does this scene answer her answer? n_a if there is no dialogue during sexual content." },
    { id: "SM11", title: "Her word works; consent is on the page", check: "Is consent shown in the characters' own words or unmistakable actions, as part of the heat; does any stop, wait or no work at once; and is arousal, a bodily response or what the bond reports never treated as her yes? n_a if no sexual content." },
    { id: "SM12", title: "Dark under agreement; never an assault", check: "Does every rough, primal, degrading or chase element sit on an agreement the reader has seen or a clear yes in the moment; is a frightened third party never part of the heat; is cheating after the bond not forgiven without the other relationship ending or the truth reaching her; and is no sexual assault carried out on the page? n_a if no sexual content and none of these is in play." },
    { id: "SM13", title: "Shifter conventions", check: "Does the werewolf stay recognisably human during sex (the wolf in eyes, teeth, voice, heat, scent, instinct), is a beast or non-person form's intimacy kept to touch and recognition, never sex, and were any heat, rut, knot or bite conventions established before this scene? n_a if no shifter element is in the sexual content." },
    { id: "SM14", title: "Size and body as desire", check: "Where size difference figures, is it written as his care and her strength rather than a joke about fit or pain as proof; where a plus-size heroine's body or food figures, is she desirable as she is, with food as joy, not insecurity cured by his approval? n_a if neither figures." },
    { id: "SM15", title: "Aftercare and consequence", check: "After the climax, is there at least one beat of care or aftermath in specific physical acts, and (in a chapter or card) a consequence the next chapter will show? n_a if no sexual content or the scene is cut off before it ends." },
    { id: "SM16", title: "Placement", check: "Is explicit content in a paid chapter (not a free chapter or synopsis), are all participants unambiguously adult, and if the scene is split across chapters, does the cut fall at a turn? n_a if no sexual content.", minorOnly: true },
  ],
};

import { getSupabaseClient } from "../lib/supabaseClient.js";
import type { VoiceBibleRow, VoiceRule } from "./voiceStudio.js";

// Renaming a book's cast after the voice studio has run (author's request,
// 9 Dec: "carry the APPROVED voices over without re-approval or
// re-audition"). A rename is not a change of voice, so it must not cost a new
// version, a new audition or a new approval: the listed voice bibles are
// edited in place (narrator, rules, examples, summary; the library citations
// are left alone, they quote the library, not the book), and the same
// replacements are applied to the book's saved style text, the setup's POV
// list and the Codex entry titles. The anchor passage and the measured
// targets' numbers are deliberately untouched (only their source label is renamed); the result reports any old name still
// found in the anchor so Hanami isn't shown it.

export class RenameError extends Error {}

export interface Rename {
  from: string;
  to: string;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Whole-word, case-sensitive: "Lyra" and "Lyra's" change, "Lyrical" doesn't.
export function applyRenames(text: string, renames: Rename[]): string {
  if (!text) return text;
  // Longest names first, and all in one pass, so A->B, B->C can't chain.
  const sorted = [...renames].sort((a, b) => b.from.length - a.from.length);
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${sorted.map((r) => esc(r.from)).join("|")})(?![\\p{L}\\p{N}])`, "gu");
  const map = new Map(sorted.map((r) => [r.from, r.to]));
  return text.replace(re, (m) => map.get(m) ?? m);
}

export function findNames(text: string, names: string[]): string[] {
  return names.filter((n) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(n)}(?![\\p{L}\\p{N}])`, "u").test(text ?? ""));
}

export function renameBible(b: Pick<VoiceBibleRow, "narrator" | "rules" | "summary">, renames: Rename[]): { narrator: string; rules: VoiceRule[]; summary: string | null } {
  return {
    narrator: applyRenames(b.narrator, renames),
    summary: b.summary == null ? null : applyRenames(b.summary, renames),
    rules: b.rules.map((r) => ({ ...r, rule: applyRenames(r.rule, renames), example: applyRenames(r.example, renames) })),
  };
}

export function validateRenames(raw: unknown): Rename[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new RenameError("renames must be a non-empty array of { from, to }.");
  const out: Rename[] = [];
  for (const r of raw) {
    const from = typeof r?.from === "string" ? r.from.trim() : "";
    const to = typeof r?.to === "string" ? r.to.trim() : "";
    if (!from || !to) throw new RenameError("Every rename needs a non-empty from and to.");
    if (from === to) throw new RenameError(`"${from}" is renamed to itself.`);
    out.push({ from, to });
  }
  const froms = new Set(out.map((r) => r.from));
  if (froms.size !== out.length) throw new RenameError("A name appears twice in from.");
  return out;
}

export interface RenameReport {
  bibles: { id: string; was: string; now: string; version: number; status: string }[];
  styleGuideChanged: boolean;
  povCharacters: { was: string[]; now: string[] } | null;
  targetsLabel?: { was: string; now: string };
  codex: { id: string; was: string; now: string }[];
  warnings: string[];
}

export async function renameBookCharacters(p: { bookId: string; renames: Rename[]; bibleIds: string[]; codex?: boolean }): Promise<RenameReport> {
  const sb = getSupabaseClient();
  const { bookId, renames } = p;
  const report: RenameReport = { bibles: [], styleGuideChanged: false, povCharacters: null, codex: [], warnings: [] };
  const fromNames = renames.map((r) => r.from);

  // 1. Check everything before writing anything.
  const { data: book, error: be } = await sb.from("books").select("id, style_guide, project_profile, voice_anchor, style_targets").eq("id", bookId).maybeSingle();
  if (be) throw new Error(`Failed to read the book: ${be.message}`);
  if (!book) throw new RenameError(`No book with id ${bookId}.`);
  const { data: allBibles, error: le } = await sb.from("voice_bibles").select("*").eq("book_id", bookId);
  if (le) throw new Error(`Failed to read voice bibles: ${le.message}`);
  const bibles = (allBibles ?? []) as VoiceBibleRow[];
  const targets = p.bibleIds.map((id) => {
    const b = bibles.find((x) => x.id === id);
    if (!b) throw new RenameError(`Voice bible ${id} is not in this book.`);
    return b;
  });
  const updates = targets.map((b) => ({ b, next: renameBible(b, renames) }));
  for (const { b, next } of updates) {
    const clash = bibles.find((x) => x.id !== b.id && !p.bibleIds.includes(x.id) && x.narrator === next.narrator && x.version === b.version);
    if (clash) throw new RenameError(`Renaming ${b.narrator} v${b.version} to ${next.narrator} clashes with ${clash.narrator} v${clash.version} (${clash.id}), which already exists.`);
  }

  // 2. Voice bibles: in place, status and approval untouched.
  for (const { b, next } of updates) {
    const { error } = await sb.from("voice_bibles").update(next).eq("id", b.id);
    if (error) throw new Error(`Failed to update voice bible ${b.id}: ${error.message}`);
    report.bibles.push({ id: b.id, was: b.narrator, now: next.narrator, version: b.version, status: b.status });
  }

  // 3. The book's style text and setup POV list.
  const patch: Record<string, unknown> = {};
  const guide = (book.style_guide as string | null) ?? "";
  const newGuide = applyRenames(guide, renames);
  if (newGuide !== guide) {
    patch.style_guide = newGuide;
    report.styleGuideChanged = true;
  }
  const profile = (book.project_profile as Record<string, unknown> | null) ?? null;
  if (profile && Array.isArray(profile.povCharacters)) {
    const was = profile.povCharacters as string[];
    const now = was.map((s) => applyRenames(s, renames));
    if (now.join("\n") !== was.join("\n")) {
      patch.project_profile = { ...profile, povCharacters: now };
      report.povCharacters = { was, now };
    }
  }
  // The measured targets' source label (e.g. "voice studio auditions, Lyra
  // v7") is shown in every style check; only the label changes, never the
  // numbers.
  const styleTargets = book.style_targets as { source?: string } | null;
  if (styleTargets && typeof styleTargets.source === "string") {
    const label = applyRenames(styleTargets.source, renames);
    if (label !== styleTargets.source) {
      patch.style_targets = { ...styleTargets, source: label };
      report.targetsLabel = { was: styleTargets.source, now: label };
    }
  }
  if (Object.keys(patch).length) {
    const { error } = await sb.from("books").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", bookId);
    if (error) throw new Error(`Failed to update the book: ${error.message}`);
  }

  // 4. Codex titles (names only; the new name is dropped from aliases once it
  // is the title).
  if (p.codex !== false) {
    const { data: entries, error } = await sb.from("codex_entries").select("id, name, aliases").eq("book_id", bookId);
    if (error) throw new Error(`Failed to read the Codex: ${error.message}`);
    for (const e of entries ?? []) {
      const now = applyRenames(e.name as string, renames);
      if (now === e.name) continue;
      const aliases = ((e.aliases as string[] | null) ?? []).filter((a) => a !== now);
      const { error: ue } = await sb.from("codex_entries").update({ name: now, aliases, updated_at: new Date().toISOString() }).eq("id", e.id);
      if (ue) throw new Error(`Failed to rename Codex entry ${e.name}: ${ue.message}`);
      report.codex.push({ id: e.id as string, was: e.name as string, now });
    }
  }

  // 5. What was deliberately left alone, if it still holds an old name.
  const inAnchor = findNames((book.voice_anchor as string | null) ?? "", fromNames);
  if (inAnchor.length) report.warnings.push(`The voice anchor still names ${inAnchor.join(", ")} (left unchanged as asked); Hanami sees it on every call.`);
  if (profile) {
    const rest = JSON.stringify({ ...profile, povCharacters: undefined });
    const stale = findNames(rest, fromNames);
    if (stale.length) report.warnings.push(`The setup profile's other fields (premise, tone, style notes) still name ${stale.join(", ")}.`);
  }
  return report;
}

export async function deleteDraftVoiceBible(bibleId: string): Promise<{ narrator: string; version: number }> {
  const sb = getSupabaseClient();
  const { data, error } = await sb.from("voice_bibles").select("id, narrator, version, status").eq("id", bibleId).maybeSingle();
  if (error) throw new Error(`Failed to read the voice bible: ${error.message}`);
  if (!data) throw new RenameError(`No voice bible with id ${bibleId}.`);
  if (data.status !== "draft") throw new RenameError(`${data.narrator} v${data.version} is ${data.status}; only drafts can be deleted.`);
  // An audition is the author's own listening record (and its text could be
  // the anchor they'd pick); deleting the draft would cascade it away.
  const { count, error: ae } = await sb.from("voice_auditions").select("id", { count: "exact", head: true }).eq("voice_bible_id", bibleId);
  if (ae) throw new Error(`Failed to check auditions: ${ae.message}`);
  if ((count ?? 0) > 0) throw new RenameError(`${data.narrator} v${data.version} has ${count} audition(s); a draft with auditions is kept, so they aren't lost.`);
  const { error: de } = await sb.from("voice_bibles").delete().eq("id", bibleId);
  if (de) throw new Error(`Failed to delete: ${de.message}`);
  return { narrator: data.narrator as string, version: data.version as number };
}

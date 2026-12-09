// Style measurements, ported from the measuring script in the author's Writing
// Style Library (03_human-writing-and-prompting.md, Appendix). The library's
// method: models ignore adjectives ("long, flowing sentences"), so measure a
// real passage, turn the numbers into ranges, give the model the ranges, and
// measure every draft against them. Deterministic and free. The sentence
// splitter is the script's own approximate regex rule, so figures are
// approximate; that's why targets are ranges.

const ABBR = String.raw`(?:Mr|Mrs|Ms|Dr|St|Mme|Mlle|M|Jr|Sr|vs|etc|i\.e|e\.g)`;
const QUOTE = /[“"]([^”"]*)[”"]/g;
const WORD = /[A-Za-z]+(?:['’][A-Za-z]+)*/g;

export function words(text: string): string[] {
  return text.match(WORD) ?? [];
}

export function sentences(par: string): string[] {
  const p = par.replace(new RegExp(String.raw`\b(${ABBR})\.`, "g"), "$1<DOT>");
  const parts = p.split(/(?<=[.!?])([”"’)]*)\s+(?=[“"‘(A-Z_])/);
  const out: string[] = [];
  let buf = "";
  parts.forEach((chunk, i) => {
    if (i % 2 === 1) {
      buf += chunk ?? "";
      out.push(buf);
      buf = "";
    } else {
      buf += chunk ?? "";
    }
  });
  if (buf.trim()) out.push(buf);
  return out.map((s) => s.replace(/<DOT>/g, ".").trim()).filter((s) => words(s).length > 0);
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}
function pstdev(xs: number[]): number {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}
const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

const LY_EXCEPTIONS = new Set(["only", "family", "early", "really", "lily", "reply", "fly", "rely", "supply", "holy", "ugly", "lovely", "likely", "silly", "jolly", "belly", "folly"]);

export interface StyleMetrics {
  words: number;
  paragraphs: number;
  sentences: number;
  sentMedian: number;
  // Sentence-length variation (standard deviation / mean). Human prose in the
  // library runs about 0.9-1.0; low values read as monotonous.
  burstiness: number;
  pctShortSentences: number; // 5 words or fewer
  pctLongSentences: number; // 25 words or more
  paraMedian: number;
  pctOneSentenceParas: number;
  dialogueSharePct: number;
  lyAdverbsPer1k: number;
  similesPer1k: number;
  emDashPer1k: number;
}

export function splitParagraphs(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .filter((p) => p.trim() && !/^\s*[IVX]+\s*$/.test(p));
}

export function measureStyle(text: string): StyleMetrics {
  const paras = splitParagraphs(text);
  const sents = paras.flatMap((p) => sentences(p));
  const sl = sents.map((s) => words(s).length);
  const W = words(text);
  const n = Math.max(1, W.length);
  const perK = (c: number) => round((1000 * c) / n);
  const dlg = [...text.matchAll(QUOTE)].reduce((acc, m) => acc + words(m[1] ?? "").length, 0);
  const lw = W.map((w) => w.toLowerCase());
  const oneSent = paras.filter((p) => sentences(p).length === 1).length;
  const sMean = mean(sl);
  return {
    words: W.length,
    paragraphs: paras.length,
    sentences: sents.length,
    sentMedian: median(sl),
    burstiness: sMean ? round(pstdev(sl) / sMean, 2) : 0,
    pctShortSentences: sl.length ? Math.round((100 * sl.filter((x) => x <= 5).length) / sl.length) : 0,
    pctLongSentences: sl.length ? Math.round((100 * sl.filter((x) => x >= 25).length) / sl.length) : 0,
    paraMedian: median(paras.map((p) => words(p).length)),
    pctOneSentenceParas: paras.length ? Math.round((100 * oneSent) / paras.length) : 0,
    dialogueSharePct: Math.round((100 * dlg) / n),
    lyAdverbsPer1k: perK(lw.filter((w) => w.endsWith("ly") && w.length > 4 && !LY_EXCEPTIONS.has(w)).length),
    similesPer1k: perK((text.match(/\blike (?:a|an|the|some)\b|\bas if\b|\bas though\b/gi) ?? []).length),
    emDashPer1k: perK((text.match(/—|--/g) ?? []).length),
  };
}

// ---------------------------------------------------------------------------
// Targets: ranges derived from a source passage the author chose.
// ---------------------------------------------------------------------------

export interface Range {
  min: number;
  max: number;
}

export type TargetKey = "sentMedian" | "pctShortSentences" | "pctLongSentences" | "pctOneSentenceParas" | "lyAdverbsPer1k" | "similesPer1k" | "burstiness";

export interface StyleTargets {
  source: string;
  measuredAt: string;
  sourceMetrics: StyleMetrics;
  ranges: Partial<Record<TargetKey, Range>>;
}

// Source passages shorter than this give unstable numbers (the library: "Shorter
// than about 800 words and the numbers jump around").
export const MIN_SOURCE_WORDS = 800;
// A draft shorter than this is too small to judge at all.
export const MIN_CHECK_WORDS = 250;

const LABEL: Record<TargetKey, string> = {
  sentMedian: "typical (median) sentence length, in words",
  pctShortSentences: "share of very short sentences (5 words or fewer), %",
  pctLongSentences: "share of long sentences (25 words or more), %",
  pctOneSentenceParas: "share of one-sentence paragraphs, %",
  lyAdverbsPer1k: "-ly adverbs per 1,000 words",
  similesPer1k: "similes per 1,000 words (like a / as if / as though)",
  burstiness: "variation in sentence length (higher = more mixed)",
};

const clamp0 = (x: number) => Math.max(0, round(x));

export function deriveRanges(m: StyleMetrics): Partial<Record<TargetKey, Range>> {
  return {
    sentMedian: { min: clamp0(m.sentMedian - 2), max: round(m.sentMedian + 2) },
    pctShortSentences: { min: clamp0(m.pctShortSentences - 8), max: round(m.pctShortSentences + 8) },
    pctLongSentences: { min: clamp0(m.pctLongSentences - 6), max: round(m.pctLongSentences + 8) },
    pctOneSentenceParas: { min: clamp0(m.pctOneSentenceParas - 10), max: round(m.pctOneSentenceParas + 10) },
    lyAdverbsPer1k: { min: 0, max: round(m.lyAdverbsPer1k * 1.3 + 2) },
    similesPer1k: { min: 0, max: round(Math.max(m.similesPer1k * 1.5, m.similesPer1k + 1)) },
    burstiness: { min: clamp0(m.burstiness - 0.2), max: round(m.burstiness + 0.3, 2) },
  };
}

export function describeMetrics(m: StyleMetrics): string {
  return [
    `${m.words} words, ${m.sentences} sentences, ${m.paragraphs} paragraphs.`,
    `Median sentence ${m.sentMedian} words; ${m.pctShortSentences}% of sentences 5 words or fewer; ${m.pctLongSentences}% 25 words or more; variation ${m.burstiness}.`,
    `Median paragraph ${m.paraMedian} words; ${m.pctOneSentenceParas}% one-sentence paragraphs; dialogue ${m.dialogueSharePct}% of words.`,
    `Per 1,000 words: ${m.lyAdverbsPer1k} -ly adverbs, ${m.similesPer1k} similes, ${m.emDashPer1k} dashes.`,
  ].join("\n");
}

// The targets as rules Hanami (and Claude) can aim at: numbers, not adjectives.
export function renderTargets(t: StyleTargets): string {
  const lines = (Object.keys(t.ranges) as TargetKey[]).map((k) => {
    const r = t.ranges[k]!;
    return `- ${LABEL[k]}: ${r.min} to ${r.max}`;
  });
  return [`Measured targets (from ${t.source}; aim inside these ranges):`, ...lines].join("\n");
}

export interface DriftItem {
  key: TargetKey;
  label: string;
  value: number;
  range: Range;
  direction: "too high" | "too low";
}

export function checkStyleDrift(text: string, t: StyleTargets): { metrics: StyleMetrics; drift: DriftItem[]; tooShort: boolean } {
  const metrics = measureStyle(text);
  if (metrics.words < MIN_CHECK_WORDS) return { metrics, drift: [], tooShort: true };
  const drift: DriftItem[] = [];
  for (const k of Object.keys(t.ranges) as TargetKey[]) {
    const r = t.ranges[k]!;
    const v = metrics[k];
    if (v < r.min) drift.push({ key: k, label: LABEL[k], value: v, range: r, direction: "too low" });
    else if (v > r.max) drift.push({ key: k, label: LABEL[k], value: v, range: r, direction: "too high" });
  }
  return { metrics, drift, tooShort: false };
}

export function formatDriftNote(result: ReturnType<typeof checkStyleDrift>, t: StyleTargets): string {
  if (result.tooShort) return "";
  if (!result.drift.length) return `[Style check (free, measured against ${t.source}): inside every target range.]`;
  const items = result.drift.map((d) => `${d.label} is ${d.value} (${d.direction}; target ${d.range.min} to ${d.range.max})`);
  const rough = result.metrics.words < MIN_SOURCE_WORDS ? " Rough on a passage this short." : "";
  return `[Style check (free, measured against ${t.source}): ${items.join("; ")}.${rough} A pointer, not a verdict: fix it with a narrow rerun or tell the author.]`;
}

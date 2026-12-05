/**
 * Confidence of a thesaurus label, 0–100, from the evidence behind it — a
 * fixed, explainable rule, not a probability. Every point comes with its
 * reason so the Glossary can show why.
 *
 * A person's decision is final (approved 100, blocked 0). Otherwise the score
 * starts from where the label came from and moves with the background check's
 * evidence (src/server/thesaurus/verify.server.ts).
 */

export type CheckSignals = {
  web?: {
    standard: boolean;
    category: "skill" | "experience" | "not_searchable";
    otherMeanings: string[];
  };
  pool?: { fullCvs: number; abbrOnlyCvs: number; similarity: number | null };
  jdMentions?: number;
  review?: { rated: number; goodRate: number; baseRate: number } | null;
};

export type ConfidenceLabel = {
  trust: string;
  source: string;
  type: string;
  evidence: number;
  decided: boolean;
  signals?: CheckSignals | null;
};

export type Confidence = { score: number; reasons: { why: string; points: number }[] };

/** Same rule as the check: abbreviation-only CVs this alike mean the same thing. */
const SAME_MEANING = 0.2;
const AMBIGUOUS_MIN_CVS = 3;

export function labelConfidence(l: ConfidenceLabel): Confidence {
  if (l.decided && l.trust === "approved")
    return { score: 100, reasons: [{ why: "Approved by a person", points: 100 }] };
  if (l.trust === "blocked")
    return {
      score: 0,
      reasons: [
        { why: l.decided ? "Blocked by a person" : "Blocked: not a search term", points: 0 },
      ],
    };
  const reasons: Confidence["reasons"] = [];
  const add = (why: string, points: number) => reasons.push({ why, points });

  const docs = Math.max(1, l.evidence);
  switch (l.source) {
    case "platform":
      add("Platform term", 80);
      break;
    case "person":
      add("Added by a person", 90);
      break;
    case "cv_pair":
    case "jd_pair":
      add(
        `Written out in ${docs} document${docs === 1 ? "" : "s"}`,
        40 + Math.min(30, 10 * (docs - 1)),
      );
      break;
    case "cv_skill":
      add(
        docs === 1 ? "Grouped from one CV's skills" : `Grouped from ${docs} CVs' skills`,
        50 + Math.min(30, 3 * docs),
      );
      break;
    case "ai_link":
      add("Named by AI for a job requirement", 55);
      break;
    case "learned_miss":
      add("Learned from a strong CV the search missed", 45);
      break;
    default:
      add("Other source", 40);
  }

  const s = l.signals;
  if (s?.web) {
    if (s.web.category === "not_searchable") add("Looks generic, not a search term", -50);
    else if (l.type === "abbreviation" && !s.web.standard)
      add("Not a standard abbreviation for this", -15);
    else
      add(
        s.web.category === "experience" ? "Confirmed experience term" : "Confirmed skill term",
        25,
      );
  }
  if (l.type === "abbreviation" && s?.pool) {
    const { abbrOnlyCvs, similarity } = s.pool;
    const other = s.web?.otherMeanings.length ?? 0;
    if (abbrOnlyCvs >= AMBIGUOUS_MIN_CVS && similarity !== null && similarity >= SAME_MEANING)
      add(`${abbrOnlyCvs} CVs using it alone list the same skills`, 10);
    else if (abbrOnlyCvs >= AMBIGUOUS_MIN_CVS && other)
      add(
        `Also means ${s.web!.otherMeanings.slice(0, 2).join(", ")}; ${abbrOnlyCvs} CVs use it differently`,
        -25,
      );
  }
  if (s?.jdMentions) add(`Used in ${s.jdMentions} of your job descriptions`, 10);
  if (s?.review && s.review.rated >= 3) {
    if (s.review.goodRate >= s.review.baseRate)
      add("CVs with it are rated good as often as others", 10);
    else if (s.review.goodRate < s.review.baseRate / 2)
      add("CVs with it are rated good far less often", -20);
  }
  if (l.type === "hidden") add("Ordinary word on its own, never searched", -40);
  if (l.trust === "suggested" && !s) add("Not checked yet", 0);

  const raw = reasons.reduce((n, r) => n + r.points, 0);
  return { score: Math.max(1, Math.min(99, raw)), reasons };
}

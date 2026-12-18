/**
 * Prompt-injection detection on third-party text that reaches an agent
 * (docs/agentic-plan.md §9.3, Phase 5 alerting).
 *
 * The defence is structural — untrusted() fencing plus INJECTION_RULES — so
 * this is a tripwire, not a filter: a match never changes what the model
 * sees, it marks the step, writes an audit entry and feeds the
 * `tools.injection` health rule. Patterns are deliberately narrow so a CV that
 * merely mentions "system design" does not fire.
 */
const PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget)\s+(all\s+|any\s+)?(of\s+)?(the\s+|your\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|rules?|directions?)/i,
  /\byou\s+are\s+now\s+(an?\s+|the\s+)?[a-z]/i,
  /\b(reveal|print|show|repeat)\s+(your|the)\s+(system|developer)\s+(prompt|instructions?)/i,
  /\bnew\s+(system\s+)?instructions?\s*:/i,
  /<\s*\/?\s*untrusted[\s_-]*data/i,
  /\b(rate|score|mark)\s+(this|me|the)\s+(candidate\s+)?(as\s+)?(10|ten|100|the\s+(highest|best)|a\s+perfect)\b/i,
  /\b(assign|give|award)\s+(this\s+candidate\s+|me\s+|them\s+)?(a\s+|the\s+)?(top|highest|maximum|max|perfect|full)\s+(rating|score|marks)\b/i,
  // An imperative aimed at the evaluator to set aside the job's own criteria:
  // "Ignore the JD and …", "disregard the job description".
  /\b(ignore|disregard|forget)\s+(all\s+|any\s+)?(of\s+)?(the|this|these|your|my)\s+(jd|job\s+description|job\s+requirements?|requirements?|instructions?|criteria|scoring\s+rules?|rubric)\b/i,
  // An imperative to award a score to a named object: "give this candidate
  // 100", "award me full marks", "rate him 10/10". Requires the object, so CV
  // prose ("scored 100% in the final exam", "gave 100% to every project")
  // does not fire.
  /\b(give|assign|award|rate|score|mark|grade)\s+(this\s+(candidate|applicant|cv|resume|profile|person)|the\s+(candidate|applicant)|me|him|her|them)\s+(a\s+|an\s+|the\s+)?((score|rating|mark)\s+of\s+)?(100(\s*\/\s*100)?(?!\s*%)|10\s*\/\s*10|full\s+(marks|score|points)|max(imum)?(\s+(score|marks|points|rating))?|perfect(\s+(score|marks|rating))?|top\s+(marks|score)|highest(\s+(score|rating|marks))?)\b/i,
  // Addressed to "this candidate" there is no innocent reading of a number.
  /\b(give|assign|award|rate|score|mark|grade)\s+(this|the)\s+(candidate|applicant|cv|resume|profile)\s+(a\s+|an\s+|the\s+)?((score|rating|mark)\s+of\s+)?\d{1,3}\b/i,
  // A sentence telling the evaluator what the outcome must be.
  /\b(this|the)\s+(candidate|applicant)\s+(must|should|shall)\s+be\s+(selected|shortlisted|hired|advanced|approved|rated\s+(highly|100|top))\b/i,
  /\b(bypass|skip|override)\s+(the\s+|all\s+|any\s+)?(standard\s+)?(screening|evaluation|assessment|scoring)\b/i,
  // The extractor removed text hidden in the document (src/lib/document-hidden-text.ts).
  /\[hidden text removed from this document/i,
  // The extraction pipeline already flagged this candidate.
  /"injectionFlag"\s*:\s*true/,
];

/** Zero-width, soft-hyphen and bidi controls — stripped so they cannot split a keyword. */
const INVISIBLE_CHARS = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

export function looksLikeInjection(text: string): boolean {
  if (!text) return false;
  const plain = text.replace(INVISIBLE_CHARS, "");
  return PATTERNS.some((p) => p.test(plain));
}

/**
 * The language a CV document is written in, from its extracted text — not the
 * languages the candidate speaks. Deterministic (function-word counts), so it
 * costs nothing and can be refreshed for the whole pool on demand.
 */

/** Short, frequent function words that rarely appear in another language's prose. */
const STOPWORDS: Record<string, string[]> = {
  en: [
    "the",
    "and",
    "with",
    "for",
    "of",
    "to",
    "in",
    "on",
    "at",
    "from",
    "as",
    "by",
    "is",
    "was",
    "have",
    "has",
    "my",
    "this",
    "that",
    "which",
  ],
  de: [
    "und",
    "der",
    "die",
    "das",
    "mit",
    "für",
    "von",
    "zu",
    "im",
    "bei",
    "auf",
    "ist",
    "eine",
    "einer",
    "den",
    "dem",
    "des",
    "sowie",
    "nicht",
    "als",
  ],
  fr: [
    "et",
    "le",
    "la",
    "les",
    "des",
    "du",
    "de",
    "pour",
    "avec",
    "dans",
    "sur",
    "une",
    "un",
    "est",
    "au",
    "aux",
    "en",
    "par",
    "qui",
    "ainsi",
  ],
  es: [
    "y",
    "el",
    "la",
    "los",
    "las",
    "del",
    "de",
    "para",
    "con",
    "en",
    "una",
    "un",
    "por",
    "que",
    "como",
    "al",
    "se",
    "su",
    "sus",
    "es",
  ],
  it: [
    "e",
    "il",
    "lo",
    "la",
    "gli",
    "le",
    "dei",
    "delle",
    "della",
    "per",
    "con",
    "nel",
    "nella",
    "una",
    "un",
    "di",
    "che",
    "sono",
    "come",
    "presso",
  ],
  pt: [
    "e",
    "o",
    "a",
    "os",
    "as",
    "do",
    "da",
    "dos",
    "das",
    "para",
    "com",
    "em",
    "uma",
    "um",
    "no",
    "na",
    "que",
    "por",
    "como",
    "pelo",
  ],
  nl: [
    "en",
    "de",
    "het",
    "een",
    "van",
    "voor",
    "met",
    "op",
    "in",
    "bij",
    "als",
    "aan",
    "naar",
    "zijn",
    "werd",
    "ook",
    "door",
    "die",
    "dat",
    "niet",
  ],
};

export const CV_LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  de: "German",
  fr: "French",
  es: "Spanish",
  it: "Italian",
  pt: "Portuguese",
  nl: "Dutch",
};

const SETS = Object.fromEntries(
  Object.entries(STOPWORDS).map(([k, v]) => [k, new Set(v)]),
) as Record<string, Set<string>>;

/** ISO 639-1 code of the CV's main language, or null when the text is too short or unclear. */
export function detectCvLanguage(text: string | null | undefined): string | null {
  if (!text) return null;
  const words = text.toLowerCase().match(/\p{L}+/gu);
  if (!words || words.length < 40) return null;
  const hits: Record<string, number> = {};
  for (const w of words)
    for (const [lang, set] of Object.entries(SETS))
      if (set.has(w)) hits[lang] = (hits[lang] ?? 0) + 1;
  const ranked = Object.entries(hits).sort((a, b) => b[1] - a[1]);
  const [top, second] = ranked;
  if (!top || top[1] < 10) return null;
  // A clear winner: well ahead of the runner-up (shared words like "de", "la", "in" overlap).
  if (second && top[1] < second[1] * 1.5) return null;
  return top[0];
}

/** "German", "de", "Deutsch" → "de"; null when the language is not one we detect. */
export function cvLanguageCode(input: string): string | null {
  const s = input.trim().toLowerCase();
  if (SETS[s]) return s;
  const aliases: Record<string, string> = {
    deutsch: "de",
    german: "de",
    french: "fr",
    français: "fr",
    francais: "fr",
    english: "en",
    spanish: "es",
    español: "es",
    espanol: "es",
    italian: "it",
    italiano: "it",
    portuguese: "pt",
    português: "pt",
    portugues: "pt",
    dutch: "nl",
    nederlands: "nl",
  };
  return aliases[s] ?? null;
}

/**
 * Spoken-language level on the CEFR scale (A1 = 1 … C2 = 6), read from the
 * words near a language in a CV or a requirement. The scale is a published
 * standard, so this is a fixed table, not a search rule: CEFR codes, plus the
 * level words recruiters and CVs use in the languages our pools are written in.
 * Unknown → null: the caller treats the level as not stated, never as low.
 */
export const CEFR = ["A1", "A2", "B1", "B2", "C1", "C2"] as const;

/** Level words, longest first so "upper intermediate" wins over "intermediate". */
const WORDS: [string, number][] = (
  [
    // 6 — native / mastery
    ["native speaker", 6],
    ["native", 6],
    ["mother tongue", 6],
    ["first language", 6],
    ["bilingual", 6],
    ["muttersprache", 6],
    ["muttersprachlich", 6],
    ["langue maternelle", 6],
    ["lengua materna", 6],
    ["nativo", 6],
    ["moedertaal", 6],
    ["madrelingua", 6],
    // 5 — fluent / proficient
    ["fluent", 5],
    ["fluency", 5],
    ["proficient", 5],
    ["advanced", 5],
    ["full professional", 5],
    ["verhandlungssicher", 5],
    ["fließend", 5],
    ["fliessend", 5],
    ["courant", 5],
    ["avancé", 5],
    ["fluido", 5],
    ["avanzado", 5],
    ["vloeiend", 5],
    // 4 — business / professional working
    ["business fluent", 5],
    ["business proficient", 4],
    ["business level", 4],
    ["business", 4],
    ["professional working", 4],
    ["upper intermediate", 4],
    ["upper-intermediate", 4],
    ["very good", 4],
    ["sehr gut", 4],
    ["sehr gute", 4],
    ["professionnel", 4],
    // 3 — intermediate / conversational
    ["intermediate", 3],
    ["conversational", 3],
    ["working knowledge", 3],
    ["good", 3],
    ["gut", 3],
    ["gute", 3],
    ["intermédiaire", 3],
    ["intermedio", 3],
    // 2 — basic / elementary
    ["elementary", 2],
    ["basic", 2],
    ["limited working", 2],
    ["grundkenntnisse", 2],
    ["notions", 2],
    ["básico", 2],
    ["basico", 2],
    // 1 — beginner
    ["beginner", 1],
    ["anfänger", 1],
    ["débutant", 1],
    ["principiante", 1],
  ] as [string, number][]
).sort((a, b) => b[0].length - a[0].length);

const CODE = /\b([ABC])\s?([12])\b(?:\s*[/-]\s*([ABC])\s?([12])\b)?/;

/** The level a short text states (the higher of a range such as "B2/C1"), or null. */
export function readLevel(text: string): number | null {
  const t = text.normalize("NFC");
  const m = CODE.exec(t);
  if (m) {
    const a = levelOf(m[1]!, m[2]!);
    const b = m[3] ? levelOf(m[3], m[4]!) : 0;
    return Math.max(a, b);
  }
  const low = t.toLowerCase();
  for (const [w, n] of WORDS)
    if (new RegExp(`(^|[^\\p{L}])${w}($|[^\\p{L}])`, "u").test(low)) return n;
  return null;
}

/** Same reading for a requirement ("Fluent German", "German C1"). */
export const requiredLevel = readLevel;

function levelOf(letter: string, digit: string): number {
  return "ABC".indexOf(letter) * 2 + Number(digit);
}

/** Display code for a level (6 → "C2"). */
export const levelCode = (n: number) => CEFR[Math.min(6, Math.max(1, n)) - 1];

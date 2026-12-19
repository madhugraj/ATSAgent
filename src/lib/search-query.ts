/**
 * The pool search box's boolean form: `Java AND (Kafka OR RabbitMQ) NOT intern`.
 *
 * Operators are the upper-case words AND, OR, NOT (and brackets); everything
 * between them is one phrase, so a plain "team lead" stays a phrase search.
 * "quoted text" is always one phrase, operators inside it included. AND binds
 * tighter than OR; NOT applies to the phrase or bracket after it, and a NOT
 * after a phrase reads as AND NOT. Pure, character by character: the server reads each phrase by
 * thesaurus and meaning (src/server/thesaurus/semantic-search.server.ts).
 */
import { normaliseSearch, plainSearch } from "./search-text";

export type SearchNode =
  | { kind: "term"; text: string }
  | { kind: "not"; node: SearchNode }
  | { kind: "and" | "or"; nodes: SearchNode[] };

type Token =
  { t: "op"; v: "AND" | "OR" | "NOT" | "(" | ")" } | { t: "word"; v: string; quoted?: boolean };

const OPS = new Set(["AND", "OR", "NOT"]);

const SPACE = new Set([" ", "\t", "\n", "\r"]);

/**
 * The raw pieces of the query, read one character at a time: "quoted text",
 * brackets, and bare words split on whitespace.
 */
function pieces(q: string): { kind: "quoted" | "bracket" | "bare"; v: string }[] {
  const out: { kind: "quoted" | "bracket" | "bare"; v: string }[] = [];
  let i = 0;
  while (i < q.length) {
    const ch = q[i]!;
    if (SPACE.has(ch)) i++;
    else if (ch === "(" || ch === ")") {
      out.push({ kind: "bracket", v: ch });
      i++;
    } else if (ch === '"') {
      const end = q.indexOf('"', i + 1);
      const stop = end === -1 ? q.length : end;
      out.push({ kind: "quoted", v: q.slice(i + 1, stop).trim() });
      i = stop + 1;
    } else {
      let j = i;
      while (j < q.length && !SPACE.has(q[j]!) && q[j] !== "(" && q[j] !== ")" && q[j] !== '"') j++;
      out.push({ kind: "bare", v: q.slice(i, j) });
      i = j;
    }
  }
  return out;
}

/** True when the text uses the boolean form (an operator word or a bracket). */
export function isBooleanQuery(q: string): boolean {
  return pieces(q).some((p) => p.kind === "bracket" || (p.kind === "bare" && OPS.has(p.v)));
}

function tokenize(q: string): Token[] {
  const out: Token[] = [];
  for (const p of pieces(q)) {
    const prev = out[out.length - 1];
    if (p.kind === "quoted") {
      if (p.v) out.push({ t: "word", v: p.v, quoted: true });
    } else if (p.kind === "bracket") out.push({ t: "op", v: p.v as "(" | ")" });
    else if (OPS.has(p.v)) out.push({ t: "op", v: p.v as "AND" | "OR" | "NOT" });
    // Adjacent bare words form one phrase ("team lead"); quoted phrases stay apart.
    else if (prev?.t === "word" && !prev.quoted) prev.v = `${prev.v} ${p.v}`;
    else out.push({ t: "word", v: p.v });
  }
  return out;
}

/** The query as a tree, or null when it has no searchable phrase. Never throws. */
export function parseSearchQuery(q: string): SearchNode | null {
  const toks = tokenize(q);
  let pos = 0;
  const peek = () => toks[pos];

  const primary = (): SearchNode | null => {
    const tok = peek();
    if (!tok) return null;
    if (tok.t === "word") {
      pos++;
      return { kind: "term", text: tok.v };
    }
    if (tok.v === "NOT") {
      pos++;
      const n = primary();
      return n ? { kind: "not", node: n } : null;
    }
    if (tok.v === "(") {
      pos++;
      const n = orExpr();
      if (peek()?.t === "op" && peek()?.v === ")") pos++;
      return n;
    }
    // A stray operator or ")" — skip it.
    pos++;
    return primary();
  };

  const andExpr = (): SearchNode | null => {
    const nodes: SearchNode[] = [];
    const first = primary();
    if (first) nodes.push(first);
    for (;;) {
      const tok = peek();
      if (!tok || (tok.t === "op" && (tok.v === "OR" || tok.v === ")"))) break;
      if (tok.t === "op" && tok.v === "AND") pos++;
      const n = primary();
      if (n) nodes.push(n);
      else break;
    }
    return nodes.length === 0 ? null : nodes.length === 1 ? nodes[0]! : { kind: "and", nodes };
  };

  const orExpr = (): SearchNode | null => {
    const nodes: SearchNode[] = [];
    const first = andExpr();
    if (first) nodes.push(first);
    while (peek()?.t === "op" && peek()?.v === "OR") {
      pos++;
      const n = andExpr();
      if (n) nodes.push(n);
    }
    return nodes.length === 0 ? null : nodes.length === 1 ? nodes[0]! : { kind: "or", nodes };
  };

  const tree = orExpr();
  return tree && hasTerm(tree) ? tree : null;
}

function hasTerm(n: SearchNode): boolean {
  if (n.kind === "term") return true;
  if (n.kind === "not") return hasTerm(n.node);
  return n.nodes.some(hasTerm);
}

/** Every phrase in the tree (to expand each once). */
export function searchTerms(n: SearchNode): string[] {
  if (n.kind === "term") return [n.text];
  if (n.kind === "not") return searchTerms(n.node);
  return [...new Set(n.nodes.flatMap(searchTerms))];
}

/**
 * Which candidates a boolean tree selects, with a relevance per candidate.
 * `hits` maps each phrase to the people it reached and how strongly (higher is
 * closer; the server's meaning search gives 0–1 plus a small bonus per hit).
 * AND keeps people every part reached and adds their relevance; OR keeps
 * anyone a part reached and adds the relevance of every part that did, so a
 * candidate who answers more of the query ranks higher. NOT selects everyone
 * the inner part did not reach, with no relevance of its own. Pure.
 */
export function evaluateSearch(
  tree: SearchNode,
  hits: ReadonlyMap<string, ReadonlyMap<string, number>>,
  everyone: () => Iterable<string>,
): Map<string, number> {
  const walk = (n: SearchNode): Map<string, number> => {
    if (n.kind === "term") return new Map(hits.get(n.text) ?? []);
    if (n.kind === "not") {
      const inner = walk(n.node);
      const out = new Map<string, number>();
      for (const id of everyone()) if (!inner.has(id)) out.set(id, 0);
      return out;
    }
    const parts = n.nodes.map(walk);
    const out = new Map<string, number>();
    if (n.kind === "or") {
      for (const p of parts) for (const [id, r] of p) out.set(id, (out.get(id) ?? 0) + r);
      return out;
    }
    const [first, ...rest] = parts;
    for (const [id, r] of first ?? []) {
      let sum = r;
      let all = true;
      for (const p of rest) {
        const v = p.get(id);
        if (v === undefined) {
          all = false;
          break;
        }
        sum += v;
      }
      if (all) out.set(id, sum);
    }
    return out;
  };
  return walk(tree);
}

/** True when the tree has a NOT (it then needs the whole pool to subtract from). */
export function hasNot(n: SearchNode): boolean {
  if (n.kind === "term") return false;
  if (n.kind === "not") return true;
  return n.nodes.some(hasNot);
}

/**
 * The search box text as the pool reads it: curly quotes and odd spaces
 * normalised; a plain search (no AND / OR / NOT or brackets) also loses its
 * quote marks, so `"java"` searches like `java`. A boolean search keeps them:
 * there "quoted text" is one phrase.
 */
export function poolQueryText(q: string | null | undefined): string {
  const n = normaliseSearch(q);
  return isBooleanQuery(n) ? n : plainSearch(n);
}

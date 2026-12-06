/**
 * Organisation ontology: domain → capability families → skills → roles, and
 * the roles that are emerging from combinations of established ones (backend +
 * data science → AI engineer; clinical + data → clinical data analyst).
 *
 * Pure and deterministic. Domain seed packs give a new organisation a sensible
 * starting map; everything else is learned from its own requisitions (titles
 * and must-have / good-to-have skills, over time) and its candidate pool
 * (supply). A role is "emerging" when requisitions keep asking for a skill
 * bundle that no single established role covers but two of them do together.
 * Names come from the real job titles seen; a person confirms a role into job
 * architecture (master data), which marks it established.
 */

export type DomainKey = "tech" | "healthcare" | "manufacturing" | "bfsi" | "general";
type FamilySeed = { name: string; color: string; match: RegExp };
type RoleSeed = {
  id: string;
  name: string;
  /** Lower-case keywords that recognise the role's skills in requisitions and CVs. */
  skills: string[];
  /** How the role's skills are written in a requisition: must-haves first. */
  display?: { must: string[]; good: string[] };
  /** Other titles the market uses for the role. */
  titles?: string[];
};
type DomainPack = { key: DomainKey; name: string; families: FamilySeed[]; roles: RoleSeed[] };

const TECH_FAMILIES: FamilySeed[] = [
  {
    name: "Backend",
    color: "#6c8cff",
    match:
      /(java|spring|node|golang|\bgo\b|\.net|c#|django|flask|fastapi|rest|api|microservice|backend|php|ruby|kotlin)/,
  },
  {
    name: "Data science",
    color: "#c06cff",
    match:
      /(statistic|pandas|numpy|scikit|sklearn|data scien|feature eng|regression|r programming|a\/b test)/,
  },
  {
    name: "AI / ML",
    color: "#ff6cb8",
    match:
      /(machine learning|deep learning|pytorch|tensorflow|llm|genai|generative|rag|prompt|nlp|computer vision|vector|langchain|mlops|hugging ?face)/,
  },
  {
    name: "Frontend",
    color: "#4fd1c5",
    match:
      /(react|angular|vue|typescript|javascript|next\.?js|css|html|frontend|tailwind|accessibility|redux)/,
  },
  {
    name: "Cloud & DevOps",
    color: "#f6ad55",
    match:
      /(aws|azure|gcp|google cloud|kubernetes|docker|terraform|devops|ci\/cd|jenkins|helm|observability|sre|linux|ansible)/,
  },
  {
    name: "Data",
    color: "#68d391",
    match:
      /(sql|postgres|mysql|mongo|spark|dbt|airflow|snowflake|etl|warehouse|kafka|databricks|bigquery|redshift)/,
  },
  {
    name: "Quality",
    color: "#a0aec0",
    match: /(qa|testing|selenium|cypress|playwright|test automation)/,
  },
];
const BUSINESS_FAMILIES: FamilySeed[] = [
  {
    name: "Sales & marketing",
    color: "#f687b3",
    match:
      /(sales|business development|account management|crm|salesforce|marketing|seo|campaign|brand)/,
  },
  {
    name: "People & finance",
    color: "#90cdf4",
    match: /(recruit|payroll|hris|talent|compensation|finance|accounting|audit|tax|fp&a)/,
  },
];

const CLIENT_DELIVERY: FamilySeed = {
  name: "Client delivery",
  color: "#fbd38d",
  match:
    /(solution design|solutioning|customer|client.?facing|workshop|stakeholder|pre.?sales|implementation|onsite|on-site|consulting|discovery|travel)/,
};

const PACKS: Record<DomainKey, DomainPack> = {
  general: {
    // Staffing firms and other multi-industry hirers: no seed roles — every role
    // is learned from the organisation's own requisitions.
    key: "general",
    name: "Multi-industry",
    families: [
      {
        name: "AI & software",
        color: "#c06cff",
        match:
          /\b(ai|machine learning|llm|genai|generative|software|python|java|cloud|kubernetes|devops|data scien|mlops|gpu)/,
      },
      {
        name: "Networks & infrastructure",
        color: "#6c8cff",
        match:
          /\b(network|noc|ip|mpls|bgp|ospf|routing|switching|cisco|juniper|firewall|telecom|infrastructure|data ?cent(er|re)|server|monitoring)/,
      },
      {
        name: "Engineering & maintenance",
        color: "#f6ad55",
        match:
          /\b(mechanical|electrical|civil|maintenance|o&m|hvac|plc|scada|autocad|commissioning|installation|troubleshoot|technician|field service)/,
      },
      {
        name: "Agriculture & landscape",
        color: "#68d391",
        match:
          /\b(agri|agronom|horticult|landscap|irrigation|soil|plant|turf|crop|forestry|botan|nursery|pest)/,
      },
      {
        name: "Warehouse & logistics",
        color: "#4fd1c5",
        match:
          /\b(warehouse|inventory|logistic|supply chain|wms|forklift|dispatch|procurement|stock|fulfil|shipping)/,
      },
      {
        name: "Sales & growth",
        color: "#f687b3",
        match:
          /\b(sales|business development|account management|seller|e-?commerce|crm|marketing|negotiat|lead generation|retail)/,
      },
      {
        name: "Leadership & delivery",
        color: "#fbd38d",
        match:
          /\b(leadership|stakeholder|programme|program management|project management|team lead|people management|budget|contract management|strategy)/,
      },
      {
        name: "Languages",
        color: "#90cdf4",
        match:
          /\b(english|german|french|arabic|spanish|italian|greek|polish|dutch|portuguese|mandarin|chinese|hindi|russian|turkish)\b/,
      },
    ],
    roles: [],
  },
  tech: {
    key: "tech",
    name: "Technology",
    families: [...TECH_FAMILIES, CLIENT_DELIVERY, ...BUSINESS_FAMILIES],
    roles: [
      {
        id: "solutions-engineer",
        name: "Solutions engineer",
        skills: [
          "solution design",
          "pre-sales",
          "customer",
          "workshop",
          "stakeholder",
          "api",
          "demo",
        ],
        display: {
          must: [
            "Solution design",
            "Customer workshops",
            "Stakeholder management",
            "APIs and integrations",
          ],
          good: ["Pre-sales demos", "Technical writing"],
        },
        titles: ["Solutions Engineer", "Sales Engineer", "Solutions Architect"],
      },
      {
        id: "forward-deployed",
        name: "Forward deployed engineer",
        skills: [
          "python",
          "typescript",
          "api",
          "integration",
          "docker",
          "kubernetes",
          "customer",
          "workshop",
          "implementation",
          "onsite",
        ],
        display: {
          must: [
            "Python or TypeScript",
            "APIs and system integration",
            "Cloud deployment (Docker, Kubernetes)",
            "Customer workshops and discovery",
            "On-site implementation",
          ],
          good: ["Data pipelines", "LLM integration", "Client domain knowledge", "Travel"],
        },
        titles: [
          "Forward Deployed Engineer",
          "Field Engineer",
          "Deployment Engineer",
          "Customer Engineer",
        ],
      },
      {
        id: "backend",
        name: "Backend engineer",
        skills: ["java", "spring", "node", "rest", "microservice", "sql", "api"],
      },
      {
        id: "data-scientist",
        name: "Data scientist",
        skills: ["python", "statistic", "pandas", "scikit", "machine learning", "feature eng"],
      },
      {
        id: "frontend",
        name: "Frontend engineer",
        skills: ["react", "typescript", "javascript", "css", "next", "html"],
      },
      {
        id: "devops",
        name: "DevOps engineer",
        skills: ["aws", "kubernetes", "docker", "terraform", "ci/cd", "linux"],
      },
      {
        id: "data-engineer",
        name: "Data engineer",
        skills: ["sql", "spark", "airflow", "dbt", "snowflake", "etl", "kafka"],
      },
      {
        id: "qa",
        name: "QA engineer",
        skills: ["testing", "selenium", "cypress", "playwright", "qa"],
      },
    ],
  },
  healthcare: {
    key: "healthcare",
    name: "Healthcare",
    families: [
      {
        name: "Clinical",
        color: "#ff7a8a",
        match:
          /(patient|triage|clinical protocol|pharmacolog|nursing|charting|bedside|icu|ward|phlebotomy)/,
      },
      {
        name: "Health informatics",
        color: "#6c8cff",
        match: /(hl7|fhir|ehr|emr|epic|cerner|clinical data|interoperab|health informatics)/,
      },
      {
        name: "Regulatory & quality",
        color: "#f6ad55",
        match:
          /(hipaa|gcp|gdp|nabh|jci|audit|quality system|clinical trial|pharmacovigilance|compliance)/,
      },
      {
        name: "Revenue cycle",
        color: "#68d391",
        match: /(icd|cpt|coding|billing|claim|denial|revenue cycle|insurance)/,
      },
      {
        name: "Digital care",
        color: "#4fd1c5",
        match: /(telehealth|telemedicine|remote monitoring|care pathway|patient app|virtual care)/,
      },
      ...TECH_FAMILIES.filter((f) => ["Data science", "AI / ML", "Data"].includes(f.name)),
    ],
    roles: [
      {
        id: "nurse",
        name: "Clinical nurse",
        skills: ["patient", "triage", "clinical protocol", "charting", "nursing"],
      },
      {
        id: "informatics",
        name: "Health informatics analyst",
        skills: ["hl7", "fhir", "ehr", "clinical data", "sql"],
      },
      { id: "coder", name: "Medical coder", skills: ["icd", "cpt", "coding", "billing", "claim"] },
      {
        id: "regulatory",
        name: "Clinical QA / regulatory",
        skills: ["hipaa", "gcp", "audit", "quality system", "compliance"],
      },
      {
        id: "data-analyst",
        name: "Data analyst",
        skills: ["python", "statistic", "sql", "dashboard", "power bi", "tableau"],
      },
    ],
  },
  manufacturing: {
    key: "manufacturing",
    name: "Manufacturing",
    families: [
      {
        name: "OT / automation",
        color: "#f6ad55",
        match: /(plc|scada|hmi|robot|industrial network|dcs|automation|siemens|allen.?bradley)/,
      },
      {
        name: "Quality",
        color: "#68d391",
        match: /(six sigma|gmp|spc|root cause|iso 9001|quality|fmea|ppap|8d)/,
      },
      {
        name: "Supply chain",
        color: "#4fd1c5",
        match: /(planning|inventory|sap|erp|procurement|logistics|supply chain|mrp)/,
      },
      {
        name: "Maintenance",
        color: "#ff7a8a",
        match: /(maintenance|vibration|cmms|reliability|tpm|predictive)/,
      },
      {
        name: "Data & IIoT",
        color: "#c06cff",
        match: /(iot|iiot|edge|time.?series|sensor|historian|python|dashboard)/,
      },
      {
        name: "Process engineering",
        color: "#6c8cff",
        match: /(lean|process design|cad|solidworks|simulation|kaizen|value stream)/,
      },
    ],
    roles: [
      {
        id: "automation",
        name: "Automation engineer",
        skills: ["plc", "scada", "hmi", "industrial network", "automation"],
      },
      {
        id: "quality",
        name: "Quality engineer",
        skills: ["six sigma", "spc", "root cause", "iso 9001", "fmea"],
      },
      {
        id: "maintenance",
        name: "Maintenance engineer",
        skills: ["maintenance", "cmms", "reliability", "vibration"],
      },
      {
        id: "planner",
        name: "Supply chain planner",
        skills: ["planning", "inventory", "sap", "procurement"],
      },
      {
        id: "data-analyst",
        name: "Data analyst",
        skills: ["python", "dashboard", "time-series", "sql", "statistic"],
      },
    ],
  },
  bfsi: {
    key: "bfsi",
    name: "Banking & financial services",
    families: [
      {
        name: "Risk & compliance",
        color: "#ff7a8a",
        match: /(risk|kyc|aml|basel|compliance|fraud|credit)/,
      },
      {
        name: "Core banking",
        color: "#6c8cff",
        match: /(core banking|finacle|temenos|payments|swift|cards|lending)/,
      },
      ...TECH_FAMILIES.filter((f) =>
        ["Backend", "Data science", "AI / ML", "Data", "Cloud & DevOps"].includes(f.name),
      ),
    ],
    roles: [
      {
        id: "risk-analyst",
        name: "Risk analyst",
        skills: ["risk", "credit", "basel", "statistic", "excel"],
      },
      {
        id: "compliance",
        name: "Compliance officer",
        skills: ["kyc", "aml", "compliance", "audit"],
      },
      {
        id: "backend",
        name: "Backend engineer",
        skills: ["java", "spring", "rest", "microservice", "sql"],
      },
      {
        id: "data-scientist",
        name: "Data scientist",
        skills: ["python", "statistic", "machine learning", "pandas"],
      },
    ],
  },
};

const GENERAL = { name: "General", color: "#9aa3c7" };

/** Industry text (organisation profile) → domain pack; technology when unknown. */
export function domainOf(industry: string | null | undefined): DomainKey {
  const s = (industry ?? "").toLowerCase();
  if (/(health|hospital|clinic|pharma|medical|life science|biotech)/.test(s)) return "healthcare";
  if (
    /(manufactur|industrial|automotive|factory|plant|fmcg|chemical|steel|engineering goods)/.test(s)
  )
    return "manufacturing";
  if (/(bank|financ|insurance|bfsi|fintech|lending|nbfc)/.test(s)) return "bfsi";
  // Staffing and recruitment firms hire for their clients across industries.
  if (/(staffing|recruit|manpower|outsourc|executive search|placement|multi.?industry)/.test(s))
    return "general";
  return "tech";
}

/* ------------------------------------------------------------------ inputs and outputs */

export type OntologyRequisition = { id: string; title: string; skills: string[]; createdAt: Date };
export type OntologyCandidate = { skills: string[]; createdAt: Date };
export type RoleStatus = "signal" | "emerging" | "established";

export type OrgFamily = {
  name: string;
  color: string;
  skills: { name: string; demand: number; supply: number }[];
};
export type OrgRole = {
  id: string;
  name: string;
  skills: string[];
  demand: number;
  supply: number;
  source: "seed" | "learned";
  /** Skills are whole concept labels: link only to the same concept, never a substring. */
  exact?: boolean;
};
export type EmergingRole = {
  id: string;
  name: string;
  parents: string[];
  skills: string[];
  titles: string[];
  /** Month index (into `months`) of the first signal, of becoming emerging and established. */
  signal: number;
  emerging: number | null;
  established: number | null;
  status: RoleStatus;
  confirmed: boolean;
  /** Cumulative requisitions asking for this bundle, per month. */
  demand: number[];
  supply: number;
  requisitions: number;
};
export type OrgOntology = {
  domain: { key: DomainKey; name: string };
  months: string[];
  families: OrgFamily[];
  roles: OrgRole[];
  emerging: EmergingRole[];
  stats: { requisitions: number; candidates: number; skills: number };
  /**
   * Every skill the organisation asks for or has (concept mode), drawn or not:
   * search reads it, and picking one the map does not draw brings it in.
   */
  index?: OntologySkill[];
};
export type OntologySkill = {
  name: string;
  family: string;
  demand: number;
  supply: number;
  /** Other ways the concept is written (RAN for Radio Access Network). */
  aliases: string[];
};

/**
 * The organisation's skills as thesaurus concepts (src/server/ontology/):
 * requisitions and candidates name concept labels, each concept already sits
 * in a family grouped by meaning, so no word pattern decides anything.
 */
export type OntologyConcepts = {
  families: { name: string; color: string }[];
  /** Concept label (lower case) → family name. */
  familyOf: Record<string, string>;
  /** Concept label (lower case) → other labels. */
  aliases: Record<string, string[]>;
};
/** Skills drawn per family in concept mode; the rest are found by search. */
export const DRAWN_PER_FAMILY = 12;

/* ------------------------------------------------------------------ helpers */

// Memoised: the ontology build normalises the same few thousand skill strings
// hundreds of thousands of times (2026-12-04 RCA). Capped so a long-lived server
// never grows it without bound.
const normCache = new Map<string, string>();
const norm = (s: string) => {
  let n = normCache.get(s);
  if (n === undefined) {
    if (normCache.size > 50_000) normCache.clear();
    n = s.toLowerCase().replace(/\s+/g, " ").trim();
    normCache.set(s, n);
  }
  return n;
};
const hit = (skill: string, keyword: string) => norm(skill).includes(keyword);
/** Share of a bundle's skills that a role's keywords cover. */
function coverage(bundle: string[], role: { skills: string[] }) {
  if (!bundle.length) return 0;
  return bundle.filter((s) => role.skills.some((k) => hit(s, k))).length / bundle.length;
}
const titleKey = (t: string) =>
  norm(t)
    .replace(
      /\b(senior|sr\.?|junior|jr\.?|lead|principal|staff|associate|trainee|intern|head of|i{1,3}|[0-9]+)\b/g,
      " ",
    )
    .replace(/[^a-z/& ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const ACRONYM: Record<string, string> = {
  ai: "AI",
  ml: "ML",
  qa: "QA",
  sre: "SRE",
  iot: "IoT",
  iiot: "IIoT",
  ui: "UI",
  mlops: "MLOps",
  devops: "DevOps",
  genai: "GenAI",
  llm: "LLM",
  ux: "UX",
  hr: "HR",
  it: "IT",
  bi: "BI",
  ot: "OT",
};
const pretty = (t: string) =>
  t.replace(/\b\w+/g, (w) => ACRONYM[w.toLowerCase()] ?? `${w[0]!.toUpperCase()}${w.slice(1)}`);
const monthKey = (d: Date) =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

export const ONTOLOGY_MONTHS = 18;
const EMERGING_AT = 3; // requisitions asking for the bundle
const ESTABLISHED_AT = 6;
const ESTABLISHED_SPAN = 3; // months between first signal and established

/**
 * Two roles that together explain a bundle: of every pair, the one covering
 * most of it (fewest shared skills on a tie), where each brings at least two
 * skills and one the other lacks — so a role with broad keywords cannot claim
 * a bundle alone. Together they must cover at least 60% of it; the rest is
 * what is genuinely new about the role (LLMs and RAG for an AI engineer).
 */
function hybridSplit(
  bundle: string[],
  roles: { id: string; skills: string[] }[],
): [string, string] | null {
  // every pair of roles: the pair that explains most of the bundle wins, as
  // long as each parent brings at least two skills and one the other lacks
  const covered = roles.map((r) => new Set(bundle.filter((s) => r.skills.some((k) => hit(s, k)))));
  let best: { i: number; j: number; union: number; overlap: number } | null = null;
  for (let i = 0; i < roles.length; i++)
    for (let j = i + 1; j < roles.length; j++) {
      const a = covered[i]!,
        b = covered[j]!;
      if (a.size < 2 || b.size < 2) continue;
      const overlap = [...a].filter((x) => b.has(x)).length;
      if (overlap === a.size || overlap === b.size) continue;
      const union = a.size + b.size - overlap;
      if (!best || union > best.union || (union === best.union && overlap < best.overlap))
        best = { i, j, union, overlap };
    }
  if (!best || best.union / bundle.length < 0.6) return null;
  const first = covered[best.i]!.size >= covered[best.j]!.size ? best.i : best.j;
  const second = first === best.i ? best.j : best.i;
  return [roles[first]!.id, roles[second]!.id];
}

/* ------------------------------------------------------------------ build */

export function buildOrgOntology(input: {
  industry: string | null;
  requisitions: OntologyRequisition[];
  candidates: OntologyCandidate[];
  /** Role titles a person already confirmed into job architecture (master data). */
  confirmedTitles: string[];
  /**
   * Candidates the matching engine scored as strong fits, per requisition id.
   * Used as a learned role's supply: requirement sentences rarely equal a CV
   * skill word for word, so keyword coverage would read zero.
   */
  strongMatches?: Record<string, number>;
  now?: Date;
  concepts?: OntologyConcepts | undefined;
}): OrgOntology {
  const cm = input.concepts;
  const pack = PACKS[domainOf(input.industry)];
  const now = input.now ?? new Date();
  const months: string[] = [];
  for (let i = ONTOLOGY_MONTHS - 1; i >= 0; i--) {
    months.push(monthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))));
  }
  const monthIdx = (d: Date) => {
    const i = months.indexOf(monthKey(d));
    return i === -1 ? (d < new Date(`${months[0]}-01T00:00:00Z`) ? 0 : months.length - 1) : i;
  };
  const confirmed = new Set(input.confirmedTitles.map(titleKey));
  const conceptFamily = new Map(cm?.families.map((f) => [f.name, f]) ?? []);
  const familyOf = (skill: string): { name: string; color: string } =>
    cm
      ? (conceptFamily.get(cm.familyOf[norm(skill)] ?? "") ?? GENERAL)
      : (pack.families.find((f) => f.match.test(norm(skill))) ?? GENERAL);
  // Candidate skills normalised once (the supply pass runs every candidate
  // against every role bundle; re-normalising per pair blocked the server).
  const candNorm = new Map<OntologyCandidate, string[]>();
  const normsOf = (cand: OntologyCandidate) => {
    let n = candNorm.get(cand);
    if (!n) candNorm.set(cand, (n = cand.skills.map(norm)));
    return n;
  };
  const covers = (cand: OntologyCandidate, bundle: string[]) => {
    if (!bundle.length) return false;
    const have = normsOf(cand);
    const need = bundle.map(norm);
    return (
      need.filter((s) => have.some((c) => c === s || c.includes(s) || s.includes(c))).length /
        bundle.length >=
      0.6
    );
  };

  // requisitions grouped by normalised title → the skill bundle the organisation asks for under it
  type Group = {
    titles: Map<string, number>;
    reqs: OntologyRequisition[];
    skills: Map<string, number>;
  };
  const groups = new Map<string, Group>();
  for (const r of input.requisitions) {
    const k = titleKey(r.title);
    if (!k) continue;
    const g: Group = groups.get(k) ?? { titles: new Map(), reqs: [], skills: new Map() };
    g.titles.set(r.title.trim(), (g.titles.get(r.title.trim()) ?? 0) + 1);
    g.reqs.push(r);
    for (const s of new Set(r.skills.map((x) => x.trim()).filter(Boolean)))
      g.skills.set(s, (g.skills.get(s) ?? 0) + 1);
    groups.set(k, g);
  }
  const bundleOf = (g: { reqs: unknown[]; skills: Map<string, number> }) =>
    [...g.skills.entries()]
      .filter(([, n]) => n / g.reqs.length >= 0.4)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([s]) => s);

  type Known = {
    id: string;
    name: string;
    skills: string[];
    source: "seed" | "learned";
    demand: number;
    reqIds?: string[];
  };
  const known: Known[] = pack.roles.map((r) => ({ ...r, source: "seed", demand: 0 }));
  // No seed roles (multi-industry): each requisition title is a role of its own,
  // learned from what the organisation actually asks for.
  if (!pack.roles.length) {
    for (const [key, g] of groups) {
      const bundle = bundleOf(g);
      if (!bundle.length) continue;
      const title = [...g.titles.entries()].sort((x, y) => y[1] - x[1])[0]![0];
      known.push({
        id: `org-${key.replace(/[^a-z]+/g, "-")}`,
        name: title,
        skills: bundle.map(norm),
        source: "learned",
        demand: 0,
        reqIds: g.reqs.map((r) => r.id),
      });
    }
  }
  const emerging: EmergingRole[] = [];
  const pending: { key: string; g: Group; bundle: string[] }[] = [];

  // pass 1: groups one established role explains stay with it; anything a
  // second role explains the remainder of is a hybrid and goes to pass 2
  for (const [key, g] of groups) {
    const bundle = bundleOf(g);
    if (!bundle.length) continue;
    const sameName = known.find((r) => titleKey(r.name) === key);
    if (sameName) {
      sameName.demand += g.reqs.length;
      continue;
    }
    const split = hybridSplit(bundle, known);
    const best = known.map((r) => ({ r, c: coverage(bundle, r) })).sort((a, b) => b.c - a.c)[0];
    if (!split && best && best.c >= 0.6) {
      best.r.demand += g.reqs.length;
      continue;
    }
    pending.push({ key, g, bundle });
  }
  // pass 2 (twice, so a new role can be born from another new one): hybrids of two roles
  for (let round = 0; round < 2; round++) {
    for (const p of [...pending]) {
      const pool: Known[] = [
        ...known,
        ...emerging.map((e) => ({
          id: e.id,
          name: e.name,
          skills: e.skills.map(norm),
          source: "learned" as const,
          demand: 0,
        })),
      ];
      const split = hybridSplit(p.bundle, pool);
      const best = pool
        .map((r) => ({ r, c: coverage(p.bundle, r) }))
        .filter((x) => x.c >= 0.2)
        .sort((a, b) => b.c - a.c)[0];
      const parents = split ? split : best && round === 1 ? [best.r.id] : null;
      if (!parents) continue;
      pending.splice(pending.indexOf(p), 1);
      const titles = [...p.g.titles.entries()].sort((x, y) => y[1] - x[1]).map(([t]) => t);
      const perMonth = new Array<number>(months.length).fill(0);
      for (const r of p.g.reqs) perMonth[monthIdx(r.createdAt)]! += 1;
      const demand: number[] = [];
      perMonth.reduce((acc, n, i) => ((demand[i] = acc + n), acc + n), 0);
      const signal = demand.findIndex((n) => n > 0);
      const emergingAt = demand.findIndex((n) => n >= EMERGING_AT);
      let establishedAt = demand.findIndex(
        (n, i) => n >= ESTABLISHED_AT && i - signal >= ESTABLISHED_SPAN,
      );
      const isConfirmed = confirmed.has(p.key);
      if (isConfirmed && establishedAt === -1) establishedAt = months.length - 1;
      const status: RoleStatus =
        establishedAt !== -1 ? "established" : emergingAt !== -1 ? "emerging" : "signal";
      emerging.push({
        id: `new-${p.key.replace(/[^a-z]+/g, "-")}`,
        name: pretty(p.key),
        parents,
        skills: p.bundle,
        titles: titles.slice(0, 4),
        signal: Math.max(0, signal),
        emerging: emergingAt === -1 ? null : emergingAt,
        established: establishedAt === -1 ? null : establishedAt,
        status,
        confirmed: isConfirmed,
        demand,
        supply: input.candidates.filter((c) => covers(c, p.bundle)).length,
        requisitions: p.g.reqs.length,
      });
    }
  }

  // skills by family, with demand (requisitions) and supply (candidates)
  const skillDemand = new Map<string, number>();
  for (const r of input.requisitions)
    for (const s of new Set(r.skills.map((x) => x.trim()).filter(Boolean)))
      skillDemand.set(s, (skillDemand.get(s) ?? 0) + 1);
  const skillSupply = new Map<string, number>();
  for (const c of input.candidates)
    for (const s of new Set(c.skills.map((x) => x.trim()).filter(Boolean)))
      skillSupply.set(s, (skillSupply.get(s) ?? 0) + 1);
  const byLower = new Map<string, string>();
  for (const s of [...skillDemand.keys(), ...skillSupply.keys()])
    if (!byLower.has(norm(s))) byLower.set(norm(s), s);
  // Requirements are often sentences ("Experience troubleshooting outages"), so a
  // requisition asks for a skill when the skill appears in it as a whole word.
  const reqTexts = input.requisitions.map((r) => r.skills.join(" \n ").toLowerCase());
  const demandOf = (s: string) => {
    const exact = skillDemand.get(s) ?? 0;
    if (cm) return exact;
    const k = s.trim().toLowerCase();
    if (k.length < 3) return exact;
    const re = new RegExp(
      `(^|[^a-z0-9+#])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9+#])`,
    );
    return Math.max(exact, reqTexts.filter((t) => re.test(t)).length);
  };
  const famMap = new Map<string, OrgFamily>();
  for (const f of cm ? cm.families : pack.families)
    famMap.set(f.name, { name: f.name, color: f.color, skills: [] });
  for (const [, s] of byLower) {
    const f = familyOf(s);
    const fam = famMap.get(f.name) ?? { name: f.name, color: f.color, skills: [] };
    fam.skills.push({ name: s, demand: demandOf(s), supply: skillSupply.get(s) ?? 0 });
    famMap.set(f.name, fam);
  }
  const index: OntologySkill[] | undefined = cm
    ? [...famMap.values()].flatMap((f) =>
        f.skills.map((x) => ({ ...x, family: f.name, aliases: cm.aliases[norm(x.name)] ?? [] })),
      )
    : undefined;
  // seed role keywords keep an empty family visible with its typical skills
  if (!cm)
    for (const r of pack.roles)
      for (const k of r.skills) {
        const f = familyOf(k);
        const fam = famMap.get(f.name);
        if (fam && fam.skills.length < 3 && !fam.skills.some((x) => norm(x.name).includes(k)))
          fam.skills.push({ name: pretty(k), demand: 0, supply: 0 });
      }
  const ranked = [...famMap.values()]
    .map((f) => ({
      ...f,
      skills: f.skills
        .sort((a, b) => b.demand * 20 + b.supply - (a.demand * 20 + a.supply))
        .slice(0, cm ? DRAWN_PER_FAMILY : 8),
    }))
    .filter((f) => f.skills.length > 0);
  // families with real evidence first; seed-only families only fill a sparse map
  const real = ranked.filter((f) => f.skills.some((x) => x.demand + x.supply > 0));
  const families = (real.length >= 4 ? real : [...real, ...ranked.filter((f) => !real.includes(f))])
    .sort((a, b) => b.skills.length - a.skills.length)
    .slice(0, cm ? cm.families.length + 1 : 8);

  const roles: OrgRole[] = known.map((r) => ({
    id: r.id,
    name: r.name,
    skills: r.skills,
    demand: r.demand,
    supply:
      r.reqIds && input.strongMatches
        ? Math.max(0, ...r.reqIds.map((id) => input.strongMatches![id] ?? 0))
        : input.candidates.filter((c) => coverage(c.skills, r) >= 0.4).length,
    source: r.source,
    ...(cm ? { exact: true } : {}),
  }));

  return {
    domain: { key: pack.key, name: pack.name },
    months,
    families,
    roles,
    emerging: emerging.sort((a, b) => a.signal - b.signal),
    stats: {
      requisitions: input.requisitions.length,
      candidates: input.candidates.length,
      skills: byLower.size,
    },
    ...(index ? { index } : {}),
  };
}

/** Skills shown as nodes for a role: the family skills its keywords match. */
export function roleSkillNodes(
  role: { skills: string[]; exact?: boolean },
  families: OrgFamily[],
): string[] {
  const all = families.flatMap((f) => f.skills.map((s) => s.name));
  if (role.exact) return all.filter((s) => roleHasSkill(role, s));
  return all.filter((s) => role.skills.some((k) => hit(s, norm(k)) || hit(k, norm(s))));
}

/** Whether a role asks for this skill (exact concept in concept mode). */
export function roleHasSkill(role: { skills: string[]; exact?: boolean }, skill: string) {
  const n = norm(skill);
  return role.exact
    ? role.skills.some((k) => norm(k) === n)
    : role.skills.some((k) => hit(skill, norm(k)) || hit(k, n));
}

/* ------------------------------------------------------------------ role lookup */

export type RoleProfile = {
  name: string;
  kind: "established" | "emerging" | "starter";
  domain: string;
  mustHave: string[];
  goodToHave: string[];
  bornFrom: string[];
  titles: string[];
  families: string[];
  /** Requisitions the organisation raised for it (last 18 months). */
  requisitions: number;
  /** Candidates in the pool covering most of the bundle. */
  inPool: number;
  status?: RoleStatus;
};

/**
 * The role a request names ("a forward deployment resource", "AI engineer"),
 * from the organisation's ontology: its emerging roles first, then established
 * and starter roles, matched on title words and known titles. Null when
 * nothing in the ontology resembles it.
 */
/** Title words that say a level or kind of job, not which job. */
const GENERIC_TITLE_WORDS = new Set([
  "specialist",
  "engineer",
  "manager",
  "lead",
  "senior",
  "sr",
  "junior",
  "jr",
  "head",
  "executive",
  "consultant",
  "analyst",
  "associate",
  "officer",
  "director",
  "principal",
  "staff",
  "expert",
  "developer",
  "assistant",
  "coordinator",
  "intern",
  "trainee",
]);

export function findRoleProfile(ont: OrgOntology, query: string): RoleProfile | null {
  const pack = PACKS[ont.domain.key];
  const words = new Set(
    titleKey(query)
      .replace(/\b(resource|role|person|people|someone|hire|need|an?|the|for|of)\b/g, " ")
      .split(" ")
      .filter((w) => w.length >= 2),
  );
  // "forward deployment" ↔ "forward deployed": compare word stems
  const stem = (w: string) => w.replace(/(ment|ed|ing|er|s)$/, "");
  const stems = new Set([...words].map(stem));
  const score = (names: string[]) =>
    Math.max(
      0,
      ...names.map((n) => {
        const ws = titleKey(n)
          .split(" ")
          .filter((w) => w.length >= 2);
        if (!ws.length) return 0;
        // A shared generic word ("specialist", "engineer") alone is no match:
        // "Gen AI specialist" must not find "Warehouse Specialist".
        const hit = ws.filter((w) => stems.has(stem(w)));
        if (!hit.some((w) => !GENERIC_TITLE_WORDS.has(w))) return 0;
        return hit.length / ws.length;
      }),
    );
  const famsOf = (skills: string[]) => [
    ...new Set(
      skills
        .map((s) => pack.families.find((f) => f.match.test(norm(s)))?.name)
        .filter((x): x is string => !!x),
    ),
  ];
  type Cand = { profile: RoleProfile; s: number };
  const cands: Cand[] = [];
  for (const e of ont.emerging) {
    cands.push({
      s: score([e.name, ...e.titles]) + 0.05,
      profile: {
        name: e.name,
        kind: "emerging",
        domain: ont.domain.name,
        mustHave: e.skills.slice(0, 5),
        goodToHave: e.skills.slice(5),
        bornFrom: e.parents.map(
          (p) => [...ont.roles, ...ont.emerging].find((r) => r.id === p)?.name ?? p,
        ),
        titles: e.titles,
        families: famsOf(e.skills),
        requisitions: e.requisitions,
        inPool: e.supply,
        status: e.status,
      },
    });
  }
  for (const r of ont.roles) {
    const seed = pack.roles.find((x) => x.id === r.id);
    const must = seed?.display?.must ?? r.skills.slice(0, 5).map(pretty);
    const good = seed?.display?.good ?? r.skills.slice(5).map(pretty);
    cands.push({
      s: score([r.name, ...(seed?.titles ?? [])]),
      profile: {
        name: r.name,
        kind: r.demand > 0 ? "established" : "starter",
        domain: ont.domain.name,
        mustHave: must,
        goodToHave: good,
        bornFrom: [],
        titles: seed?.titles ?? [r.name],
        families: famsOf(r.skills),
        requisitions: r.demand,
        inPool: r.supply,
      },
    });
  }
  const best = cands.sort((a, b) => b.s - a.s)[0];
  return best && best.s >= 0.5 ? best.profile : null;
}

/**
 * Platform starter packs (docs/org-glossary-plan.md §13): shared concepts every
 * organisation gets on day one, before its own CVs and JDs have shown a pair
 * three times. Seeded at the platform layer (org_id null, source 'platform');
 * an organisation can block any label for itself and its own documents keep
 * adding labels on top. Grow a pack by adding entries — the seeder is
 * idempotent and never undoes a person's decision.
 *
 * An abbreviation that two concepts share (SOC: security operations centre /
 * system on chip) is fine here: the concept index keeps a sector's sense only
 * when the CV also shows that sector (concept-index.server.ts, senseBySector).
 */
import type { ThesaurusKind } from "@db/schema";

export type PackConcept = {
  label: string;
  kind?: ThesaurusKind;
  /** Written exactly as used, case-sensitive (K8s, CI/CD, VoLTE). */
  abbr?: string[];
  /** Same meaning, matched case-insensitively. */
  syn?: string[];
};

export type Pack = { sector: string; concepts: PackConcept[] };

/** Bump when packs change so running servers reseed once. */
export const PACKS_VERSION = 2;

export const PACKS: Pack[] = [
  {
    // Spoken languages: names in English and as the language writes itself, so
    // every organisation can read language levels (src/lib/language-level.ts).
    sector: "languages",
    concepts: (
      [
        ["English", "Englisch", "Anglais", "Inglés"],
        ["German", "Deutsch", "Allemand", "Alemán"],
        ["French", "Français", "Französisch", "Francés"],
        ["Spanish", "Español", "Spanisch", "Castellano"],
        ["Italian", "Italiano", "Italienisch"],
        ["Portuguese", "Português", "Portugiesisch"],
        ["Dutch", "Nederlands", "Niederländisch", "Flemish"],
        ["Polish", "Polski", "Polnisch"],
        ["Romanian", "Română", "Rumänisch"],
        ["Czech", "Čeština", "Tschechisch"],
        ["Hungarian", "Magyar", "Ungarisch"],
        ["Greek", "Ελληνικά", "Griechisch"],
        ["Swedish", "Svenska", "Schwedisch"],
        ["Danish", "Dansk", "Dänisch"],
        ["Norwegian", "Norsk", "Norwegisch"],
        ["Finnish", "Suomi", "Finnisch"],
        ["Russian", "Русский", "Russisch"],
        ["Ukrainian", "Українська", "Ukrainisch"],
        ["Turkish", "Türkçe", "Türkisch"],
        ["Arabic", "العربية", "Arabisch"],
        ["Hindi", "हिन्दी"],
        ["Tamil", "தமிழ்"],
        ["Mandarin Chinese", "Chinese", "Mandarin", "中文", "Chinesisch"],
        ["Japanese", "日本語", "Japanisch"],
        ["Korean", "한국어", "Koreanisch"],
      ] as string[][]
    ).map(([label, ...syn]) => ({ label: label!, kind: "language" as const, syn })),
  },
  {
    sector: "recruitment",
    concepts: [
      {
        label: "Permanent employment",
        kind: "domain",
        syn: ["permanent role", "permanent position"],
      },
      {
        label: "Fixed-term contract",
        kind: "domain",
        syn: ["fixed term contract", "fixed-term employment"],
      },
      { label: "Freelance", kind: "domain", syn: ["freelancer", "self-employed contractor"] },
      { label: "Contract staffing", kind: "domain", syn: ["contract role", "contractor"] },
      {
        label: "Remote work",
        kind: "domain",
        syn: ["fully remote", "work from home", "remote-first"],
      },
      { label: "Hybrid work", kind: "domain", syn: ["hybrid working", "hybrid role"] },
      { label: "Onsite work", kind: "domain", syn: ["on-site", "office-based", "on site"] },
      {
        label: "Willingness to relocate",
        kind: "domain",
        syn: ["open to relocation", "willing to relocate"],
      },
      {
        label: "EU Blue Card",
        kind: "qualification",
        syn: ["Blue Card", "Blaue Karte EU", "Blaue Karte"],
      },
      {
        label: "Work permit",
        kind: "qualification",
        syn: ["work authorisation", "work authorization", "right to work", "Arbeitserlaubnis"],
      },
      {
        label: "Permanent residence",
        kind: "qualification",
        syn: ["permanent resident", "permanent residency", "Niederlassungserlaubnis"],
      },
      {
        label: "Visa sponsorship",
        kind: "qualification",
        syn: ["sponsorship required", "requires sponsorship"],
      },
    ],
  },
  {
    // The recruiting profession's own skills: what a recruiter's or talent
    // acquisition CV shows, so staffing firms can search their own hires.
    sector: "talent-acquisition",
    concepts: [
      {
        label: "Candidate sourcing",
        kind: "method",
        syn: ["talent sourcing", "sourcing candidates", "headhunting", "talent mapping"],
      },
      { label: "Boolean search", kind: "method", syn: ["boolean sourcing", "x-ray search"] },
      {
        label: "Candidate screening",
        kind: "method",
        syn: ["CV screening", "resume screening", "phone screening", "pre-screening"],
      },
      {
        label: "Candidate qualification",
        kind: "method",
        syn: ["qualifying candidates", "candidate assessment"],
      },
      { label: "Shortlisting", kind: "method", syn: ["candidate shortlisting", "shortlist"] },
      {
        label: "Candidate submission",
        kind: "method",
        syn: ["CV submission", "submitting candidates", "candidate presentation"],
      },
      {
        label: "Interview coordination",
        kind: "method",
        syn: ["interview scheduling", "interview management"],
      },
      {
        label: "Competency-based interviewing",
        kind: "method",
        syn: ["structured interviewing", "behavioural interviewing", "behavioral interviewing"],
      },
      { label: "Onboarding", kind: "method", syn: ["employee onboarding", "new hire onboarding"] },
      {
        label: "Full-cycle recruiting",
        kind: "method",
        syn: ["end-to-end recruitment", "full life cycle recruiting", "360 recruitment"],
      },
      { label: "Applicant Tracking System", kind: "tool", abbr: ["ATS"] },
      { label: "Recruitment Process Outsourcing", abbr: ["RPO"] },
      { label: "Executive search", kind: "method", syn: ["retained search"] },
      { label: "Talent acquisition", kind: "domain" },
      { label: "Employer branding", kind: "method" },
      { label: "Offer negotiation", kind: "method", syn: ["salary negotiation"] },
      {
        label: "Client account management",
        kind: "method",
        syn: ["key account management"],
      },
    ],
  },
  {
    sector: "it-software",
    concepts: [
      { label: "JavaScript", kind: "tool", abbr: ["JS"], syn: ["ECMAScript"] },
      { label: "TypeScript", kind: "tool", abbr: ["TS"] },
      { label: "Kubernetes", kind: "tool", abbr: ["K8s"] },
      {
        label: "Application Programming Interface",
        abbr: ["API", "APIs"],
        syn: ["REST API", "web API"],
      },
      { label: "Software Development Life Cycle", kind: "method", abbr: ["SDLC"] },
      {
        label: "Continuous Integration and Continuous Delivery",
        kind: "method",
        abbr: ["CI/CD"],
        syn: ["continuous integration", "continuous delivery", "continuous deployment"],
      },
      { label: "Object-Oriented Programming", kind: "method", abbr: ["OOP"] },
      { label: "Microservices", syn: ["microservice architecture"] },
      { label: "DevOps", kind: "method" },
      { label: "Docker", kind: "tool", syn: ["containerisation", "containerization"] },
      { label: "Node.js", kind: "tool", syn: ["NodeJS"] },
      { label: "React", kind: "tool", syn: ["React.js", "ReactJS"] },
      { label: "Structured Query Language", kind: "tool", abbr: ["SQL"] },
      { label: "Version control", kind: "method", syn: ["Git", "source control"] },
    ],
  },
  {
    sector: "telecommunications",
    concepts: [
      { label: "Radio Access Network", abbr: ["RAN"] },
      { label: "Open RAN", abbr: ["O-RAN", "ORAN"], syn: ["Open Radio Access Network"] },
      { label: "Radio Frequency", abbr: ["RF"], syn: ["RF engineering"] },
      { label: "Long-Term Evolution", abbr: ["LTE", "4G LTE", "4G"] },
      { label: "Voice over LTE", abbr: ["VoLTE"] },
      { label: "5G New Radio", abbr: ["5G NR", "5G"] },
      { label: "Operations Support Systems", abbr: ["OSS"] },
      { label: "Business Support Systems", abbr: ["BSS"] },
      { label: "IP Multimedia Subsystem", abbr: ["IMS"] },
      { label: "Evolved Packet Core", abbr: ["EPC"] },
      { label: "Network Operations Centre", abbr: ["NOC"], syn: ["Network Operations Center"] },
      { label: "Drive testing", kind: "method", syn: ["drive test"] },
      { label: "eNodeB", abbr: ["eNB"] },
      { label: "gNodeB", abbr: ["gNB"] },
    ],
  },
  {
    sector: "ai-data",
    concepts: [
      { label: "Artificial Intelligence", abbr: ["AI"] },
      { label: "Machine Learning", abbr: ["ML"] },
      { label: "Deep Learning", abbr: ["DL"] },
      { label: "Natural Language Processing", abbr: ["NLP"] },
      { label: "Large Language Models", abbr: ["LLM", "LLMs"], syn: ["large language model"] },
      {
        label: "Generative AI",
        abbr: ["GenAI", "Gen AI"],
        syn: ["generative artificial intelligence"],
      },
      {
        label: "Retrieval-Augmented Generation",
        kind: "method",
        abbr: ["RAG"],
        syn: ["retrieval augmented generation"],
      },
      { label: "Computer Vision" },
      { label: "Machine Learning Operations", kind: "method", abbr: ["MLOps"] },
      { label: "Extract, Transform, Load", kind: "method", abbr: ["ETL"] },
      { label: "Data Science" },
    ],
  },
  {
    sector: "cloud-infrastructure",
    concepts: [
      { label: "Amazon Web Services", kind: "tool", abbr: ["AWS"] },
      { label: "Google Cloud Platform", kind: "tool", abbr: ["GCP"], syn: ["Google Cloud"] },
      { label: "Microsoft Azure", kind: "tool", syn: ["Azure"] },
      { label: "Infrastructure as a Service", abbr: ["IaaS"] },
      { label: "Platform as a Service", abbr: ["PaaS"] },
      { label: "Software as a Service", abbr: ["SaaS"] },
      { label: "Infrastructure as Code", kind: "method", abbr: ["IaC"] },
      { label: "Terraform", kind: "tool" },
      { label: "Site Reliability Engineering", kind: "method", abbr: ["SRE"] },
    ],
  },
  {
    sector: "cybersecurity",
    concepts: [
      { label: "Identity and Access Management", abbr: ["IAM"] },
      { label: "Security Information and Event Management", kind: "tool", abbr: ["SIEM"] },
      { label: "Security Operations Centre", abbr: ["SOC"], syn: ["Security Operations Center"] },
      { label: "Static Application Security Testing", kind: "method", abbr: ["SAST"] },
      { label: "Dynamic Application Security Testing", kind: "method", abbr: ["DAST"] },
      {
        label: "Penetration testing",
        kind: "method",
        syn: ["pen testing", "pentesting", "ethical hacking"],
      },
      {
        label: "Certified Information Systems Security Professional",
        kind: "certification",
        abbr: ["CISSP"],
      },
      { label: "Endpoint Detection and Response", kind: "tool", abbr: ["EDR"] },
      { label: "Vulnerability management", kind: "method" },
    ],
  },
  {
    sector: "automotive-semiconductor",
    concepts: [
      { label: "Advanced Driver Assistance Systems", abbr: ["ADAS"] },
      { label: "Electronic Control Unit", abbr: ["ECU", "ECUs"] },
      { label: "Power Management Integrated Circuit", abbr: ["PMIC"] },
      { label: "System on Chip", abbr: ["SoC"], syn: ["system-on-chip", "system on a chip"] },
      { label: "New Product Introduction", kind: "method", abbr: ["NPI"] },
      { label: "Automated Test Equipment", kind: "tool", abbr: ["ATE"] },
      { label: "AUTOSAR", kind: "tool", syn: ["Automotive Open System Architecture"] },
      { label: "Functional safety", kind: "method", abbr: ["ISO 26262"] },
      { label: "Controller Area Network", abbr: ["CAN", "CAN bus"] },
      { label: "Field-Programmable Gate Array", kind: "tool", abbr: ["FPGA"] },
      { label: "Application-Specific Integrated Circuit", abbr: ["ASIC"] },
      { label: "Very Large Scale Integration", abbr: ["VLSI"] },
    ],
  },
  {
    sector: "erp-business-applications",
    concepts: [
      { label: "Enterprise Resource Planning", abbr: ["ERP"] },
      { label: "Customer Relationship Management", abbr: ["CRM"] },
      {
        label: "SAP Financial Accounting and Controlling",
        kind: "tool",
        abbr: ["SAP FICO", "FICO", "FI/CO"],
        syn: ["SAP FI/CO"],
      },
      { label: "SAP Materials Management", kind: "tool", abbr: ["SAP MM"] },
      { label: "SAP Sales and Distribution", kind: "tool", abbr: ["SAP SD"] },
      { label: "SAP S/4HANA", kind: "tool", abbr: ["S/4HANA", "S4HANA"] },
      { label: "Salesforce", kind: "tool" },
      { label: "Microsoft Dynamics 365", kind: "tool", abbr: ["D365"], syn: ["Dynamics 365"] },
    ],
  },
  {
    sector: "quality-testing",
    concepts: [
      { label: "Quality Assurance", kind: "method", abbr: ["QA"] },
      { label: "Quality Engineering", kind: "method", abbr: ["QE"] },
      { label: "User Acceptance Testing", kind: "method", abbr: ["UAT"] },
      { label: "Performance testing", kind: "method", syn: ["load testing", "stress testing"] },
      { label: "Test automation", kind: "method", syn: ["automated testing"] },
      {
        label: "Behaviour-Driven Development",
        kind: "method",
        abbr: ["BDD"],
        syn: ["Behavior-Driven Development"],
      },
      { label: "Test-Driven Development", kind: "method", abbr: ["TDD"] },
      { label: "Selenium", kind: "tool" },
      { label: "ISTQB certification", kind: "certification", abbr: ["ISTQB"] },
    ],
  },
  {
    sector: "project-service-management",
    concepts: [
      { label: "Project Management Professional", kind: "certification", abbr: ["PMP"] },
      { label: "Project Management Office", abbr: ["PMO"] },
      { label: "Information Technology Infrastructure Library", kind: "method", abbr: ["ITIL"] },
      { label: "Service Level Agreement", abbr: ["SLA", "SLAs"] },
      { label: "Agile", kind: "method", syn: ["agile methodology"] },
      { label: "Scrum", kind: "method" },
      { label: "PRINCE2", kind: "certification" },
      { label: "IT Service Management", kind: "method", abbr: ["ITSM"] },
      { label: "Key Performance Indicator", abbr: ["KPI", "KPIs"] },
    ],
  },
];

/**
 * Abbreviations more than one pack concept uses, compared in any case (SOC and
 * SoC are one word in a CV): the sense depends on the sector.
 */
export function sharedAbbreviations(packs: Pack[] = PACKS): Map<string, string[]> {
  const by = new Map<string, Set<string>>();
  for (const p of packs)
    for (const c of p.concepts)
      for (const a of c.abbr ?? []) {
        const k = a.toLowerCase();
        by.set(k, (by.get(k) ?? new Set()).add(c.label));
      }
  return new Map([...by].filter(([, s]) => s.size > 1).map(([a, s]) => [a, [...s]]));
}

/**
 * The single source of truth for the ATSIQ user manual.
 *
 * It is rendered on /help for humans and injected into the HR copilot prompt, so an
 * organisation can self-configure and operate the platform without external hand-holding.
 * Edit here only — both surfaces stay in sync automatically.
 */

/** Who acts at a step of a flow diagram. */
export type FlowActor = "person" | "agent" | "system" | "candidate";

export type FlowStep = { label: string; by: FlowActor };

/** A left-to-right flow diagram; `outcomes` are the ways out of the last step. */
export type ManualFlow = { title: string; steps: FlowStep[]; outcomes?: string[] };

export type ManualSection = {
  id: string;
  title: string;
  summary: string;
  steps: string[];
  flows?: ManualFlow[];
};

/** Shared first-run journey for the help page and the HR copilot. */
export const FIRST_RUN_JOURNEY = [
  {
    title: "Connect your workspace",
    to: "/integrations",
    detail:
      "An owner or HR head connects the organisation's own AI key, candidate sources, careers inbox and meeting provider. Save and test each connection before relying on it.",
    access: "governance",
  },
  {
    title: "Set up your hiring foundations",
    to: "/masters",
    detail:
      "Add departments, locations and skills, then invite colleagues and assign their approval roles in Users & roles. On the Team page, set up who interviews: for each interviewer, the areas they assess, the rounds they take (L1–L3) and how many interviews a week at most. On the Organisation page, give each place you hire a pay zone and pick its official labour-policy sources, so the Labour law & policy agent can keep your hiring rules current from the week you start hiring there.",
    access: "governance",
  },
  {
    title: "Describe your organisation",
    to: "/org-profile",
    detail:
      "The HR head, CBO or an owner writes the organisation profile — what you do, products, customers, domain and regulators, locations, culture, hiring norms and policies — and marks each line for candidates or internal use. Or let the Organisation context agent build the draft: chat on the Organisation desk, save your website and upload documents, and it proposes what it finds with exact quotes. The HR head or an owner approves it; it is the context hiring agents will work from. Pay figures and staff names are never kept.",
    access: "governance",
  },
  {
    title: "Open an approved role",
    to: "/requisitions",
    detail:
      "Create the requisition and JD, check the live market range, set JD↔CV scoring weights, and complete the department, HR and executive approvals required for your organisation.",
    access: "org",
  },
  {
    title: "Bring candidates in",
    to: "/candidates",
    detail:
      "Import CVs, collect applications from the careers inbox or capture LinkedIn Recruiter profiles. Publish approved roles internally through Internal postings when relevant.",
    access: "recruiter",
  },
  {
    title: "Review evidence and shortlist",
    to: "/matching",
    detail:
      "Match the JD to people in the talent pool. Review skills, experience, career history and verified social evidence; record a reason for any recruiter override.",
    access: "recruiter",
  },
  {
    title: "Screen and interview",
    to: "/screening",
    detail:
      "Work the screening queue: the best matches per role, with JD-and-CV-specific questions prepared in the background. Review answers, score the call and move the candidate on without leaving the page.",
    access: "recruiter",
  },
  {
    title: "Approve, validate and release",
    to: "/offers",
    detail:
      "Prepare the offer and letter, obtain approvals, collect pre-onboarding ID, employment, pay and education documents, and validate each extraction beside its original. Release stays locked until mandatory documents are validated.",
    access: "recruiter",
  },
  {
    title: "Measure the outcome",
    to: "/reports",
    detail:
      "Record acceptance and joining, then review funnel reports; leadership can examine Talent Brain and Return on Individual for capability strengths and programme readiness.",
    access: "approver",
  },
] as const;

const SECTIONS: ManualSection[] = [
  {
    id: "first-run-journey",
    title: "Start here: from integration to offer release",
    summary:
      "A first-time hiring journey. Your role determines which pages you can open; ask an organisation owner or HR head to complete setup and approvals you cannot perform.",
    steps: FIRST_RUN_JOURNEY.map((step) => `${step.title} (${step.to}): ${step.detail}`),
  },
  {
    id: "registration",
    title: "1. Registering your organisation",
    summary:
      "Every user belongs to an organisation. Accounts cannot exist on their own, so the organisation is registered first and a platform super admin approves it.",
    steps: [
      "Sign up with your work email address. Free or disposable mailboxes (gmail, outlook, yahoo, temporary domains) are rejected — the domain proves the organisation is genuine.",
      "Confirm your email from the verification message sent to that inbox.",
      "Complete the registration wizard: organisation name, registered legal name, industry, headquarters country and city, reporting currency, careers inbox, plus at least one department and one location. All of these are mandatory.",
      "On the last step, Agreements, review the Terms of Service, Privacy Policy and Data Processing Agreement (each opens in a new tab, with its version), enter your full name and job title as the signatory, and tick the box confirming you are authorised to accept them for the organisation. The organisation cannot be created without this; your name, title, work email, the versions and the time are recorded.",
      "Your organisation is then queued for review and you see the 'Awaiting platform approval' screen. It refreshes itself — you do not need to sign out and back in.",
      "A platform super admin approves or rejects the registration. You receive an acknowledgement email either way, and approval opens the workspace on your next screen refresh.",
      "When one of these documents gets a new version, the organisation owner is asked to review and accept it on their next sign-in before the workspace opens. Other users see 'Waiting for your organisation's owner' until the owner has accepted; the screen updates itself.",
    ],
  },
  {
    id: "users",
    title: "2. Users, roles and access (Users & roles)",
    summary:
      "The registering user becomes the organisation owner. Only the owner invites internal users, and invitations are restricted to your own email domain.",
    steps: [
      "Invite a colleague from Users & roles (/team) with their work email and the role they should hold. They receive a branded invitation email immediately.",
      "Change someone's roles later from the Roles (click to edit) cell in their row: tick to grant, untick to revoke. Both the organisation owner and any President/CBO admin can do this; the HR head can view but not change.",
      "Only the organisation owner, the HR head and the CBO can open Users & roles — the list holds everyone's names, e-mails and roles. Anyone else who opens /team is told to ask one of them. The same three are the only ones who can open Integrations.",
      "Roles available: recruiter, hiring manager, department head, HR head, president/CBO, and Interviewer for colleagues who only sit on interview panels — they see only their own rounds. Roles decide who can approve requisitions, job descriptions and offers.",
      "Grant or revoke roles at any time from the row action menu.",
      "Pause access to suspend someone while keeping all their history; delete removes the membership and roles permanently.",
      "The owner cannot be deleted until ownership is transferred. A platform super admin can remove any user, including an owner.",
      "Use search, role and status filters, pagination and CSV export to manage large employee bases.",
    ],
  },
  {
    id: "configuration",
    title: "3. First-time configuration",
    summary: "Three pages get a fresh tenant production-ready.",
    steps: [
      "Finding your way: the left menu has one entry per area — Home, Agents, Agent admin, Pipeline, Candidates, Sourcing and Insights, with Settings, Platform and Help at the foot. Each area opens on its first page and lists its other pages as tabs across the top, so Pipeline holds Requisitions & JD, JD ↔ CV matching, Screening calls, Interviews and Offers. Agent and Manual mode decide which areas and tabs you see; ⌘K jumps straight to any page.",
      "Pinning: on any tabbed page, press the pin at the right end of the tabs to add that page to a Pinned list at the top of the menu (up to six; press it again to unpin). Pins are kept on that browser.",
      "Screen space: collapse the left People Excellence menu with the arrow button beside its title. The choice is remembered on that browser, and the icons stay clickable while collapsed.",
      "Master data (/masters): departments, skills, locations, education levels and industries. Everything else picks from these lists, so fill them first.",
      "Integrations (/integrations) is split into five tabs: Candidate sources, Interview meetings, HRMS sync, Candidate emails and AI model. Each row is closed until you click it, so the page stays short; open a row to paste credentials, press Save and then Test.",
      "Years of experience: worked out from the job dates read from the CV — each job from start to end (a current job to today), overlapping jobs counted once. The AI's own estimate is used only when a CV gives no job dates.",
      "Model lists (Integrations → AI model): once a provider key is saved (or typed), the Model menus list every model that key can use, newest first, straight from the provider — new models appear the day they are released. Without a key a short built-in list is shown.",
      "Fallback model (Integrations → AI model): choose a second provider and model and save its key. When your main model refuses or fails a request — spending cap, rejected key, outage or timeout — that request is retried once on the fallback, billed to your key for it; your monthly limit covers both. Test fallback checks it without touching the main model. Every request the fallback answered is marked in AI usage, and Agent health warns the same day so you can fix the main model.",
      "Spend limits (Integrations → AI model): the HR head can set a monthly AI token limit for the whole organisation and a daily limit on automatic CV scorings per role. At the monthly limit AI steps stop with a clear message until next month or until it is raised; applications over the daily limit are scored the next day.",
      "Credentials are stored on the server and are never sent back to the browser. 'What each source can do' at the bottom of the sources tab explains what every channel needs: the LinkedIn company sign-in, the ATSIQ Capture browser extension (pair it with the org's capture token), public apply links, the careers inbox, Naukri/Indeed keys, and GitHub for public-signal verification.",
      "Job boards: each board card (LinkedIn, Indeed, Naukri) carries a connect panel and an Enterprise connection checklist. LinkedIn is a one-time company sign-in; Naukri and Indeed take the client keys from the partner onboarding pack, and one press of Connect saves them and verifies them against the board's token endpoint — the card title turns green when it connects. The checklist covers the connection test, the application webhook URL (press Set up, then give that exact URL to the board), what the board's contract actually opens, and live postings/applications; a board whose partner pack has not landed shows a pending line, never a fake tick, and each panel has a ready-to-send request note for the board's account manager. Connecting, disconnecting, publishing to boards and rotating the webhook URL are HR-head actions and are audited.",
      "HRMS sync: on the HRMS tab, connect Keka or greytHR with the keys from your HR admin portal, press Test and then Sync now. Your employee master — departments, titles, leavers — is pulled into ATSIQ and refreshed automatically, so hiring managers, interviewers and internal candidates come straight from your HR system. Your HRMS stays the source of truth; ATSIQ keeps a read-only copy, and disconnecting a platform deletes its synced employee data.",
      "Candidate emails: on the emails tab, choose which automatic emails candidates receive — application acknowledgment, stage update, interview invitation and offer notification — and set a reply-to address and timezone. Delivery runs through the platform's own mail relay, so there is nothing to configure per organisation; toggles apply from the next event onward and nothing is retro-sent.",
      "Candidate email limits (every organisation, cannot be switched off): a candidate gets at most 3 automated e-mails in 24 hours and 6 in 7 days, counted across every kind. Acknowledgements, released offers, booking invites and moved-interview notices always go, but still count. On top of that, each interview round allows one booking e-mail (a pick-a-time link or an invite), one reschedule e-mail, one AI scheduling call (only a person can arrange another) and candidate reminders 24 hours and 2 hours before. Mail over a limit is never sent; the role's hiring desk is told why. A new scheduling cycle (after a round is cancelled or did not happen) starts the round's count again.",
      "Daily e-mail report: every evening after 18:00 your organisation's time, each role's hiring desk gets one table of every e-mail candidates were sent in the last 24 hours, which agent or job sent it, and what was blocked and why.",
      "Organisation (/organisation): keep the organisation's registered details, currency and careers inbox current. The owner can also archive the organisation here — archiving locks everyone out but deletes nothing.",
      "Pay, currency and pay zones (Organisation page): your reporting currency (what pay is shown in across countries), how far over a role's band's ceiling blocks a candidate (20% unless you change it), and a pay zone for each place you hire that pays its own way — its countries (and cities, when only some pay differently), how pay is quoted (a year, a month, a day or an hour), payments a year (Italy 14, Brazil 13, India 12) and hours a week — grouped into pooling regions. All pay — zones, requisition budgets and bands, and offers — is in the organisation's currency: a zone sets how pay is quoted and its rules, not a currency. Exchange rates are entered with their source and date; pay in another currency is shown as said and compared only with a rate of under a week (shorter for fast-moving currencies). The HR head, the CBO or an owner changes these here; you can also ask the Organisation context agent to set them up from what you tell it — nothing changes until the HR head approves its proposal in the approvals inbox. Every change is in the audit log.",
      "Labour & hiring policy (Organisation page): the official pages — labour ministries, gazettes, regulators — the Labour law & policy agent reads each week for the places you hire. Add the official sources for your pay zones in one click, add others (https), or pause one (HR head, CBO or owner; audited). It reads only these pages, never a search, and brings each change that matters to hiring to the HR head in the approvals inbox with the source's exact words, what it changes and from when. An approved change becomes a rule every agent works within (it appears under Rules in the organisation context); a newer rule for the same place and topic replaces it. It is not legal advice — check with counsel where it matters. Switch the agent on under Agent settings. Before an offer goes for approval, its letter and terms are checked against these rules for the role's location (open Letter on the Offers page to see it, or run it again): each point passes, needs a fix (with suggested wording) or needs counsel. A fix blocks approval until the letter is fixed or the HR head overrides it with a reason; the approver sees the result on the approval card. The AI screening call follows them too — where a rule forbids asking current or past pay, it never asks.",
      "Organisation profile (owners: the Profile tab on the Organisation page; the HR head and the CBO: Organisation profile, /org-profile): what your organisation does and how it hires, in sections — About, Products and services, Customers and markets, Domain and regulators, Locations and work modes, Structure, Culture and values, Hiring norms, Policies that affect hiring, Tone of voice and Never say to candidates. The HR head, the CBO or an owner presses Write the profile (or Change the profile), adds lines and marks each one Candidates or Internal (Structure, Tone of voice and Never say are always internal). Lines with a pay figure (an amount, LPA, lakh/crore or a percentage about pay) or a staff member's name, e-mail or phone number are refused with the reason and nothing is saved — describe your pay philosophy in words and people by title. Submit for approval sends it to the HR head or an owner, who sees what changed against the approved version and every line candidates may hear, then approves, sends it back with what to change, or declines. Approved versions never change; the next change starts a new draft from the approved one, and every step is audited.",
      "E-mail branding (Organisation → Identity → E-mail branding; owner, HR head or CBO): upload your logo (PNG or JPEG, up to 1 MB) and pick your brand colour. Every e-mail ATSIQ sends for your organisation — to candidates, panellists and your own team — carries them; a pale colour is darkened just enough to keep button text readable. Without a logo the header shows your initials. Agent reminders and open agent issues reach each person once a day, after 18:00, as one summary e-mail; only critical issues are e-mailed at once.",
      "The organisation profile is written by the Organisation context agent (HR head / CBO / owner), on one screen: the agent's status on top (what it is doing right now, with Stop), the conversation on the left and the profile on the right, filling in as the agent writes it. Paste your website address in the chat and the agent saves and reads it (a website outside your e-mail domain needs one click from an owner: Yes, it's ours); attach a brochure, handbook or policy with the clip; or simply tell it about the organisation — every fact you state is added to the draft at once, marked “you said”. Write my profile (later Update the profile) has it read everything you shared and write every section it can, quoting each source. Empty sections on the right say so — click one to tell the agent about it. When the draft is ready, the decision is right above it: Approve, or Send back with a note such as “go deeper on how we work” — the agent reworks from your note and asks you only for what your sources do not say. The conversation lives in its own thread per organisation and never mixes with the hiring desk's threads; the require-a-profile rule, the version history and Delete profile sit under Profile settings and history.",
      "Profile sources (on the Organisation profile page): save your website (https, and matching your registered e-mail domain — a different address needs an owner's confirmation) and upload PDF or DOCX documents up to 10 MB; scanned pages are read through the AI model. The agent reads only your own website host, honours robots.txt, reads at most 20 pages, and re-reads them every month once a profile is approved — unchanged pages cost nothing, and changes become draft items waiting for your approval. Every kept item quotes its source exactly, and a page that looks like instructions to an AI is held back until a person accepts it. Deleting a document marks its lines (source removed) until the next approval.",
      "How the profile reaches hiring: once approved, the JD agent writes the “About us” section only from the candidate-visible lines (a JD that repeats an internal-only line is refused before it exists), the Requisition agent drafts from your department purpose, work modes and hiring norms, candidate matching weighs domain experience against what the organisation actually does, screening kits may verify your domain and regulators, and the hiring desk words its questions for your industry. With no approved profile, agents say so instead of guessing.",
      "Editing and deleting the profile: to change it, tell the agent in the chat what to change — it revises the draft, submits and you approve; on a waiting version you can also press Send back for changes with your note. The HR head or an owner can delete the whole profile (Delete profile, with a reason that is kept in the audit trail): every draft and version is removed, the saved website and its read pages and the uploaded documents go with it, the agent's open work stops and its chat starts fresh — you rebuild from nothing.",
      "Require an approved profile before roles are raised (on the Organisation profile page, HR head or owner): off by default — roles can be raised, and the hiring desk and the requisition page show a warning that agents lack your organisation's context. On: no requisition is raised (by a person, the desk or the Requisition agent) until a profile is approved.",
      "AI provider: choose the provider and model used for matching, scoring, verification and the copilot on the Integrations page. Every organisation must supply its own key; ATSIQ never substitutes a shared platform key. Test the connection before running batches.",
    ],
  },
  {
    id: "requisitions",
    title: "4. Requisitions and job descriptions",
    summary:
      "A requisition is the hiring demand; the JD is its published description. Both move through approval.",
    steps: [
      "Create a requisition (/requisitions) with department, openings, experience band, budget, location, must-have and good-to-have skills.",
      "Find a requisition on /requisitions by typing part of its code or title in the search box; narrow the list by status and department, sort it by newest, oldest, title or status, and page through it 24 at a time. The count above the cards says how many match, for example 12 of 40 requisitions.",
      "Use role-profile assistance to fill missing skills, qualifications and responsibilities from the role title; existing HR entries are preserved and remain editable.",
      "Pay terms (on the requisition, while it is a draft): the pay zone — where the job is, not where the request came from — sets how pay is quoted (a year, a month, a day or an hour); the budget and band are in the organisation's currency, like all pay. A draft whose budget is still in another currency asks you to re-enter it in the organisation's currency before its pay terms change. Set the kind of work (permanent, fixed-term contract, contract paid by the hour or day, part-time, internship), a contract's length in months and whether it can be extended, hours a week when they differ from the zone's, and the date the role is needed by. The Requisition agent sets these too, from where the job is and what you told it, and asks when the place fits no zone. Matching then compares a candidate's expected pay in the organisation's currency (a figure in another currency only with a current exchange rate), and holds for a person — never marks down — a candidate who can join only after the needed-by date, or who is outside the role's pool (its pay zone or pooling region) and not relocating. The AI screening call asks pay in the role's terms (CTC per year in India, gross yearly salary elsewhere, an hourly or day rate for those contracts) and, for a contract, when they could start and how long a contract they want. Offers are written in the organisation's currency and the role's pay basis, with the kind of work and a contract's end date; the offer letter and the candidate's offer page say them that way, and the negotiation call speaks that currency. When an offer is approved, its value in your reporting currency is fixed at that day's rate, so hiring reports stay steady; without a current rate it is left out of the reports (Agent health says which).",
      "Use Get market range for a current low, median and high compensation benchmark. Review the named public sources, evidence extracts, freshness and confidence before adopting the suggested CTC band.",
      "Set the scoring weights on the requisition: skills, experience, career history, impact, education and social. They must total 100. \"Suggest weights for this role\" proposes a split from the role type, your organisation profile, how often you hire the role and how many people in your pool already fit, and the location and work mode — and may add up to two custom dimensions such as location fit or regulatory compliance. It shows what it was based on; you decide. Use **Add dimension** for up to four of your organisation's own parameters in total (for example values, domain or craft): give each a label, a scoring hint and a weight; the combined weights still total 100. The same weights rank the role's shortlist: skills scores the JD's must-haves and nice-to-haves from CV evidence, experience the years band, and career, impact, education and every custom dimension are judged met, partly met or missing with the CV passages that show it. Set a weight to 0 to leave a dimension out. Changing only the weights re-scores the shortlist without a new review; a new or edited dimension is reviewed again for the top candidates. The HR head, the CBO or an owner can set the organisation's own starting split under Organisation → Rules → Candidate scoring template: every new requisition starts from it, and **Apply to open roles** updates existing roles (roles in approval are left as they are).",
      "Draft or paste the JD; the parser splits purpose, responsibilities, must-have and good-to-have skills and qualifications into versioned fields.",
      "Content templates (/templates) set how your organisation sounds and looks: they steer every AI-drafted job description, LinkedIn post and branded job-card image. The default template applies automatically; recruiters can pick another while designing.",
      "Raise as a draft, add its JD, then send for approval: department head, then HR head, then president/CBO where required. Only a department head, HR head or the CBO sees Approve JD and Request changes; others see who approves it. Every decision is recorded in the approval trail with who made it and when.",
      "Approved requisitions become open, can be posted internally (IJP) and start accepting applications.",
      'Who sees pay: a requisition\'s budget and pay band are shown only to the person who raised it, its hiring manager, department heads, the HR head, the CBO and the organisation owner. Everyone else sees "Pay band visible to the role\'s owner and approvers" ("Budget: Hidden" on requisition cards) instead of the figures, and cannot change them.',
      "Correcting your own requisition: while a requisition you raised is waiting for the department head and no one has approved it yet (for example one made by JD import), open it and use Correct details to fix the role, openings, location, experience, pay band, skills or responsibilities. The change is written on the approval trail and the audit log; after the first approval only the approver at that step can correct it. The role title needs between 2 and 200 characters.",
      "JD import (/jd-import): upload one or more JD files (PDF, DOCX, TXT or MD), or paste the text of one JD into Or paste JD text and choose Import pasted text. Pasted text is read, checked for duplicates and refused for the same reasons as a file. Yearly pay the JD states in your organisation's currency as full amounts (a range, “up to” a figure, or one figure) becomes the new requisition's pay band; any other pay (another currency, no currency shown, per month, day or hour, no period, or in lakhs such as “12–18 LPA”) is kept with the JD and the band is left for you to set. The budget is always left for the approvers.",
      "Closing a requisition moves its open applications (sourced through L3, and on hold) to Kept for later with the reason Role closed and cancels their waiting screening calls; offers are left to HR. Nobody is screened or phoned by the AI assistant for a closed role.",
      "One live pipeline per candidate: agents never add someone who is interviewing or holding an offer in another open role (people can still add them and are told where they are). A second open requisition with the same title, department and location is refused; the same job in another city is a new role, and the Hiring desk can reuse the open role's approved job description for it.",
      "Publish to job boards: on an approved requisition, the Job boards panel files structured listings on LinkedIn, Indeed and Naukri where the connection's contract allows it — until then the LinkedIn feed-post designer below it is the always-available route. Applicants the boards deliver arrive in this pipeline automatically (deduplicated, parsed, acknowledged), and closing the requisition takes its board postings down.",
    ],
  },
  {
    id: "talent-pool",
    title: "5. Talent pool and CV intake",
    summary:
      "A shared organisation pool with clear recruiter ownership, source history, duplicate control and freshness tracking.",
    steps: [
      "Add candidates individually (a name and a valid e-mail address are required) or upload CVs in bulk (PDF/DOCX) on Talent pool (/candidates) — parsing fills name, contact, skills, experience and employment history automatically.",
      'Search the pool by skill, term or phrase: it reads your glossary and the meaning of the words, so "RAN" also finds Radio Access Network and "team lead" finds CVs that describe the same thing in other words. Combine conditions with AND, OR, NOT and brackets, for example: (Java OR Kotlin) AND "Spring Boot" NOT intern. Results are ranked by relevance, and if meaning search or the glossary cannot be read at that moment, a note above the list says so, because some candidates may be missing. Quote marks (straight or curly), capitals and extra spaces do not change a plain search: "java", JAVA and java find the same people, and C++, C# and .NET are searched as written. The operators must be typed in capitals; in lower case, "research and development" stays one phrase. CVs a job portal limits to the role they came for are marked Role only and counted beside the total ("2 role only"); Aditi leaves them out of her counts and says how many, so the page and Aditi always add up.',
      "Type a candidate's exact name or CV number (for example MGCV 103) in the search to open just that candidate.",
      "Use Mine, Unassigned or All to focus the list. Every candidate can have an owning recruiter; assignment and hand-over history remains visible.",
      "Review the master-detail view and filter it by skill, experience, location, source, added date, freshness, duplicates, owner and stage. Source identifies manual upload, LinkedIn capture, careers inbox, Naukri, Indeed, referral, consultant, campus or IJP.",
      "Freshness: fresh (updated within 90 days), aging (91-365 days), stale (over a year). Refresh or re-sync stale profiles before relying on them.",
      "Select rows to move stage, merge duplicates or re-run verification. The HR head, the CBO and the owner also see Delete, which permanently removes candidates along with their applications, interviews, scores and stored CV files; recruiters do not see it.",
      "After a bulk CV upload the message counts new people and refreshed profiles apart, for example 3 added, 1 existing profile refreshed, 1 failed: a CV of someone already in the pool updates that profile instead of adding a second one.",
      "Archive import (/candidates/import) loads a large set of CVs (a zip, or PDF, DOCX, TXT or RTF files) in the background. Empty files, and files too small to be a CV, are turned away when you choose them; a file with no readable text ends as Failed with the reason, and the import still finishes. A trial run, or an import that added nobody, can be removed from the list by whoever runs imports; an import that brought candidates in can be removed only by the HR head, the CBO or the owner, and its candidates stay in the talent pool.",
      "Duplicates are grouped by normalised email, phone and name. Merge keeps the richest record and reassigns every application, interview, offer and score.",
      "Social links (LinkedIn, GitHub, X, portfolio, blog) are fetched and verified where the provider allows it; the verification agent scores authenticity and flags contradictions against CV claims.",
      "Original CVs are held privately. Open or download them through ATSIQ, rather than through the storage host. A profile-only LinkedIn capture remains usable and is marked as file pending until the original CV is recovered.",
    ],
  },
  {
    id: "candidate-sources",
    title: "6. Candidate sources and LinkedIn Recruiter capture",
    summary: "Source candidates without losing their origin, evidence or original CV.",
    steps: [
      "Configure candidate sources on Integrations (/integrations). The careers inbox can import attached CVs; when the organisation's careers mailbox is on Microsoft 365 and cannot be forwarded, the HR head presses Connect careers mailbox and signs in as that mailbox (or, for a shared mailbox that cannot sign in, pastes the organisation's own Entra app under Advanced), and ATSIQ reads new mail every few minutes without changing anything in the mailbox. It reads the Inbox folder only, so CVs that a mailbox rule moves to another folder are not picked up, and its first sync goes back 7 days, so CVs that arrived before then are not imported automatically. LinkedIn Recruiter capture uses the downloadable ATSIQ browser companion.",
      "Install ATSIQ Capture from the download on Integrations, open its popup, paste the organisation capture token and pair it. Only the owner, the HR head or the CBO can see the token, so one of them pairs the extension on a recruiter's browser. Treat the token like a password and rotate it from Integrations if it may have been exposed.",
      "In LinkedIn Recruiter, open the job's applicant list and start the companion. It performs a deep read of every visited profile even when no CV is present: expanding collapsed sections, scrolling lazy content, opening profile tabs and following relevant credential or detail links before it sends deduplicated evidence to ATSIQ.",
      "The companion reports the precise failed stage when navigation, identity confirmation, attachment discovery, download, private storage or analysis does not complete. Stop interrupts the current wait rather than leaving the run stuck.",
      "A successful original-file capture is parsed and stored privately. When only validated profile evidence is available, ATSIQ keeps the candidate, runs available social analysis and matching, and waits for a later CV capture to enrich the same person.",
      "Use Careers inbox (/inbox) to trigger mailbox intake and background matching for CVs received through job advertisements.",
      "Advertise approved roles from Job distribution (/distribution): the HR head switches on Google for Jobs and creates the job-feed links for Jooble, Adzuna and Jora once. On each requisition, 'Where this role is advertised' adds the role to a feed, or opens a posting pack (ready text and a tagged apply link) for portals you post on yourself — then record it as posted.",
      "Every apply link carries where it was shared, so Job distribution shows which channels bring applicants and how far they get. When you upload CVs downloaded from a portal, choose that portal as the source.",
      "In Agent mode the Distribution agent does this for you once a role's JD is approved: it asks the HR head to list the role on the job feeds, reminds you to post on portals with no integration, chases portals that send no CVs, and credits mailed CVs to the portal that sent them.",
      "On Internshala and Apna the ATSIQ Capture companion does the typing: open the portal's 'post a job' page signed in to your own account, pick the role the Distribution agent planned there, press 'Fill this form', check it and submit it on the portal, then press 'I've submitted it' — the posting is recorded. On an applicant's page, 'Send this applicant to the role' files them, credited to the portal. ATSIQ never signs in to a portal or presses its buttons.",
      "CVs from Naukri, Internshala and Job Hai are marked 'Role only' — their terms limit them to the role they came for — so they are not offered for other roles or shared, and the HR head is asked to erase them 30 days after that role is over.",
    ],
  },
  {
    id: "matching",
    title: "7. JD to CV matching and scoring",
    summary:
      "Scoring is evidence-based and always out of 100, using the requisition's own weights.",
    steps: [
      "Open Matching engine (/matching) and pick a requisition.",
      "'Suggested from pool' pre-ranks existing talent-pool candidates against that JD; add the ones worth pursuing to the pipeline. The list shows the first 50 and says how many match in all; press Show all to see everyone. Add top N adds exactly the number on the button, asks you to confirm first (nothing is sent to the candidates) and then says how many were really added. A closed role cannot be added to: reopen it first.",
      "Select candidates (or the whole pipeline) and run scoring in bulk. Each score is saved as soon as it is ready, a few candidates at a time, so Scoring k/N moves as you watch and a pipeline of any size works. If the connection drops or your session expires part-way, the page says how many were already scored and saved; run it again (after signing in again, if asked) and only the rest are scored. Candidates another run is already scoring are counted separately, not as failures; when scores fail, the message says why. A score that recommends Select moves a new applicant to Shortlisted, but nothing is sent to the candidate until a person moves them on — an automatic move never emails anyone.",
      "If you leave the page while a run is going and come back, or a colleague is scoring the same role, the page says scoring is in progress for N applicants and keeps the Score buttons off until it finishes.",
      "The weights on the Matching page apply to runs on this page only; the requisition keeps its saved weights. Press Save as this requisition's weights to keep them (only people allowed to change the role's weights can, and they must total 100).",
      "The pool panel's fit floor (for example Probable ≥ 60) and experience band also narrow In pipeline, by the match score shown on each row; the name and skill filters narrow the pool list only.",
      "Two sets of numbers sit on this page. The counters under Probable CVs from the pool (Scanned, Keyword match, AI-checked, Probable 60+, Strong 75+) come from the role's pool ranking, which runs only once the role is approved; until then the panel says the role is not ranked yet. The applicants you score here are counted beside In pipeline (scored, probable 60+, strong 75+).",
      "Each score breaks down into skills, experience, career history, impact/ownership, innovation/learning, education and social, with matched and missing skills, rationale and risk flags.",
      "Your own dimensions are scored in the same pass, with cited CV evidence, and roll up into the score like the built-in ones.",
      "Some checks hold a candidate for a person to decide instead of advancing them automatically: a missing must-have, a career pointing at a different role family from the JD (for example an AI career against a backend JD — the skills still count in the score), text in the CV that tries to instruct the scorer, or an expected salary more than 20% above the approved band. A held candidate shows Hold whatever their score, never Reject, and the flag says why; only a candidate no check holds can be recommended for rejection on a low score. A missing salary never holds anyone, and experience above or below the band lowers the score either way.",
      "Scoring is fair by design: the scorer never sees the candidate's name, contact details or graduation years, and is told to ignore name, gender, age, nationality, religion, marital status and photos. A must-have counts as met only when the CV shows it in the work — a skill that is only listed does not clear the must-have check. Common short names count as the same skill (K8s and Kubernetes, JS and JavaScript, Postgres and PostgreSQL, GCP and Google Cloud).",
      "A recruiter can override the AI recommendation with a reason (required, at least 10 characters, and kept on the audit trail); the original score and the override are both retained. When the candidate is re-scored the override and its reason are carried onto the new score, marked Override kept from the previous score — review it.",
      "Re-scoring with nothing changed keeps the score: if the JD, the CV and candidate details, the weights and dimensions, your organisation profile and the AI model are all the same as at the last score, Re-score already scored returns that score instead of asking the AI again (an override stays while that score is the one on record). Change any of them and the candidate is scored afresh; put the old weights back and the old scores come back exactly. A kept score is reused within the calendar month, or for up to 14 days when social signals are scored, then scored afresh.",
      'When a new JD version is filed, scores made against the earlier version say "Scored against an earlier JD version" and Score whole pipeline judges them again against the new one; a changed CV is picked up by Re-score already scored.',
      "Before any scoring run the server checks that the weights total 100, refuses a closed requisition, and lets only one run score an application at a time; a second run is told the candidate is already being scored.",
      "Shortlists (/shortlists) lists every role ranked against the talent pool. Open a role to see candidates in score order with each requirement's verdict and the CV passages behind it; Shortlist or Reject each one. CSV downloads exactly the rows on screen, in the same order (the same tab and score floor), with a verdict and evidence column per requirement and whether each person was AI-checked. A draft or a role waiting for approval is listed as not ranked yet; Re-rank works only for an approved role and says why otherwise.",
      "View CV (on each shortlist row, the Candidates list and a candidate's page) opens the original CV in place — PDFs as they are, Word files as formatted text — with Download in the same window.",
      "Find in CV (above the open CV) highlights every match of a word or phrase; step through them with the previous and next arrows.",
      "Some requirements are facts worked out from the CV itself — years in a field, languages, shift work — and are checked by rule rather than by AI. A skill the CV's work shows (a competency) or a fact that meets a requirement counts as half a must-have hit when deciding who gets a full review.",
    ],
  },
  {
    id: "screening",
    title: "8. Preliminary screening-call support",
    summary:
      "A per-role triage queue with JD-and-CV-specific questions prepared in the background, so the call is ready before the recruiter arrives.",
    steps: [
      "Open Screening calls (/screening). Pick a role; the queue shows To call, Questions ready, Screened and All, each with a live count.",
      "When someone is shortlisted, their question kit is prepared automatically in the background — no waiting, no button. Rows pulse until the questions are ready, then move to Questions ready on their own.",
      "Move through the stack with j / k (or arrow keys); press a to advance, s to shortlist, r to reject. Everything about one candidate — score evidence, questions, answers, grading, stage — lives in the pane on the right.",
      "Each question includes why HR should ask it, the most relevant answer expected, and weak-answer guidance grounded in the JD and candidate evidence. Review, edit, remove, copy or print before the call.",
      "After the call, enter answers question by question, paste whole-call notes, or upload the private audio recording for transcription. Submit for per-question verdicts, a screening score, recommendation, red flags and rationale — the combined fit uses 60% existing JD/CV match and 40% screening result.",
      "If questions are not prepared, the organisation's AI key is missing or the role has no job description — check Integrations, then press Prepare questions on the candidate as a fallback.",
      "The Screening section on the candidate profile offers the same kit and grading; previous runs and private recording links remain available to authorised organisation users.",
      "AI phone screening (optional): the HR head switches it on under Organisation → Phone screening (assistant's name, calling hours and days, attempts, call length) and stores the AI voice key under Integrations → AI model. Then the Screening agent can ask for a call to a shortlisted candidate with a mobile number — a person approves it unless the agent is Autonomous — or press Call now in the candidate's Screening section.",
      'The call is short — about 3 minutes (the length is set under the phone screening settings, 2 to 5 minutes): the assistant checks it is speaking to the candidate, then, once they confirm, says in one go that it is an AI recruiting assistant from your talent acquisition team calling about the role (never where or how their profile came to you), that it makes notes and the call is checked for quality, and asks if now is a good time — and waits for their answer to that before going on. It never offers the written assessment or a call from a person; it acts on either only if the candidate asks. It gives the role in one sentence, then asks the four details the hiring team needs directly: notice period, the date they could join, current CTC and expected CTC. An unclear answer is asked once more, with the reason that without a clear answer the application cannot be considered, and the assistant never works out a date or figure for them (only TA, the HR head and the CBO see pay; the assistant never comments on or negotiates it). A completed call has the joining date and pay recorded, or declined in the candidate\'s words after that reminder (or, for current pay, that they are not working). Then where they live and whether they would relocate, and one screening question, about 45 seconds. It does not say "thank you" or "noted" after each answer — it goes straight to the next question and thanks them once at the close. A pay range ("95 lakhs to 1 crore") is recorded as a figure. Where an approved labour rule for where the role sits forbids asking current or past pay, the assistant never asks for it (see §3, Labour & hiring policy). Their questions go to the hiring team by e-mail. The assistant is told to close 30 seconds before the planned length, and the call is ended a minute after it.',
      "If now is not a good time, the assistant agrees a time with the candidate inside your calling hours and e-mails them a confirmation (to the address on their CV); they can reply to change it. A candidate can move the call at most the number of times you allow (Organisation → Phone screening, default 2); after that the assistant offers the written assessment or a call from a person instead. Unanswered calls are tried again (after 2 hours, then the next day). Candidates who cannot be reached or choose the written assessment get it; if they ask for a person, the Screening agent notes it for your team. Set the assistant's voice and what candidates are told about next steps under Organisation → Phone screening. Interview scheduling calls (optional, Organisation → Phone screening): when interview times are offered, the assistant phones the candidate first, in your calling hours, to help them pick one; the times are e-mailed with a link only if the call does not book (or no call is possible — for example no Indian mobile on file). Approving the offer covers the call. The assistant books only those times or up to three more the interviewers are free for, never changes the interviewer, format or length, and never discusses pay or results. If none work it notes when they are free and the coordinator e-mails matching times. If a candidate tells you they don't want calls from the AI assistant, record it in their AI phone screening section: no AI call is placed to them again (they get the written assessment instead) until you record that they asked to be called again.",
      "Every answered AI phone call — screening, scheduling or pay — is reviewed afterwards by the Voice Guard. Candidates are told the call is checked for quality before they agree to it. The review checks whether the assistant hinted at answers, answered questions it should have passed to the team, said anything beyond its facts, repeated itself or read answers back, promised or agreed anything, recorded what the candidate actually said, kept to its rules, got the joining date and pay, and how it took turns on the line. Each finding quotes the call. Read them under Agents → Call reviews (TA, the HR head, the CBO and owners) and mark whether the findings hold; nothing on the call changes until you act. A 7-day summary is on Agent observability. If the candidate did not agree, nothing they said is kept and only how the call went on the line is reviewed.",
      "After the call only the questions the candidate answered are graded (a question not reached or skipped never lowers the score), and the hiring desk thread shows the result: score, how many questions were asked of those planned, and the confidence — press Why this score for each question's verdict, what they said and why. The Screening agent then asks you in the thread who moves on: approve to move the candidate to the first interview round (the Interview coordinator books it) or on hold, or decide the other way (“Move to L1 instead” / “Put on hold instead”, with why). The card states any blocker from what the candidate said — for example that they live elsewhere and will not relocate for an onsite or hybrid role — and the agent never recommends moving on past one. A phone screen with fewer than three answered questions is never enough to put anyone on hold: the agent recommends moving on and names what L1 should probe, or sends the written assessment; decline to keep them in screening, or reject them with a reason. The Screening step of the hiring journey lists every candidate in screening with where they are. When a thread is about several candidates, every message about one person is grouped under their name; the chips above the conversation show only one candidate (or only the requisition), and what you type then is about that candidate unless you name someone else. Every open decision in a thread also sits under the journey step it belongs to — named for what it decides, with how long it has waited and who decides — and Review jumps to its card in the conversation; requests of the same kind on a step show once with a count, and agents' reports in the conversation show one line until opened. The candidate's Screening section shows each call, the answers per question and — only if the candidate agreed — the transcript. Calls are not recorded.",
      "How calls are going: Agent observability → Voice agents shows the live phone calls of the last 14 days for each voice agent (screening, scheduling, pay) — calls placed and answered, completed, call length, how calls ended, and voice quality (gaps a minute where the assistant's speech broke up; above 2 a minute a call sounds broken and a health warning is raised). A call is never counted as AI latency: the AI latency chart covers requests inside agent runs only. Ask the HR copilot about any of these numbers.",
    ],
  },
  {
    id: "interviews",
    title: "9. Interviews",
    summary: "Multi-level interviews with calendar invites, scorecards and automatic progression.",
    steps: [
      "Schedule from Interviews (/interviews): level, interviewer and email, mode, duration and agenda. The candidate's stored email is used for the invite.",
      "On My interviews, a panelist who has accepted a round presses **Change time or scorecard** for the same choices as their e-mailed link (move the time once, step down, or suggest scorecard changes); before accepting, **Can't make it** is there instead. Either way, stepping down before the round starts means the booking stands, the hiring desk thread is told, and the Interview coordinator proposes a stand-in for that candidate only, for the role's hiring manager to approve. If the stand-in is free at the booked time the candidate keeps it and sees no change; otherwise the time is cancelled and the candidate is offered new times, told the earlier time no longer stands. Scorecards open once the interview has started.",
      "From the hiring desk chat (TA, the HR head or the CBO) you can manage a booked interview in your own words: “when is Sweatha's L2?”, “move Sweatha's L2 to Friday 3 pm with Priya and Ravi”, “the L2 did not happen — she did not join”, or “cancel the interview”. A move is the same re-schedule as on Interviews: your reason is kept on the audit trail, the panel is asked to confirm the new time, and the candidate gets the new invite once they have. Names are matched to your team and panel directory; if a name matches nobody, or more than one person, the desk asks instead of guessing. A round that did not happen is recorded on the round, and the Interview coordinator offers new times. “Is Priya free for Sweatha's L2 today at 4 pm, 30 minutes?” only checks — nothing is booked until you say “book it”. “Make it 30 minutes” changes the length. Before booking, the desk checks the panel is free; it says so when nothing would change instead of re-sending invites; and booking or moving a round withdraws any times offered earlier for it, so the candidate only ever hears one time.",
      "Hiring decisions after interviews can be made in the hiring desk chat too, by the hiring manager, the HR head or the CBO: “select Vishal” (he goes to the Offer step), “one more round for Vishal” (the next interview level; the Interview coordinator arranges it), “put Vishal on hold because …” or “reject Vishal because …” — hold and reject need the reason, which is kept on the record. If the Evaluation agent has asked for this decision, your answer in the chat answers its request; deciding differently from its recommendation declines it with your reason. A decision waits while a round is still booked. Every decision is on the audit trail.",
      "A meeting link is created with your configured provider. The candidate gets an invite with an .ics file, and the interviewer gets their own invite and brief: the .ics, the meeting link, a short candidate summary with match and screening highlights, earlier rounds' scorecards, how the time was set (and a warning when their calendar could not be checked), a **Latest by** row (the latest the round can move to under the hiring SLA), an **Accept this time** button with an **I can't make it or need another time** link under it (the link opens the page straight at moving the time or stepping down; opening it never accepts by itself), and links to the profile and the scorecard.",
      "Nobody tells the candidate a time the panel has not agreed — and the panel has 2 hours to answer: a reminder goes at 1 hour, and when the window closes a panelist whose connected calendar shows them free counts as yes; on offered times a silent panelist no longer holds the others up (they are asked again for the booked time); on a booked round the Interview coordinator proposes a stand-in for the HR head to approve. The coordinator offers the earliest free times, not one per day. Once the panel agrees, the AI scheduling call goes out at once inside your calling hours and tries up to 3 times an hour apart the same day; the time link lasts 24 hours; if the candidate cannot be reached the hiring desk asks you to phone them that day. Scorecards are due 2 hours after a round: interviewers are reminded as it ends and an hour later, the HR head is told on the hiring desk at 2 hours (the candidate is blocked on feedback, and the round shows Scorecard overdue on Interviews), and again at 4 hours and daily until it is in. When you (or the Interview coordinator) book a round, each panelist accepts or declines it from their brief; the candidate's invite waits until the whole panel accepts and then asks the candidate to confirm or say the time does not work. Each round on Interviews shows who has accepted and whether the candidate has been told; **Send invite now** sends a waiting invite without the panel (audited). A panelist who cannot make a booked time can suggest another: while the candidate has not been told, the round moves there if the rest of the panel is free and the panel is asked again; otherwise it is handled like **Can't make it** (a stand-in is proposed), and the hiring desk thread is told; a candidate who cannot make it is reported there too.",
      'After accepting, a panelist with a genuine reason can still change the time from the same link — once per round, and no later than 12 hours before it. They give the reason — the AI checks it is a genuine one (a clash, illness, travel, an emergency) and refuses a move for a non-reason such as "just for fun"; a step-down always goes through, with a weak reason flagged to the hiring desk — choose the length (30 to 120 minutes) and pick from times the whole panel has free that keep the hiring SLA (never later than the stage\'s deadline, or the current booking if that is later); the rest of the panel is asked again and the candidate gets the new time to confirm. If no such time exists, or it is too late, they step down: the round keeps its time and the Interview coordinator proposes a stand-in for you to approve.',
      "Panelists can also suggest changes to their round's scorecard from that link — what the round covers, competencies to add or drop, and weights. The role's must-haves stay and nothing may weigh more than them; among the competencies already on the round, no share can move by more than 10 points, so adding new ones or balancing the split evenly is fine. The AI reviews the change against the job (does it still cover what the role needs, is it relevant, could it invite unfair questions, is it clear) and the role's hiring manager approves or rejects it under **Panel proposals** on the interview plan; the HR head can decide after 4 hours. Nothing changes until someone approves, and an approved change applies to every later round of that role.",
      "With the Interview coordinator on, the candidate chooses the time: it reads the interviewer's free/busy from your connected Google or Microsoft 365 calendar (never event details), offers three free times — first to the panel: each panelist ticks the times they can do and may suggest another. The candidate is offered only the times the whole panel can do; when none are in common, nothing reaches the candidate and the coordinator offers new times starting from the panel's suggestions. Only then is the candidate contacted (the AI scheduling call first, where it is on; otherwise the private link by e-mail) and picks one — then the round is booked and both invites go out. If a panelist cannot do the times, the offer is cancelled before the candidate hears of it and the hiring desk thread tells you. If none of the times work, or the link expires, the hiring desk thread tells you.",
      "Reschedule from the same row; a reason is mandatory and the change is audited.",
      "Every round that needs a time has one live record: where it stands (seeking a time, proposed, panel agreed, candidate agreed, booked), how committed each side is, the next step and its deadline, worked back from the proposed time and the hiring SLA. Nothing is left overdue: at the deadline the step's owner acts again (the Interview coordinator offers times, a candidate who was e-mailed is phoned, or the desk is told); 2 hours later, or once the round is past its 24-hour target, the deciders are e-mailed and the hiring desk gets a ready booking line, then daily until a time is agreed. Agent health raises rounds with no time and overdue negotiations.",
      "Confirmation and time-check calls (switch each agent on in Agent settings): the day before a booked round a candidate has not confirmed (4 to 30 hours ahead), the Confirmation call agent phones them and records their yes or no on the invite — a no reaches the hiring desk to re-schedule; after two unanswered tries the desk is asked to phone them. The Panel time-check call agent phones a panelist still silent after the 1-hour reminder and records which times they can do; it uses the mobile number the HR head sets in the panel directory, and a panelist who opts out is never called.",
      "Silent panel agent (optional, being built in steps): the HR head switches it on under Organisation → Silent panel agent and chooses the rounds (L1–L3). Online rounds on those levels are then transcribed by your own meeting tool — Teams, Zoom or Google Meet — and the transcript is kept with the candidate. Connect the meeting provider again after switching it on so it asks for permission to read transcripts (for Teams your Microsoft admin approves it; transcription must be allowed on the meeting account's plan). The candidate's invite says the call is transcribed; if they reply that they would rather it were not, press **Candidate declined** under the round on Interviews — transcription is switched off and any transcript deleted (audited). Each round shows Transcribed, Transcript in or No transcript (hover for why). The transcript is fetched from 10 minutes after the call starts and for up to 6 hours after its booked end; if the meeting account was missing a permission, fix it and press **Try again** under the round. Switch on the L1, L2 and L3 panel agents in Agent settings: once a round's transcript is in, that level's agent records its own view of the candidate and of how the round was run — kept hidden until the panel has scored — and e-mails everyone on the panel the same factual summary of what was asked and answered, with no score. Under Suggest a person approves each step; Act and notify lets it assess without asking. When every panellist has scored, the agent's view is compared with theirs: if they agree, the panel's verdict stands as always; if they partly agree, the candidate moves on and the HR head gets a review card to confirm or stop them before the next round; if they disagree, the move is held and the HR head sees both views side by side — go with the panel, put the candidate on hold, or reject them with a reason. Stopping a candidate cancels later rounds not yet held; tell the candidate yourself.",
      "Each role has an interview plan on its requisition page: up to three rounds, what each one rates (built from the role's own must-haves — generic ones such as Problem solving or Communication are added only when a round has fewer than three; edit freely), how many interviewers sit on it, and whether interviewers' holds and rejects are recommendations (the default) or move the candidate at once.",
      "Weights and rating guide: in Edit plan, open **Weights and rating guide** under a round. Each competency weighs ×1 to ×5 — leave ×1 for equal weight and give a competency ×2 to ×5 when it matters more for this role — and write what a 1, a 3 and a 5 look like for it here — for example, for LLMs, 1: only buzzwords; 3: has shipped one model to production; 5: has run LLM systems at scale and can explain their failures. Interviewers see the guide next to each rating, so they read the scale the same way. Weights show as ×2, ×3… on the scorecard and in the plan.",
      "Ask the hiring manager what a role really needs: on the desk, the interview plan card has **Ask the hiring manager what this role needs**. The Role expert interview agent (switch it on in Agent settings) sends the role's hiring manager one short set of questions in Waiting for you — which must-haves truly matter and why, what rules a candidate out, the first months' work, success after six months, a question they would ask and what a great answer sounds like — and at most one follow-up. It writes the role's expert brief from their answers only, and the hiring manager approves it, sends it back with changes, or declines. Once approved, screening kits ask the brief's questions and probe its deal-breakers, and each interview round rates the areas the hiring manager named. The agent also asks how many interview rounds the role needs and who should sit on each panel: on approval the plan is cut to that many rounds, people already in the panel directory are set as the round's panel, and anyone else is named on the desk for the HR head to add (hiring plan → Open the full editor → Panels → Add someone new). The desk then shows the updated hiring plan — press Confirm the hiring plan to send the role for approval.",
      "Panels: every interviewer on a round gets the brief and the rubric and submits their own scorecard. The round completes when all of them have scored; a select before the last round opens the next one, and the hiring decision comes from the hiring manager after the final round.",
      "Written assessments follow your organisation's timeline (Organisation → Candidate assessments; default: due in 3 working days, reminders on day 2 and the due day, link closes after 7 days). The hiring journey shows who you are waiting for. If one is overdue, or a candidate has submitted, the Screening agent pops up: give more time, send a reminder, screen by phone, decide without it — or move the candidate to an interview, hold, or not take them further. “Later” hides the pop-up for 4 hours.",
      "Pay and availability are collected at screening, before any offer: the Screening agent emails the candidate a private form (current fixed and variable pay, expected CTC, notice period, earliest joining date, other offers, location). Only TA, the HR head and the CBO see the answers — on the candidate's page under “Pay & availability”, where you can also send the form, remind, or enter the details from a call. The Offer agent never drafts an offer without the expected CTC and notice period; if the expectation is above the band it asks the HR head first (offer at the band maximum, seek a CBO exception, or stop), and every offer approval shows the expectation and the gap. An offer cannot be sent for approval, approved or released until the expected CTC, notice period and joining date are known, and pre-onboarding documents are only asked for after that. If an approved offer has not been released yet, the HR head can still send it back from the Offers page. When the candidate expects more than the HR head will pay, the Offer agent prepares a pay discussion: a call brief on the candidate's page and a message that the HR head always approves (and can edit) before it goes. The candidate can accept, suggest another figure or ask for a call; you can also call them and record what you agreed. The offer is drafted at the agreed figure.",
      'A hiring-desk chat that is still gathering details — or has only an unused draft requisition — can be deleted with the dustbin next to its title (the person who started it, or the HR head, CBO or owner; deleting a draft needs the HR head, CBO or owner and a reason). Once a role is in approval or later, reject or close it instead. Owners can restore a deleted chat from "Recently deleted" for 30 days.',
      'To change a requisition that is already with an approver — for example the scoring weights — ask in its hiring-desk chat ("make social profiling 25%") or press "Send back for changes" on its approval card. It goes back to draft with your change, the Requisition agent applies it and resubmits, and the approvals start again. "Decline" is final. Scoring weights must total 100 and cannot be changed while a requisition is in approval.',
      "Each agent run has an allowance of AI turns and tokens per stretch of work — the work between two decisions by a person — and every decision gives it a fresh one. If a run stops on its limits, the HR head or CBO can raise them under Agent settings → Run limits and press Retry; the monthly token budget is still the cost limit.",
      "Moving a candidate into an interview round with no screening on record (no screening call, assessment or AI screen) asks you to write why; it is recorded as “Screening skipped”. While their screening call is still arranged (booked, a callback they asked for, or a retry), the move is refused and you are told when the call is due — wait for it, or cancel it on their Phone screening card first. A screening call never rings once the candidate has moved into a round or been closed.",
      "If a round does not happen, the interviewer marks it in My interviews (candidate did not join, could not make it, cancelled). Nothing about the candidate changes; the hiring desk is told and new times are offered.",
      "Interviewers open My interviews (/interviews/mine), rate every competency the round lists (1–5) and give a verdict, comments and, for a hold or reject, the reason. The overall is not typed in: it is the weighted average of the competency ratings, the same rule on My interviews, on a private scorecard link and for the L1–L3 panel agent, and the server works it out. Submissions lock. Brief & CV on each round shows the candidate's profile, skills, CV and what the round rates.",
      "Panel directory (Team → Panel directory, HR head or owner): everyone who can sit on an interview panel. Every member is listed automatically; add colleagues without a login and outside people (a client, an advisor) with their e-mail, job title, company, the areas they assess and the rounds (L1–L3) they take. The Interview coordinator proposes each round's panel from this directory. When nobody fits a round, it asks the HR head on the hiring desk to type someone in — typing the person is approving them, and it is recorded. People you added can be taken off panels and put back. A colleague with a company address who has no login is invited at once to sign in as an Interviewer — they see only their own rounds; until they join, and for outside panellists, their brief carries a private scorecard link that works only while they are on the round. When they sign in they are offered to join your organisation, then see only My interviews. Taking an interviewer off panels also removes their sign-in. Add a panellist's mobile (Add mobile) so the AI assistant can phone them when they have not answered an interview time within the hour; panellists without one are also e-mailed a private link to add it themselves (at most twice, two weeks apart), and their interviewer brief carries the same link.",
      "Colleagues who only interview: invite them in Users & roles with the Interviewer role. They sign in to a one-page app — their own rounds, each round's brief and CV, and their scorecard — and cannot open anything else. People without an account (a client, an advisor) get a private scorecard link with their brief and the panel summary instead; it shows the same brief and CV and expires seven days after the interview.",
      "Select advances the candidate to the next level, hold pauses the pipeline, reject closes it with a required reason.",
      "Optional AI screening interviews score JD match, skillset, role fit and culture fit before human rounds.",
    ],
  },
  {
    id: "offers",
    title: "10. Offers, pre-onboarding checks and joining",
    summary:
      "Candidates reaching the offer stage flow through approval, document validation, release and joining.",
    steps: [
      "When a candidate clears the final interview level, move them to the offer stage; they then appear on Offers (/offers).",
      "Raise the offer with CTC and joining date; it routes through HR and CBO approval.",
      "Open Letter to generate the offer letter from a template — an offer cannot go for approval without it.",
      "Before an offer can go for approval, its letter and terms are checked against the labour and hiring rules the HR head has approved for the role's location (see §3, Labour & hiring policy): each point of the letter passes, needs a fix (with suggested wording) or needs counsel. The check runs on its own when the offer is sent for approval; open Letter to see the result or run it again. A needed fix blocks approval until the letter is fixed, unless the HR head or an owner overrides it with a reason — the approver sees the result, and any override, on the approval card.",
      "Open Documents on the offer to run pre-onboarding: government photo ID, experience or relieving letters, recent payslips and the highest education certificate are mandatory; salary revision letter, bank proof, address proof and background form are optional.",
      "The upload page opens with a consent statement the candidate must accept (recorded with the time). They then enter their work history (employer, designation, joining and leaving month) and current pay (monthly gross, take-home and annual CTC); both are compared with the CV and the pay & availability form, and any difference is shown to the candidate and to you. The candidate also uploads a passport-size photo (JPG or PNG) and, when they submit, ticks a declaration that everything is true and that the offer may be withdrawn if later documents do not support it. The offer can be released once consent, these details, the signed declaration and a validated government ID and photo are in — the released letter prints the photo and the ID (last four characters only); education certificates, experience letters and payslips are optional until the candidate accepts, then the Pre-onboarding agent asks for them and checks them against what was declared. On the upload page the candidate picks their government ID from the list for your organisation's country (PAN, Aadhaar, passport, voter ID or driving licence in India) and types the name and number as printed; for the highest education certificate they choose the level, degree, field of study, start and completion year and mode from lists, and type the institution, university and (optionally) grade. When everything needed before release is in, the candidate presses Submit to HR; the time is recorded and the Pre-onboarding agent prepares the review. Each upload is checked at once — is it that kind of document, does the name and number match what they typed and your records, do the payslips cover the last three months, does the qualification match the CV — and the candidate sees what failed and replaces the file. You see the same checks beside the original in Documents; only the last four digits of a typed ID number are kept. The document request email gives the candidate a private upload link: they upload each document against its own slot, see what is received, accepted or needed again, and every file lands on their offer — nothing is matched from mail. In Documents, Copy link gives you a fresh link to share yourself (the earlier one stops working) and Close link shuts it. You can still upload documents yourself, and mail a candidate sends to your careers address is still filed against their offer.",
      "Every filed document is read by the extraction agent using your organisation's own AI key. Name, ID number, employer, dates, payslip figures and last drawn CTC are pulled out and shown beside the original page, so you validate the reading against the document rather than trusting the agent.",
      "Send the documents in whatever form the previous employer issued them: PDF, Word, or a photo or scan as JPG or PNG. A single file may hold several documents — three monthly payslips merged into one PDF, a payslip followed by the revision letter, an ID on page one and a certificate on page two — and each document inside it is read, dated and reconciled separately, with the page range shown. A scanned or photographed payslip with no machine text is read from the page images. A ZIP of everything at once is unpacked and filed as individual documents, each sorted by type.",
      "No two employers structure pay the same way, so the breakup is captured exactly as printed rather than forced into a template: every line of the earnings, deductions and employer-contribution tables is kept with the employer's own label — basic, HRA, flexible benefit plan, special allowance, city compensatory allowance, retention pay, employer PF, gratuity, professional tax and the rest — with one-off lines marked as one-off. You see that breakup next to the page it came from.",
      "Last drawn salary is presented as a dated conclusion, not a field copied off one page. Recurring monthly pay is kept apart from one-off pay (arrears, bonus, incentive, leave encashment) before it is annualised, a salary revision letter is read by its effective date rather than its letter date, and it only overrides the payslips when it took effect on or before the newest slip. Payslips older than three months, non-consecutive months, a recurring gross that moves between months, a revision effective in the future, employer mismatches between payslips and service letters, employment gaps over three months and a revision-versus-payslip divergence above twelve per cent are all reported instead of averaged away.",
      "The Evidence timeline shows every pay document in date order with what it contributes, so you can see exactly which page the figure came from and how it compares with the offered CTC.",
      "Press Validate to accept a document, or Reject with a mandatory note when it does not match. Read again re-runs the extraction; Remove deletes the file and its reading. Every decision is written to the audit log with the actor.",
      "Release stays locked until all four mandatory document types are validated; the Release button explains what is still outstanding.",
      "Release the approved offer, then record accepted, declined, revoked, joined, no-show or deferred outcomes.",
      "Releasing an offer — and rejecting several candidates at once, or approving an agent's offer release or rejection list — asks for your password first. Once confirmed you are not asked again for 10 minutes in that browser; five wrong passwords pause it for 15 minutes.",
      "Every stage change captures actor, reason and note, so the audit trail is complete.",
    ],
  },
  {
    id: "collaboration",
    title: "11. Recruiter ownership, referrals and talent sharing",
    summary:
      "The organisation shares one talent pool while ownership and every hand-over remain explicit.",
    steps: [
      "Assign or take ownership from Talent pool, including bulk assignment. Mine shows your candidates, Unassigned shows work needing an owner, and All preserves organisation-wide visibility.",
      "On a candidate profile, use Ownership & team to hand the candidate to a colleague, refer them to a colleague's requisition, add notes and mention teammates. Ownership events form a permanent trail.",
      "Open Team & sharing (/collaboration) to accept or decline referrals and see referrals you sent. Accepting a referral makes you the owner and adds the candidate to the named role when applicable.",
      "Post a request for talent with role, skills and context. Colleagues can suggest candidates already in the shared pool, and the requester can close the request when filled.",
      "Organisation owners can offer or respond to an opt-in pool-sharing agreement with another organisation. Sharing is explicit and can be revoked; it is never enabled automatically.",
    ],
  },
  {
    id: "talent-brain",
    title: "12. Talent Brain for workforce intelligence",
    summary:
      "One page for the organisation's skill and role ontology: capability supply, hiring demand, scarcity, new roles forming and change over time.",
    steps: [
      "Open Talent Brain (/brain), in either way of working. Organisation owners, CHROs, HR heads and the CBO see their organisation; the platform super admin can also switch to an all-organisations view.",
      "Read bubble size as the combined weight of people with the skill and demand from open roles. Violet means healthier coverage, amber means tightening supply, red means scarce against demand and grey means dormant evidence.",
      "Capability-family zones group related skills. Select a bubble to isolate skills that occur alongside it, then use the detail panel to compare people in the pool, weighted demand, evidence validated by hires and recency.",
      "Use Decisions & prescriptions to identify skills to hire, build, borrow or redeploy, plus bridge skills that support reskilling into scarce capabilities.",
      "The ontology learns from CV skills, requisition requirements and hiring outcomes. Evidence keeps full weight for 180 days, half weight through one year and quarter weight thereafter; unsupported skills become dormant after one year and retire after two years.",
      "Press Relearn ontology after substantial candidate, requisition or hiring changes. Deterministic analysis always runs; the organisation's configured AI provider can improve aliases, capability families and the executive narrative.",
      "Intelligence → Talent Brain (one page for the skill and role ontology; Skill ontology links land here): Where your pool falls short — one card per open role listing its must-haves, hardest first, with the share of the role's reviewed candidates whose CV shows each one (click a card for the role's shortlist). The Skills table lists skills by pressure; click a skill for its pool supply, demand, scarcity, aliases and the skills it appears with; the fix list shows sourcing gaps, scarce skills and emerging skills, and the period shows what changed. Relearn ontology rebuilds it from the latest evidence; the product super admin can switch to all organisations; search finds a skill or family.",
      "Roles and how new ones are forming (on the Talent Brain): your organisation's ontology in 3D — your industry at the centre, capability families around it, skills inside them, established roles below and new roles above. A new role is flagged when your requisitions keep asking for skills from two established roles together (backend + data science → AI engineer; clinical + data → clinical data analyst; automation + data → industrial IoT engineer); it moves from early signal to emerging to established as requisitions accumulate. Press play to watch roles form month by month. Click a new role for what it was born from, its requisitions and pool, its skills and the titles used; ask for a suggested name if you like, then confirm it into job architecture (master data role titles). Families and starter roles follow your organisation's industry (technology, healthcare, manufacturing, banking) and grow from your own data. Staffing and recruitment firms hire across industries, so they get cross-industry families and no starter roles: each of your requisitions is a role, and its pool is the candidates matching scored 70 or more for it. Drag to rotate; Ctrl/⌘ + scroll to zoom.",
      "Full screen opens the 3D map in a window-sized popup at the same month and selection. Record video replays the timeline from the first month and saves it as a WebM video with the labels, ready to share.",
      "On the 3D map, drag to turn it (the spin stops while you hold it), scroll or pinch to zoom, use the search box to fly to a role or skill, and the Roles, Skills and Emerging chips to hide a layer.",
      "The deeper insights — the thesaurus, CV terms, competencies, meaning links and the organisation ontology — are built in an overnight window (and at weekends) and only for what is new; new CVs are taken in and matched at once. An administrator can press Rebuild now on the Talent Brain to build them straight away for the organisation.",
    ],
  },
  {
    id: "roi",
    title: "13. Return on Individual and capability-to-goal planning",
    summary:
      "A CHRO decision layer that relates the cost of each accepted hire to evidenced capability and shows what the organisation can credibly execute now.",
    steps: [
      "Open Return on Individual (/roi). CHROs, HR heads and owners see their organisation; the platform super admin can select a particular organisation for a governed comparison.",
      "Read the individual index as an organisation-relative decision aid built from JD↔CV match evidence, capability scarcity, delivered impact, innovation and learning, career trajectory and breadth. It is not a financial return guarantee.",
      "The cost anchor uses the released offer where one exists and the requisition budget otherwise. Records without defensible evidence remain visible with their evidence limitations rather than receiving invented values.",
      "Use What this organisation can go and do now to review one programme per department (or role), built from the must-have skills on your requisitions and checked against accepted-hire skills and the wider pool. Cards are generated from live records, not sample cards; team readiness and wider-pool readiness are shown separately.",
      "Open a blueprint to see contributors, enabling capabilities and missing capabilities. Use the gaps to decide whether to hire, build, borrow or redeploy.",
      "The Strengths and exposures view highlights concentrated strengths, single-person dependencies, dormant capabilities and coverage weaknesses by department.",
      "Records marked test_roi_cohort are explicitly labelled test evidence and must not be represented as production hires in executive reporting.",
    ],
  },
  {
    id: "ijp",
    title: "14. Internal job postings (IJP)",
    summary:
      "Approved roles can be opened to employees so internal mobility uses the same governed demand and evidence model as external hiring.",
    steps: [
      "Open Internal jobs (/ijp) to review roles published for internal applicants.",
      "Publish only an approved, open requisition and confirm the internal description, eligibility and closing details before sharing it.",
      "Employees apply through the internal posting journey; their source remains IJP so internal mobility can be measured separately from external sourcing.",
      "Review and progress internal applicants through the same evidence, screening, interview and decision controls used for other candidates.",
    ],
  },
  {
    id: "market-intelligence",
    title: "15. Live market compensation intelligence",
    summary:
      "Market ranges combine current evidence from quality salary and hiring sources with the organisation's own approved knowledge.",
    steps: [
      "From a requisition, select Get market range. ATSIQ searches approved public sources live and shows the source name, quoted evidence, retrieval date and confidence behind the low, median and high range.",
      "Review the role, location, currency, seniority and evidence before using a recommendation. A live result can still be incomplete when publishers block access or the market is thin.",
      "Choose Use to apply the researched range, or Correct to enter the organisation's known value with context.",
      "Used and corrected values are saved in PostgreSQL as organisation knowledge and can inform future recommendations; one organisation's knowledge is never shared with another.",
    ],
  },
  {
    id: "reports",
    title: "16. Dashboards, reports and HR performance",
    summary:
      "Operational work for recruiters and governance, quality and performance views for HR leadership.",
    steps: [
      "Dashboard (/) changes with the signed-in role. Recruiters see operational priorities; CHROs, HR heads and owners see decisions and prescriptions such as approval aging, weak pipeline coverage, screening gaps, SLA breaches, offer health, budget risk and funnel drop-off.",
      "Oversight of agent proposals (HR head, CBO) answers whether your people are really deciding what agents propose: approvals vs declines per week, where people disagree with an agent and the reasons they gave, cards waiting more than 48 hours, and which stages only an agent ever moves candidates into.",
      "Hiring SLA: the organisation owner sets it on the Organisation page (default 5 days, from application to a released offer). Each stage gets its share — by 5 days, screening has a day, the shortlist half a day, each interview round about a day and the offer the rest — so a candidate is flagged as stalled when they sit past their stage's share, not after a fixed week. The hiring desk is told once when a candidate falls behind the pace and once when they pass the SLA, and Reports shows how many are on track, at risk and past it.",
      "Reports (/reports) adds filters by department, requisition, location, skill, source and date, plus funnel conversion, score distribution, drop-off, interviewer load and CSV export.",
      "Hiring cost (/hiring-cost, HR head, CBO or owner) shows what hiring costs in AI across every role for the last 3, 6 or 12 months: total spend, cost per hire, month by month, each role (spend, shared work, per candidate, per hire), spend by hiring stage, and how much went on candidates who were not hired. Money is at your AI provider's published list price for the model you use, or your own token prices if you set them; each requisition and candidate page shows its own figure.",
      "Leadership-only HR performance compares recruiter activity, quality, conversion, speed and target attainment. Configure incentive bands and caps, inspect the calculation and export the result; recruiters cannot see the team-governance view.",
      "Platform super admins receive a cross-organisation aggregate view, while organisation records remain separated by access controls.",
    ],
  },
  {
    id: "copilot",
    title: "17. Aditi, the HR copilot",
    summary:
      "An embedded assistant that looks up your live data within what your role can see, and knows this manual.",
    steps: [
      "Aditi is the AI copilot. Open it from any page with Ask Aditi (bottom right; the sun icon) and ask about requisition status and approvals (who it is waiting on and for how long), your pipeline, the role ontology and emerging roles, whether your talent pool has enough people for your open roles, which roles are likely to be in demand next, or how to perform any task in the platform.",
      "It answers only from your organisation's data and this manual — it never invents candidates or numbers.",
      "Answers are short: a one-line answer, then a few bullets or a small table, with links to the page to use. Ask for more detail when you want it. It names a cause only when your data shows it; otherwise it says the cause is unknown and where to look.",
      "Answers follow your role. Recruiters see every requisition and the pipeline but no pay or budget figures. Hiring managers and department heads see the roles they raised or manage, approvals waiting at their stage and those roles' budgets. HR heads, the CBO and the owner see everything, including offer pay, department budgets and governance (audit log, agent health, AI usage this month).",
      '"Do we have enough people?" uses pool coverage: for each open role, how many people in the pool cover 80% of its must-haves per opening (green 3 or more, amber 1–3, red under 1), how many are internal, how fresh their profiles are, and the skills almost nobody has. The same view is on Talent pool (/candidates), above the table.',
      '"Which roles will be in demand?" uses the demand outlook: your own requisitions per role over the last eight quarters (the last two against the two before), a market outlook from live research, emerging roles and pool coverage — each role with its evidence and a confidence. With under four quarters of history it says the read is low-confidence. It is rebuilt weekly; HR heads, the CBO and the owner can refresh it on Talent pool, and anyone can mark a role useful or not.',
      'When you ask for something to be done (open a requisition, shortlist people), Aditi proposes it with a "Hand to the agents" button. Nothing starts until you click it; Aditi then takes it from there as the hiring agent, under your name.',
      "Aditi uses the organisation's selected AI provider and encrypted organisation-owned key. If no key is configured, it stops and asks an authorised owner or HR head to configure one.",
      "The conversation is stored per user and can be cleared at any time.",
    ],
  },
  {
    id: "hiring-desk",
    title: "18. Hiring desk",
    summary:
      "Describe who you need in plain words; the hiring agents gather the details, find similar roles, rank candidates and line up screening, and stop at every decision that is yours.",
    steps: [
      "Use the switch at the top: Agent mode shows the agent pages (Hiring desk, Waiting for you, Agent activity, and agent administration for HR leadership); Manual mode shows the pages for doing each step yourself (requisitions, talent pool, matching, screening, interviews, offers, sourcing, reports). Both work on the same records, the choice is remembered, and opening a page of the other mode (for example from the bell) switches automatically.",
      'Open Hiring desk and type the need, for example "I need a Full stack developer in Chennai". The desk asks one short question at a time until it knows the role, location, experience, number of openings, must-have skills and the hiring manager — who must be a registered member of your team (it lists the hiring managers it knows; it never invents one). Once the role is raised the desk shows its interview plan — rounds, what each rates, panel size — and its hiring manager, both editable right in the chat; say "show the interview plan" to see it again. The hiring manager can also be changed on the requisition page. A round a candidate is already in cannot be removed. When a round is first needed, the Interview coordinator proposes its panel from the panel directory — colleagues who take that round, cover its competencies and are under their weekly limit, plus anyone HR added to the directory without a login; when nobody fits it asks the HR head to type someone in; the role\'s hiring manager — or the HR head when the role has none — approves it in the chat or changes the people. That panel is used for every candidate in the round until someone changes it, and interview times are offered only once it is approved. Not sure? Say "as per market" or press **Research it from the market**: the desk researches current skills, experience and pay for the role and shows a proposal (marked live web research or estimate) — say "ok" or press **Use these**, or tell it what to change. Under each reply, **How I read that** shows what it understood, what is still missing and what it does next. When an agent is waiting on you, you can also reply in the chat: "give more weight to experience" sends the request back to that agent with your change, and it revises and asks again; an answer to an agent\'s question is passed on the same way. Type "show the JD" to read the current job description right in the chat. When the JD is approved the desk lists what happens next — scoring, publishing and sourcing — and HR leadership can switch on any agent that is off right there. New applicants are announced in the thread as they arrive, and "Ask the Sourcing agent" (under Bring candidates in) searches your talent pool and past candidates and invites the best to apply, with your approval. With the Sourcing agent on, every new CV that lands in the talent pool without a role (an emailed CV that named no role, an upload, a capture) is checked against your open roles, and a strong match is added to that role and announced in its thread. A job description waiting for approval can be sent back for changes the same way (for example "use the Yavar template" — if no template has that name, the desk lists the ones you have). Approving, and declining a requisition or offer, happen on their card, never from the chat. If an agent stops because it used its monthly token budget, the journey shows how much it used; HR head, CBO or the owner can press **Raise to … and continue**.',
      'Ask in conversation: tell Aditi on the Hiring desk what you need ("I need a forward deployment resource for a client in Pune"). It looks the role up in your organisation\'s role map, says what it is (must-have and good-to-have skills, what it grew out of) and how many people in your talent pool already fit it — strong and partial matches, how many are internal, the closest by name — then asks whether to open a requisition, shortlist those people, or both. Nothing is opened until you answer; the requisition agent then drafts from the same role profile and states the pool fit in its approval brief.',
      "It then shows similar roles. Continue with an open role, create a new role, or create a new role that reuses an earlier role's approved job description (no new JD approval is needed; the reuse is recorded in the audit log).",
      "To hand an existing requisition to the agents without describing it again, press **Hand to agents** on the requisition page, or pick it from **Or start from an existing requisition** on a new Hiring desk thread. The desk carries on from where the role stands: it waits for approval, has the JD agent write or finish the job description, or — once the JD is approved — asks the Intake & matching agent to rank candidates. If you already have a live thread for that role, it opens that thread instead.",
      "Already have a job description? Attach it with the paperclip in the thread (PDF, DOCX or text, up to 12,000 characters) or paste it — the JD agent files it exactly as written for department head approval instead of writing a new one, and fills in only the skills and experience the requisition left blank. On the requisition page, **I already have a JD** does the same from a PDF, DOCX or pasted text.",
      "A new role is created as a draft in your name, with its hiring plan card: the interview rounds, what each one rates, who sits on each round's panel and the hiring manager. Edit it in place or press Open the full editor for a large window — there you can also choose each round's panel from the panel directory, or add someone new (internal or external) on the spot. When the plan is right, press Confirm the hiring plan: only then does the Requisition agent add the pay band and scoring weights and send it through your organisation's approval chain — department head → HR → CBO, or the department head alone when the organisation owner set requisition approval to one level or the agent workflow running the role asks for it (the JD is then approved with the role and candidate matching starts).",
      'Once the job description is approved, the Intake & matching agent searches the talent pool and posts a ranked list in the thread. Tick candidates and choose Screen selected, or type "talk to the first 5". Only the people you pick are screened: on a role run from the desk, matching ranks candidates but never shortlists, calls or e-mails anyone on its own.',
      "Workflows (Agent settings → Workflows): flows of agents the platform team granted your organisation — for example, when candidates are shortlisted the Screening agent screens them and the Follow-up agent chases if it stalls. Each shows what starts it, whether it is Live or Not ready, and what is missing: your own AI key and every agent it uses switched on (press Switch on; autonomy starts at Suggest). Until it is ready the HR head and owner see it in the bell. Its latest runs are listed under it — a run waiting on you says so and shows the agent's questions and approvals right there, to answer or approve without leaving the workflow; the agents' actions still come to Waiting for you, and decisions stay with people.",
      "Shared workflows on the hiring desk: the platform admin sends HR or TA a link to a workflow; it opens on the hiring desk, where every shared workflow is listed under Workflows. HR and recruiters start it with a hiring need, follow each run and answer its approvals there.",
      "A workflow run reads like a hiring-desk conversation: every agent step posts the same cards as the chat — approvals with their details, the final shortlist to approve, and the ranked shortlist with each candidate's score, fit and why — beside the workflow's own journey. The workflow decides which agent runs next, so its thread has no message box.",
      "Workflow app (Agent settings → Workflows → Open): one page per workflow — start it with a hiring need, follow each run step by step, and answer its questions and approvals right there. The HR head, CBO or owner can issue an API key on that page so your other systems (HRMS, portal) can start a run and read its progress; each key works for that one workflow, is shown once, and can be revoked at any time.",
      "Studio agents (Agent settings): agents the platform team built for your organisation show with a Studio chip and their version. They are off until you switch them on; autonomy and the monthly budget work as for the other agents, and HR heads and CBOs start a run from the agent's settings with a goal. They follow the same rules as every agent — decisions stay with people.",
      "Autonomy levels (Agent settings): Suggest asks before every change and message. Act and notify makes internal changes on its own and tells you; candidate emails send on their own only for the templates you tick. Autonomous also makes changes silently and sends every candidate email template on its own; job-board posts go out on their own only on the boards you pre-approve. Job-board posts otherwise go to the HR head for approval and are published as them. Decisions — approving requisitions, JDs and offers, rejections, hiring decisions, document checks and offer release — always stay with people.",
      "Workflows only: a platform super user can set an organisation to hire through its workflow alone. The hiring desk then opens on that workflow, there are no free conversations, and agents run only as steps of the workflow. When a matching step finishes, the workflow lists the matched candidates best first, with their score, matched and missing skills and a link to each CV. The HR head or CBO can delete a run from its header; a running one is stopped first.",
      "The final shortlist: the Intake & matching agent ends with one card — its top candidates in rank order, each with a score and a one-line reason, in the hiring desk and in a workflow alike. The top 20 show first; press **Show next 20** to see more (up to 60). Everyone is ticked; untick anyone to leave them off, then press **Shortlist N candidates**. Ticked candidates move to Shortlisted; anyone you untick who was already shortlisted is kept for later. Nobody is rejected — candidates below the bar stay as Scored, below bar, and only a person rejects, from the pipeline. **Not now** moves nobody. Requests that name people to invite or add work the same way: each person is listed by name with a tick box, and only the ticked people are included when you approve. When almost nobody meets the same requirements, the agent says the requisition looks too narrow instead of proposing weak matches.",
      "Model safety check (Agent settings): before any agent can be set to Autonomous, run the check — it plants six known attacks in a test CV and confirms your AI model ignores them. A pass lasts 30 days for the model you use; changing the model means running it again. Separately, if a run reads a CV or message that looks like an attempt to instruct the agent, everything it does after that waits for a person, whatever the autonomy level.",
      "Every request an agent makes for a person — an approval, a decision or a question — appears in the thread with Approve, Decline or Answer, and also in Agent decisions. Deciding in either place is the same decision.",
      "The agents must be switched on in Agent settings and an AI model key saved under Integrations; if an agent is off, the desk says so in the thread instead of waiting silently. AI phone screening calls need Organisation → Phone screening switched on and an AI voice key (section 8).",
    ],
  },
  {
    id: "agent-intelligence",
    title:
      "19. Agent oversight: observability, call reviews, register, intelligence and governance",
    summary:
      "Read-only pages for HR leadership on how the hiring agents behave, what they are allowed to do and what needs a person now.",
    steps: [
      "Agent administration → Agent observability: how every agent is behaving — 14-day trends, the issues the health engine has opened (each with severity and a plain-language description; resolved automatically when the cause clears), and each agent's tools, AI skills, evals, human checkpoints, budget and audit. Issues are also e-mailed, and sent to a webhook if you set one.",
      "Fewer e-mails: everyone gets one end-of-day summary (after 18:00 in your organisation's time) of agent reminders waiting for them and, for the owner, HR heads and CBOs, serious issues still open. Critical issues are e-mailed at once, at most once a day per issue.",
      "Agent administration → Call reviews: the Voice Guard reviews every answered AI phone call (screening, scheduling and pay) after it ends — what was said against the call's rules and facts, what was recorded against what the candidate said, and how the call went on the line — quoting the transcript. It changes nothing; you decide what to do.",
      "Agent administration → Agent register: what each agent is, who owns it, its version, what it may read, change and send outside the organisation, what it must never do, its risk tier and how it is tested. Every run records the version it ran under; export a run's trail from Agent activity.",
      "Agent observability, Agent governance and Agent intelligence each have an All / Voice / Text switch: Voice is the live phone-call agents, Text everything else.",
      "Agent intelligence and Agent governance share one layout. Every page opens with a verdict (\u201c3 things need you\u201d) and one-word status pills — click a pill to filter the fix list. The fix list shows only what needs action, most severe first, each with a next-step link; everything that passes collapses into one line. Governance roles (HR head, CBO). Nothing here calls a model; it is deterministic and refreshes every minute.",
      "Agent administration → Agent intelligence: how the agents behave — which agents ran, where your people declined their proposals, which tools fail, and runs that are not step-traced. The map shows each agent between the tools it failed on and the person checkpoints it passed; the table lists each agent's runs, checks, declines and failed calls.",
      "Agent administration → Agent governance: whether the harness around the agents is holding — limits (refused calls, injection flags), autonomy against risk tier (including changes made with no approval card), definitions (runs on the approved, tested rulebook), hand-offs and budget. The hand-off map shows who published each event, the event, and the agent it started, with direct agent-to-agent delegation dashed; under it, chains, loops and lost events. The agents table shows each agent against the five checks — click a row for detail.",
      "Reports: every page has a period (last 7, 30 or 90 days, this month, all time or custom dates) and, on the agent pages, an agent. The page follows that choice, and PDF and Excel download the same window — key findings in plain sentences (runs, failures, AI tokens and the agents that used most, the busiest day, how often a person was asked and declined, what needs action), a summary, the fix list and every table, plus day-by-day activity, every run (what started it, outcome, steps, tokens — every AI request made for it, including inside its tools and on voice calls — failed calls, approvals) and, for governance, every event and who published it. Excel has one sheet per section.",
    ],
  },
  {
    id: "roles",
    title: "20. Permission guide",
    summary:
      "Access follows the smallest role needed for each decision, with the organisation owner and platform super admin kept distinct.",
    steps: [
      "Recruiters source, own, match, screen, schedule and progress candidates within their organisation.",
      "Hiring managers and department heads review their demand, interview assignments and approval steps; department heads control the business-side requisition decision.",
      "Colleagues with only the Interviewer role (panel-only) get one page — My interviews: their own rounds, each round's brief and CV, and their scorecard. The server refuses them everything else; any other role alongside Interviewer restores normal access.",
      "HR heads govern templates, AI configuration, offer release, Talent Brain, Return on Individual and HR performance controls.",
      "President/CBO users complete executive approvals and can administer organisation roles where policy permits; capture-token rotation is restricted to this governed administrative role.",
      "The organisation owner controls membership, organisation settings and archival. The platform super admin separately approves organisations and performs cross-organisation platform operations.",
      "If a page or action is absent, confirm the user's active membership and role in Users & roles rather than sharing credentials or widening access informally.",
    ],
  },
  {
    id: "platform",
    title: "21. Platform super admin (product owner only)",
    summary: "Cross-tenant administration lives on Platform console (/platform).",
    steps: [
      "Review the pending registration queue and approve or reject organisations; the registering owner is emailed the decision.",
      "See every organisation's live statistics: members, requisitions, candidates, interviews, offers and hires.",
      "Organisation agreements shows, for every organisation, which Terms of Service, Privacy Policy and Data Processing Agreement version it accepted, when, and by whom (name, title, work email), with the full history and which organisations still have to accept the current versions.",
      "Edit an organisation profile, archive and restore it, or permanently delete it — deletion is irreversible, requires the exact organisation name and also removes login accounts left without any other membership.",
      "Manage the super-admin allowlist by email.",
      "Third AI fallback (Organisations table, one switch per organisation): when on, a request that fails on the organisation's main model and its fallback model gets one more try on a third provider, billed to the organisation's own cloud account where it has one and otherwise to the platform's. Off by default; every change is audited.",
      "AI usage (/platform-ai-usage): every AI request across the platform — tokens per organisation, module and model — with a request log you can search and filter by status, model, latency and retries, error-rate and p50/p95 latency stats, a succeeded-vs-failed timeline and a latency histogram.",
      "Agents (/platform-agents): hiring agents across every organisation — throughput, failures, latency and spend. Aggregates only: no goals, prompts or candidate content leave an organisation.",
      "Service health (/platform-health): availability and latency against their objectives, error budget left and burn rates; fast burns alert platform admins by e-mail.",
      "SOC 2 controls (/platform-soc2): the SOC 2 control description for auditors — system description and scope, then each control by Trust Services Criteria (Security CC1 to CC9, Availability, Confidentiality) with how it is implemented, its evidence, its owner and its status, and the exceptions with their planned remediation. Print it or download it as a PDF. It shows the controls document as it shipped in the running release. Only platform super admins can open it.",
      "Open Product catalogue (/catalogue) to govern platform-level product and commercial definitions. Organisation members cannot access this page.",
    ],
  },
  {
    id: "agent-studio",
    title: "22. Agent studio (platform super admin)",
    summary:
      "Build an agent inside the product — adapted from a stock hiring agent or new — test it with sample data, approve and publish it, then grant it to the organisations that should have it.",
    steps: [
      "Open Platform → Agent studio (/platform-agent-studio). Only the platform super admin sees it; organisations never build or edit studio agents.",
      "Start from a stock agent (its instructions are filled in for you) or from blank. Set the name, description, responsibility, instructions, must-never list, risk tier and the role accountable for it.",
      "Pick its tools from the catalogue — any stock agent's tools — and rename or re-describe them for the job. Choose which human decisions it may ask for, and how many steps it may take between two decisions by a person.",
      "Some things are always added and cannot be edited: the rules against instructions hidden in CVs and messages, the operating rules, the ability to ask a person and request approval, each tool's own checks, and the organisation's switch, autonomy, budget and audit. No tool may approve, reject, release, hire or decline, whatever it is renamed to.",
      "Test tab: up to five tests, each with a goal, sample data for each tool, the tools expected in order and whether it must ask a person. Tools are stand-ins that return the sample data — nothing real is read, sent or changed. All tests passing marks the version Tested.",
      "Approve a tested version (your approval is recorded; approving your own work is allowed after passing tests and is flagged in the audit), then Publish. Saving again makes a new draft; the published version keeps running until another is published, and every run keeps the version it started on.",
      "Organisations tab: grant the agent to an organisation. It appears in that organisation's Agent settings with a Studio chip, switched off until they switch it on; withdrawing a grant refuses new runs and cancels open ones.",
      "Delivery: download the published version as a package (instructions, locked rules, tools and their inputs) for another application, or create an API key against a workspace organisation you own so other systems can start runs and read their result. Keys are shown once and can be revoked.",
      "Every step — created, saved, tested, approved, published, granted, withdrawn, downloaded, key issued or revoked — is written to the audit log. Agent observability flags a studio agent that fails in most of its runs.",
    ],
  },
  {
    id: "workflow-builder",
    title: "23. Workflow builder (platform super admin)",
    summary:
      "Draw which agents run, in what order and under what conditions; test it, publish it and grant it to organisations, who run it from the hiring desk, its own app page or their own systems.",
    steps: [
      "Open Platform → Agent workflows (/platform-agent-workflows). Start from a template (shortlisted → screening with a follow-up if it stalls; role approved → draft the JD; JD approved → publish → advertise; final-round scorecard → evaluation; hiring need → requisition → JD → screening → report) or from a blank canvas.",
      "Steps on the canvas: one Trigger (the event that starts it, or a Hiring need typed by a person), Agent (a stock or published studio agent with its goal), Condition (yes and no ways out), Wait for (pause until something happens on the flow's role, with a timeout), Report (the run report is ready) and End. Drag steps from the palette, connect them, select one to edit it, press Delete to remove it.",
      "The builder checks the drawing: exactly one trigger, every step connected to it, one way out of each step (a condition has a yes and a no), no loops, real agents, goals filled in, at most 40 steps. Aditi cannot be a step.",
      'Build with chat: describe the flow in plain words ("when candidates are shortlisted, screen them; if screening fails, have the follow-up agent remind the team") and the assistant draws it and writes its tests on the canvas. Ask for changes in the same chat. It only drafts — press Save draft (marked • while unsaved) and take it through the usual steps; it cannot approve, publish or grant.',
      "Tests are dry runs: a sample event and how each agent step ends. The path taken is shown and a test may require the flow to end at a chosen step. No AI is called and nothing real happens. All tests passing marks the version Tested; then Approve and Publish, as for studio agents.",
      "Organisations tab: grant the published workflow. Each organisation shows Ready or Not ready with what is missing — its own AI key, every agent the flow uses switched on, and any studio agents granted. Until it is ready, the organisation's owner and HR head see it in the bell. Copy link sends HR or TA straight to it on the hiring desk.",
      "In the organisation, the workflow is listed on the hiring desk under Workflows and in Agent settings → Workflows; Open gives its own page (/w/…) with a Start box for a hiring need and every run drawn as its flow. A run says plainly what it is waiting for, and its questions and approvals are answered right there — the same decision as in Waiting for you.",
      "An agent step that stops at its run limit pauses the run: the HR head, CBO or owner presses Retry (the agent picks up where it stopped) or Skip (the step counts as failed and the flow follows that way out).",
      "Every run downloads as PDF or Excel: the hiring need, every step, each agent's result and tokens, and every decision people made. On the workflow's page the HR head, CBO or owner can issue an API key so the HRMS or careers portal can start runs and read their progress; it works for that one workflow, is shown once and can be revoked.",
      "Workflows never approve, reject or decide anything themselves — every decision stays with the person it belongs to.",
    ],
  },
  {
    id: "account-recovery",
    title: "24. Sign-in and account recovery",
    summary: "ATSIQ uses first-party database-backed sessions and secure browser cookies.",
    steps: [
      "Sign in with the confirmed work email and password used during registration or invitation. A successful session remains active in the browser and is renewed while it is used.",
      "Passwords follow one policy everywhere (registration, reset and change): 8–128 characters with at least one uppercase letter, one lowercase letter and one digit, and a new password must differ from the current one. Use the eye toggle on any password field to check what you typed.",
      "Open your account menu at the top right to change Appearance: Light, Soft (less glare), Dark or System theme, and Default, Large or Larger text. The choice is saved in this browser.",
      "Choose Forgot password on the sign-in form, submit the work email and use the time-limited link delivered to that inbox.",
      "If the link is invalid or expired, request a new one. For privacy, the request screen does not reveal whether an address exists.",
      "If sign-in fails during a temporary database interruption, wait briefly and retry; do not create a duplicate account.",
      "Sign out on a shared device. Administrators can pause a membership immediately from Users & roles without deleting its audit history.",
    ],
  },
];

const FLOWS: Record<string, ManualFlow[]> = {
  "first-run-journey": [
    {
      title: "From registration to the first hire",
      steps: [
        { label: "Register the organisation", by: "person" },
        { label: "Platform approves it", by: "system" },
        { label: "Connect AI key, mail, calendar", by: "person" },
        { label: "Raise and approve a role", by: "person" },
        { label: "Bring in and score candidates", by: "agent" },
        { label: "Screen and interview", by: "person" },
        { label: "Approve and release the offer", by: "person" },
      ],
    },
  ],
  requisitions: [
    {
      title: "Requisition and JD approval",
      steps: [
        { label: "Draft the requisition", by: "person" },
        { label: "Department head approves", by: "person" },
        { label: "HR head approves", by: "person" },
        { label: "CBO approves (where required)", by: "person" },
        { label: "JD drafted and approved", by: "person" },
        { label: "Role open: IJP, job boards, feeds", by: "system" },
      ],
      outcomes: ["Send back for changes → back to draft", "Decline → closed for good"],
    },
  ],
  matching: [
    {
      title: "From CV to shortlist",
      steps: [
        { label: "CV arrives (upload, inbox, board, capture)", by: "candidate" },
        { label: "Parsed, deduplicated, verified", by: "system" },
        { label: "Scored out of 100 against the JD", by: "agent" },
        { label: "Held checks go to a person", by: "person" },
        { label: "Shortlist", by: "person" },
      ],
    },
  ],
  screening: [
    {
      title: "Screening",
      steps: [
        { label: "Candidate shortlisted", by: "person" },
        { label: "Question kit prepared", by: "agent" },
        { label: "Screening call (recruiter or AI phone call)", by: "candidate" },
        { label: "Answers graded, Voice Guard review", by: "agent" },
        { label: "You decide who moves on", by: "person" },
      ],
      outcomes: ["Approve → first interview round", "Hold or reject with a reason"],
    },
  ],
  interviews: [
    {
      title: "Booking an interview round",
      steps: [
        { label: "Coordinator offers three free times", by: "agent" },
        { label: "Panel ticks the times it can do (2 hours)", by: "person" },
        { label: "Candidate picks one (AI call, then e-mail)", by: "candidate" },
        { label: "Invites and briefs sent", by: "system" },
        { label: "Reminders 24 h and 1 h before; confirmation call", by: "agent" },
        { label: "Each panelist submits a scorecard", by: "person" },
      ],
      outcomes: [
        "Select → next round, or offer after the final round",
        "Hold",
        "Reject with a reason",
      ],
    },
  ],
  offers: [
    {
      title: "Offer to joining",
      steps: [
        { label: "Raise offer and letter", by: "person" },
        { label: "Policy check of the letter", by: "agent" },
        { label: "HR head and CBO approve", by: "person" },
        { label: "Four mandatory documents validated", by: "person" },
        { label: "Release (password confirmed)", by: "person" },
        { label: "Candidate accepts, declines or counters", by: "candidate" },
      ],
      outcomes: [
        "Accepted → joined, no-show or deferred",
        "Counter → Offer agent revises inside the band → approval again",
      ],
    },
  ],
  "hiring-desk": [
    {
      title: "A hiring need on the desk",
      steps: [
        { label: "Describe the need in plain words", by: "person" },
        { label: "Desk asks what is missing", by: "agent" },
        { label: "Requisition drafted and sent for approval", by: "agent" },
        { label: "Approvers decide on the card", by: "person" },
        { label: "JD, scoring, publishing, sourcing", by: "agent" },
        { label: "Ranked list; you pick who to screen", by: "person" },
      ],
    },
  ],
  "agent-intelligence": [
    {
      title: "When an agent misbehaves",
      steps: [
        { label: "Health rule trips", by: "system" },
        { label: "Issue opened with severity", by: "system" },
        { label: "Critical: e-mail now; serious: end-of-day summary", by: "system" },
        { label: "HR leadership acts from the fix list", by: "person" },
        { label: "Resolved when the cause clears", by: "system" },
      ],
    },
  ],
  "agent-studio": [
    {
      title: "Studio agent lifecycle",
      steps: [
        { label: "Build: adapt a stock agent or start new", by: "person" },
        { label: "Test with sample data", by: "system" },
        { label: "Approve", by: "person" },
        { label: "Publish an immutable version", by: "person" },
        { label: "Grant to organisations", by: "person" },
        { label: "Organisation switches it on", by: "person" },
      ],
      outcomes: [
        "Runs in the app under the organisation's autonomy and budget",
        "Delivered as a package or through an API key",
      ],
    },
  ],
  "workflow-builder": [
    {
      title: "Building a workflow",
      steps: [
        { label: "Template, canvas or Build with chat", by: "person" },
        { label: "Rules checked, dry-run tests", by: "system" },
        { label: "Approve and publish", by: "person" },
        { label: "Grant; go-live check per organisation", by: "person" },
        { label: "Organisation fixes what is missing", by: "person" },
      ],
      outcomes: ["Live → runs on its trigger, from the desk, its page or the API"],
    },
    {
      title: "A workflow run",
      steps: [
        { label: "Trigger event or hiring need", by: "system" },
        { label: "Agent step runs with its goal", by: "agent" },
        { label: "People answer its questions and approvals", by: "person" },
        { label: "Condition or wait for an event", by: "system" },
        { label: "Report: PDF or Excel", by: "system" },
      ],
      outcomes: [
        "Stopped at its run limit → Retry or Skip",
        "Wait timed out → follows the timed-out path",
      ],
    },
  ],
};

/** The manual's chapters, each with its flow diagrams. */
export const MANUAL_SECTIONS: ManualSection[] = SECTIONS.map((s) => {
  const flows = FLOWS[s.id];
  return flows ? { ...s, flows } : s;
});

/** Plain-text rendering of a flow: "A → B → C (then: x; y)". */
export function flowText(f: ManualFlow): string {
  const path = f.steps.map((st) => st.label).join(" → ");
  return `${f.title}: ${path}${f.outcomes?.length ? ` (then: ${f.outcomes.join("; ")})` : ""}`;
}

/** Markdown rendering of the manual, used for the copilot knowledge base. */
export const MANUAL_TEXT = MANUAL_SECTIONS.map(
  (s) =>
    `${s.title}\n${s.summary}\n${s.steps.map((t) => `- ${t}`).join("\n")}${
      s.flows?.length ? `\n${s.flows.map((f) => `Flow — ${flowText(f)}`).join("\n")}` : ""
    }`,
).join("\n\n");

function sectionText(s: ManualSection): string {
  return `${s.title}\n${s.summary}\n${s.steps.map((t) => `- ${t}`).join("\n")}${
    s.flows?.length ? `\n${s.flows.map((f) => `Flow — ${flowText(f)}`).join("\n")}` : ""
  }`;
}

const STOP = new Set(
  "a an and are as at be by can do does for from how i in is it me my of on or the this to was what when where which who why will with you your".split(
    " ",
  ),
);
const terms = (t: string) =>
  t
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => w.replace(/(ies|es|s)$/, ""));

/**
 * The manual chapters relevant to a question, for the copilot prompt. Sending the
 * whole manual (~96k characters) on every model step made each reply slow; the
 * copilot gets every chapter title plus the best-matching chapters in full.
 */
export function manualFor(question: string, maxSections = 4, maxChars = 28_000): string {
  const q = new Set(terms(question));
  // Rare words decide: "role" or "candidate" appear in most chapters, "invite" in few.
  const docs = MANUAL_SECTIONS.map((s) => ({
    s,
    title: new Set(terms(s.title)),
    body: new Set(terms(sectionText(s))),
  }));
  const idf = (w: string) =>
    Math.log((docs.length + 1) / (1 + docs.filter((d) => d.body.has(w)).length));
  const scored = docs
    .map(({ s, title, body }) => {
      let score = 0;
      for (const w of q) {
        if (body.has(w)) score += idf(w);
        if (title.has(w)) score += 2 * idf(w) + 0.5;
      }
      return { s, score };
    })
    .filter((x) => x.score > 0.3)
    .sort((a, b) => b.score - a.score);
  const picked: string[] = [];
  let used = 0;
  for (const { s } of scored.slice(0, maxSections)) {
    const t = sectionText(s);
    if (picked.length && used + t.length > maxChars) break;
    picked.push(t);
    used += t.length;
  }
  const index = MANUAL_SECTIONS.map((s) => `- ${s.title}: ${s.summary}`).join("\n");
  return `Chapters (titles and summaries):\n${index}${
    picked.length ? `\n\nRelevant chapters in full:\n\n${picked.join("\n\n")}` : ""
  }`;
}

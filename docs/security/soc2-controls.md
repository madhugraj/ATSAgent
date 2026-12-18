---
system: Scout by Yavar AI
service_organisation: Yavar AI
document: SOC 2 Control Description
version: 1.0
last_reviewed: 2026-12-16
next_review: 2027-03-16
classification: Confidential. For Yavar AI and its auditors.
criteria: Security (Common Criteria CC1 to CC9), Availability (A1), Confidentiality (C1)
---

# SOC 2 Control Description

## System description

Scout by Yavar AI is a multi-tenant, software-as-a-service recruiting platform. Customer
organisations use it to raise and approve job requisitions, receive and screen candidates, run
interviews, negotiate and release offers, and prepare new joiners. Hiring agents and AI screening
assist recruiters; decisions that affect a candidate are always taken by a person.

The platform is a web application with supporting background workers, running on Google Cloud
(Google Kubernetes Engine) with a PostgreSQL database and private object storage. Customer users
sign in to the web application over HTTPS. Each customer organisation is a separate tenant, and
every organisation's data is held in the same database, separated by organisation.

## Scope and boundaries

In scope: the production Scout web application and its background workers, the production
database and file storage, the release pipeline that builds and deploys the application, and the
platform console used by Yavar AI's platform administrators.

Out of scope, and relied on as subservice organisations or customer responsibilities:

- Google Cloud, for data centre, hardware, network and managed disk encryption (carve-out).
- AI model providers. Each customer organisation supplies its own AI provider account and key,
  so AI processing runs under the customer's own agreement with that provider.
- Email, calendar, meeting and job-board services that a customer connects with its own
  credentials.
- Customer responsibilities: managing their own users and roles, the security of their users'
  passwords and devices, and the accuracy of the data they enter.

## Status definitions

- **Implemented:** the control is designed and operating in production, and evidence of it exists.
- **Partially implemented:** part of the control operates in production; the gap is described in
  the control and listed under Exceptions and remediation.
- **Planned:** the control is not yet in place; the planned remediation is listed under Exceptions
  and remediation.

Where a control has no named owner, the owner is shown as not yet assigned. Naming a security
owner and control owners is itself an open item (CC1-01).

## CC1 Control environment

### CC1-01 Security governance and ownership

- **Criteria:** CC1.2, CC1.3
- **Control:** Management assigns a named security owner and named owners for each control, with
  defined responsibility for the security programme.
- **Implementation:** Security work is carried out by the platform engineering team. A named
  security owner and control owners have not yet been formally appointed.
- **Evidence:** None yet. Expected evidence: a written appointment and an owner for each control
  in this document.
- **Status:** Planned

### CC1-02 Personnel security

- **Criteria:** CC1.4, CC1.5
- **Control:** Personnel with access to production systems or customer data complete security
  awareness training on joining and annually, and are subject to background checks.
- **Implementation:** Not yet in place.
- **Evidence:** None yet. Expected evidence: training completion records and background check
  confirmations.
- **Status:** Planned

## CC2 Communication and information

### CC2-01 Secure development standards

- **Criteria:** CC2.1, CC2.2
- **Control:** Security requirements for the system are documented and communicated to everyone
  who changes it.
- **Implementation:** The repository's security policy sets out the secure-development baseline
  (authentication, authorisation, tenant separation, encryption, auditing, rate limiting and AI
  safety). The engineering guidance read by every contributor lists the same rules as invariants
  that must not regress, and several of them are enforced automatically (CC4-01).
- **Evidence:** Security policy and engineering guidance in the source repository, with their
  change history.
- **Status:** Implemented

### CC2-02 Vulnerability reporting

- **Criteria:** CC2.3
- **Control:** External parties can report suspected vulnerabilities through a published channel
  with defined response times.
- **Implementation:** The security policy publishes a reporting address and response targets:
  acknowledgement within 2 business days, triage within 5 business days, and a fix or mitigation
  for critical and high findings within 30 days.
- **Evidence:** Security policy. A log of reports received and their handling is not yet kept.
- **Status:** Partially implemented

### CC2-03 Customer commitments

- **Criteria:** CC2.3
- **Control:** Each customer organisation accepts the current Terms of Service, Privacy Policy and
  Data Processing Agreement before using the system, and accepts each new version.
- **Implementation:** An organisation cannot be created until a named signatory accepts the
  current versions. Each acceptance records the signatory's name, title, work email and time.
  When a version changes, the organisation owner must accept it before the workspace can be used.
- **Evidence:** Platform console, Organisation agreements view (every organisation's accepted
  versions and history); application audit log entries for each acceptance.
- **Owner:** Platform super admin
- **Status:** Implemented

## CC3 Risk assessment

### CC3-01 Risk assessment

- **Criteria:** CC3.1, CC3.2, CC3.4
- **Control:** Management performs and documents a risk assessment at least annually and when the
  system changes significantly, and tracks each risk to a response.
- **Implementation:** An application security review has been carried out and its findings
  remediated, and engineering keeps an internal register of open security gaps. A formal,
  management-approved risk assessment and risk register do not yet exist.
- **Evidence:** Application security review findings and their fixes; the internal security
  status register.
- **Status:** Partially implemented

### CC3-02 AI processing risks

- **Criteria:** CC3.2, CC3.3
- **Control:** Risks specific to AI processing, such as instructions hidden in candidate documents
  and unreviewed automated decisions, are identified and mitigated.
- **Implementation:** Untrusted text from CVs, job descriptions and email is isolated before it
  reaches an AI model, and model output is validated against a schema before use. Text hidden in
  documents is detected and the candidate is flagged; flagged candidates are never advanced
  automatically. Agents cannot approve, reject, release, hire or decline; they can only propose,
  and a person decides. Running an agent without per-step approval requires a passed safety test
  against the organisation's own model, valid for 30 days.
- **Evidence:** AI guardrails documentation; automated tests in the release pipeline; audit log
  entries for safety tests and for human decisions on agent proposals.
- **Status:** Implemented

## CC4 Monitoring activities

### CC4-01 Automated control checks on every change

- **Criteria:** CC4.1
- **Control:** Every proposed change is checked automatically against the security rules before
  it can be released.
- **Implementation:** The continuous integration pipeline runs type checks, lint, the full test
  suite, a dependency vulnerability audit and secret scanning on every change. It also fails a
  change that adds an organisation-data table without a database isolation policy, adds
  cross-organisation data access outside an approved list, or changes an AI agent's instructions
  or tools without recording a new version.
- **Evidence:** Continuous integration run history for each change.
- **Status:** Implemented

### CC4-02 Evaluation and follow-up of control deficiencies

- **Criteria:** CC4.1, CC4.2
- **Control:** Controls are evaluated periodically, and deficiencies are reported to management and
  tracked to resolution.
- **Implementation:** Engineering maintains an internal register of control gaps and updates it
  with each change that affects a control. There is no scheduled periodic evaluation, no
  independent evaluation and no formal reporting to management yet.
- **Evidence:** Internal security status register and its change history.
- **Status:** Partially implemented

## CC5 Control activities

### CC5-01 Security policies

- **Criteria:** CC5.2, CC5.3
- **Control:** Approved written policies cover access control, incident response, vendor
  management, data retention and disposal, and change management.
- **Implementation:** The secure-development baseline is documented (CC2-01). The listed policies
  are not yet written or approved.
- **Evidence:** None yet. Expected evidence: approved policy documents with review dates.
- **Status:** Planned

### CC5-02 Segregation of duties for sensitive business actions

- **Criteria:** CC5.1, CC5.2
- **Control:** High-impact actions in the system are limited to authorised roles, enforced on the
  server, and recorded.
- **Implementation:** Requisition and offer approvals follow role-based approval levels decided on
  the server; the client cannot supply approval status. Changes to the organisation profile need
  approval by a second person, unless no other approver exists. Releasing an offer and rejecting
  candidates in bulk require the user to re-enter their password (CC6-06).
- **Evidence:** Approval trail on each requisition and offer; application audit log.
- **Owner:** Organisation owner (for each customer's roles)
- **Status:** Implemented

## CC6 Logical and physical access controls

### CC6-01 User authentication

- **Criteria:** CC6.1
- **Control:** Users authenticate with individual credentials that meet a password policy, and
  sessions are protected.
- **Implementation:** Passwords must be 8 to 128 characters with upper case, lower case and a digit,
  enforced on the server at registration, reset and change. Passwords are stored as salted scrypt
  hashes. Sessions are held in the database and sent in Secure, HttpOnly cookies with a seven-day
  sliding lifetime. The system also supports shared pilot accounts whose password only the platform
  team can set; these are not individual credentials.
- **Evidence:** Security policy; authentication tests in the release pipeline; session records.
- **Status:** Partially implemented

### CC6-02 Multi-factor authentication

- **Criteria:** CC6.1
- **Control:** Users with access to customer data, and all platform administrators, sign in with a
  second factor.
- **Implementation:** Multi-factor authentication is not yet available.
- **Evidence:** None yet.
- **Status:** Planned

### CC6-03 Role-based authorisation

- **Criteria:** CC6.1, CC6.3
- **Control:** Access to functions and data is granted by role, checked on the server for every
  request.
- **Implementation:** Every server function requires a signed-in user and checks the user's
  organisation membership and role before running. Roles are stored on the membership and managed
  by the organisation's owner and administrators. Users who hold only the interviewer role see
  only their own interview rounds.
- **Evidence:** Users and roles page for each organisation; audit log entries for role changes;
  authorisation tests in the release pipeline.
- **Owner:** Organisation owner (for each customer's users)
- **Status:** Implemented

### CC6-04 Tenant separation in the application

- **Criteria:** CC6.1
- **Control:** A user can only read or change data belonging to their own organisation.
- **Implementation:** Every database query issued on behalf of a user is limited to that user's
  organisation, and every reference supplied by the browser is checked to belong to it. Public links
  (for example a candidate's offer page) are bound to the one organisation and record they were
  issued for.
- **Evidence:** Engineering guidance (invariants); tenant isolation tests and automated checks in
  the release pipeline (CC4-01).
- **Status:** Implemented

### CC6-05 Tenant separation enforced by the database

- **Criteria:** CC6.1
- **Control:** The database itself prevents one organisation's data being read or changed in the
  context of another, as a second line of defence behind CC6-04.
- **Implementation:** Row-level security policies are enabled on 144 of the database's 162 tables,
  including every table that holds organisation data, and the release pipeline fails any change
  that adds an organisation-data table without one. The application still connects to the database
  as the table owner, which these policies do not restrict, and the restricted database roles the
  application is designed to use have not yet been created. Until the application connects through
  the restricted role, tenant separation relies on the application control in CC6-04. Some
  scheduled background jobs still run across all organisations.
- **Evidence:** Database policy definitions; isolation tests in the release pipeline that prove the
  policies separate tenants for the restricted role; database role configuration.
- **Status:** Partially implemented

### CC6-06 Re-authentication for high-impact actions

- **Criteria:** CC6.1
- **Control:** Actions with a significant effect on candidates require the user to confirm their
  identity again.
- **Implementation:** Releasing an offer and rejecting candidates in bulk, directly or by approving
  an agent's proposal, require the password to have been re-entered in that session within the
  last 10 minutes. Five wrong passwords in 15 minutes lock the step.
- **Evidence:** Application audit log entries for each re-authentication and each failure.
- **Status:** Implemented

### CC6-07 Platform administrator access

- **Criteria:** CC6.2, CC6.3
- **Control:** Cross-organisation administration is limited to an approved list of platform
  administrators, and their actions are recorded.
- **Implementation:** Platform administration is limited to an allow-list of verified email
  addresses, checked on the server for every request and never taken from the browser. Approving,
  archiving or deleting organisations and changing the administrator list are recorded in the audit
  log.
- **Evidence:** Platform console administrator list; application audit log.
- **Owner:** Platform super admin
- **Status:** Implemented

### CC6-08 Infrastructure access review

- **Criteria:** CC6.2, CC6.3
- **Control:** Access to the production cloud project, cluster and database is granted on approval,
  reviewed quarterly, and removed promptly when no longer needed.
- **Implementation:** Not yet in place.
- **Evidence:** None yet. Expected evidence: quarterly access review records.
- **Status:** Planned

### CC6-09 Encryption in transit

- **Criteria:** CC6.1, CC6.7
- **Control:** Data is encrypted whenever it moves over a network.
- **Implementation:** All user traffic to the application uses HTTPS with a managed certificate.
  Connections from the application to the database inside the cluster are not yet encrypted; the
  database already offers TLS, and the application has not yet been configured to require it.
- **Evidence:** Load balancer certificate configuration; database connection encryption status.
- **Status:** Partially implemented

### CC6-10 Encryption at rest

- **Criteria:** CC6.1, CC6.7
- **Control:** Customer data, files and stored credentials are encrypted at rest.
- **Implementation:** Every stored file (CVs, candidate documents, screening recordings) is
  encrypted with AES-256-GCM before it reaches object storage, and bound to its storage location.
  Sensitive fields (text read from candidate documents, pay, experience and education) are
  encrypted field by field. Stored credentials for connected services are encrypted the same way.
  Each purpose uses its own key, derived from a master key held as a Kubernetes secret. Database
  disks use Google Cloud's default disk encryption. Completion of the one-time encryption of files
  stored before this control was introduced has not yet been confirmed, and a key rotation
  procedure is not yet documented.
- **Evidence:** Encryption tests in the release pipeline; storage objects; Google Cloud disk
  encryption settings.
- **Status:** Partially implemented

### CC6-11 Protection of public endpoints

- **Criteria:** CC6.6
- **Control:** Endpoints reachable without signing in are protected against abuse and cannot be
  used to reach internal systems.
- **Implementation:** Public pages, webhooks and all server function calls are rate-limited. Public
  links carry long random or signed tokens that open one record only. Requests the server makes to
  addresses supplied by users pass through a guard that refuses private and internal network
  addresses.
- **Evidence:** Rate limiter configuration and its tests; request-guard tests in the release
  pipeline.
- **Status:** Implemented

## CC7 System operations

### CC7-01 Vulnerability management

- **Criteria:** CC7.1
- **Control:** Vulnerabilities in the system's code and dependencies are identified and remediated.
- **Implementation:** Every change is checked for known high-severity dependency vulnerabilities
  and for committed secrets. Dependency updates are proposed automatically. Build steps and base
  images are pinned to exact versions. An application security review has been carried out and its
  findings fixed.
- **Evidence:** Continuous integration results; automated dependency update requests; security
  review findings and fixes.
- **Status:** Implemented

### CC7-02 Monitoring and alerting

- **Criteria:** CC7.2
- **Control:** The system is monitored for failures and abnormal behaviour, and alerts reach the
  people responsible.
- **Implementation:** Service level objectives for availability, latency and agent run success are
  measured continuously. When the error budget burns too fast, platform administrators are alerted
  by email and the alert is recorded. Request logs record identifiers, routes, status and timings
  only, never request content or candidate data.
- **Evidence:** Platform console, Service health view (objectives, error budget, alert history);
  alert notifications; audit log entries for alerts.
- **Owner:** Platform super admin
- **Status:** Implemented

### CC7-03 Audit logging of privileged actions

- **Criteria:** CC7.2
- **Control:** Security-relevant and privileged actions are recorded in an audit log.
- **Implementation:** The application records role grants, platform administration, credential
  changes, approvals, re-authentication, candidate merges and erasures, AI configuration changes and
  other privileged actions in an audit log, with the actor and time. Audit entries are kept when the
  records they describe are deleted, for example when an organisation is deleted.
- **Evidence:** Application audit log.
- **Status:** Implemented

### CC7-04 Database activity logging

- **Criteria:** CC7.2
- **Control:** Direct access to the production database is logged independently of the
  application.
- **Implementation:** Not yet in place.
- **Evidence:** None yet.
- **Status:** Planned

### CC7-05 Incident response

- **Criteria:** CC7.3, CC7.4, CC7.5
- **Control:** Security incidents are handled under a written plan that covers triage,
  containment, customer notification and lessons learned.
- **Implementation:** Monitoring and alerting are in place (CC7-02) and vulnerability reports have
  response targets (CC2-02). A written incident response plan has not yet been approved.
- **Evidence:** None yet. Expected evidence: approved plan and incident records.
- **Status:** Planned

## CC8 Change management

### CC8-01 Testing of changes before release

- **Criteria:** CC8.1
- **Control:** Every change is built and tested automatically before it can be released.
- **Implementation:** Each change is type-checked, linted and tested against a fresh database with
  every migration applied, and the production build is produced and checked before merge (CC4-01).
- **Evidence:** Continuous integration run history linked to each change.
- **Status:** Implemented

### CC8-02 Review, approval and deployment of changes

- **Criteria:** CC8.1
- **Control:** Changes are reviewed and approved by someone other than the author before they reach
  production, and each production release is recorded.
- **Implementation:** Changes are made through pull requests on a version-controlled repository.
  Independent review before merge is not enforced, and production releases are carried out by an
  engineer with the deployment tooling rather than by an approved release record. Release notes
  describe what each release contains. A written change management policy is planned (CC5-01).
- **Evidence:** Pull request history; release notes; deployment history in the cluster.
- **Status:** Partially implemented

### CC8-03 Infrastructure and database changes

- **Criteria:** CC8.1
- **Control:** Infrastructure and database structure are changed only through versioned,
  repeatable definitions.
- **Implementation:** The production deployment is defined as code in a versioned deployment chart.
  Database changes are versioned migration scripts, applied by a dedicated job that records each one
  it has applied.
- **Evidence:** Deployment chart and migration scripts in the repository; the database's migration
  record.
- **Status:** Implemented

## CC9 Risk mitigation

### CC9-01 Vendor and subservice organisation management

- **Criteria:** CC9.2
- **Control:** Vendors and subservice organisations that handle customer data are identified,
  assessed before use and reviewed periodically.
- **Implementation:** The subservice organisations are known (see Scope and boundaries). AI
  processing runs on each customer's own provider account rather than a shared Yavar AI account.
  There is no documented vendor assessment or periodic review yet.
- **Evidence:** Subservice list in this document; customer AI settings.
- **Status:** Partially implemented

## A1 Availability

### A1-01 Capacity and resilience

- **Criteria:** A1.1
- **Control:** The system is deployed to tolerate the loss of a single instance and to scale with
  demand.
- **Implementation:** The web application runs at least two instances, scales automatically with
  load, and has a disruption budget so maintenance does not take every instance down at once.
  Health checks restart instances that stop responding and keep traffic away from instances that
  are not ready. The deployment chart runs the database as a primary with a standby replica.
- **Evidence:** Deployment chart; cluster configuration.
- **Status:** Implemented

### A1-02 Availability objectives

- **Criteria:** A1.1, A1.2
- **Control:** Availability and performance objectives are defined and measured.
- **Implementation:** Objectives: 99 % of server requests succeed and 95 % complete within 2.5
  seconds, and 95 % of agent runs succeed, each over 30 days. Error budgets and burn rates are shown
  to platform administrators and alerted on (CC7-02).
- **Evidence:** Platform console, Service health view.
- **Owner:** Platform super admin
- **Status:** Implemented

### A1-03 Database backups

- **Criteria:** A1.2
- **Control:** The production database is backed up on a schedule, encrypted and stored outside the
  cluster.
- **Implementation:** Database backup configuration has not yet been verified: the backup resources
  are not defined in the deployment chart and have not been confirmed by a cloud administrator.
  Source code is backed up to separate cloud storage.
- **Evidence:** None yet for the database. Expected evidence: backup schedule and retention
  configuration, and backup job history.
- **Status:** Planned

### A1-04 Recovery testing

- **Criteria:** A1.3
- **Control:** Restoring from backup is tested at least annually and the result recorded.
- **Implementation:** Not yet in place.
- **Evidence:** None yet. Expected evidence: restore test records.
- **Status:** Planned

## C1 Confidentiality

### C1-01 Protection of confidential customer data

- **Criteria:** C1.1
- **Control:** Confidential information, including candidate personal data and documents, is
  protected from unauthorised access.
- **Implementation:** Candidate files are held in private storage and served only through
  authorised application paths, never as public links. Access within an organisation follows role,
  so pay and budget details are limited to the roles that need them. AI vendor and model names,
  and other internal configuration, are not exposed to customer users. Encryption at rest and in
  transit is described in CC6-09 and CC6-10.
- **Evidence:** Authorisation tests in the release pipeline; storage configuration.
- **Status:** Implemented

### C1-02 Disposal of confidential data

- **Criteria:** C1.2
- **Control:** Confidential information is disposed of on request and when no longer needed.
- **Implementation:** Erasing a candidate deletes their records and all of their stored files.
  Deleting an organisation removes its data. AI training records are deleted with the candidate or
  organisation and after their retention period. A written retention schedule covering all data is
  planned (CC5-01).
- **Evidence:** Erasure entries in the application audit log; erasure tests in the release
  pipeline.
- **Status:** Partially implemented

### C1-03 Production data outside production

- **Criteria:** C1.1, C1.2
- **Control:** Customer data is kept only in the production environment; test and development
  environments use synthetic or masked data.
- **Implementation:** Copies of production data exist on an engineer's workstation, which has full
  disk encryption. Masking or deleting these copies is planned. Test environments built from copied
  data must have outbound email turned off.
- **Evidence:** Workstation disk encryption status.
- **Status:** Partially implemented

## Exceptions and remediation

| Ref  | Control               | Exception                                                                                                                                                                                 | Planned remediation                                                                                                                                            |
| ---- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E-01 | CC1-01                | No named security owner or control owners.                                                                                                                                                | Appoint a security owner and assign an owner to each control in this document.                                                                                 |
| E-02 | CC1-02                | No security training or background checks.                                                                                                                                                | Introduce training on joining and annually, and background checks for staff with production access.                                                            |
| E-03 | CC5-01, CC7-05, C1-02 | Access control, incident response, vendor management, data retention and change management policies are not written.                                                                      | Write and approve the five policies, and set an annual review.                                                                                                 |
| E-04 | CC3-01, CC4-02        | No formal risk assessment or periodic control evaluation.                                                                                                                                 | Perform and document a risk assessment, then a readiness assessment by the chosen auditor.                                                                     |
| E-05 | CC6-05                | The application connects to the database as the table owner, so row-level security does not yet restrict it; restricted roles do not exist; some scheduled jobs run across organisations. | Create the restricted application role, connect the application through it and verify, then narrow the remaining scheduled jobs to one organisation at a time. |
| E-06 | CC6-09                | Application-to-database connections inside the cluster are not encrypted.                                                                                                                 | Require TLS on every database connection.                                                                                                                      |
| E-07 | CC6-01, CC6-02        | No multi-factor authentication; shared pilot accounts are supported.                                                                                                                      | Offer multi-factor authentication, require it for platform administrators, and replace shared accounts with individual ones.                                   |
| E-08 | CC6-08                | No periodic review of production infrastructure access.                                                                                                                                   | Start a quarterly access review of the cloud project, cluster and database.                                                                                    |
| E-09 | CC7-04                | No independent logging of direct database access.                                                                                                                                         | Turn on database audit logging.                                                                                                                                |
| E-10 | A1-03, A1-04          | Database backups not verified; restores not tested.                                                                                                                                       | Confirm backup schedule, encryption and retention with the cloud administrator, then test a restore and record it.                                             |
| E-11 | C1-03                 | Copies of production data exist on an engineer's workstation.                                                                                                                             | Mask or delete the copies so that customer data exists only in production.                                                                                     |
| E-12 | CC6-10                | Encryption of files stored before encryption at rest was introduced not yet confirmed complete; no key rotation procedure.                                                                | Confirm every stored file is encrypted, and document key rotation.                                                                                             |
| E-13 | CC8-02                | Independent review before merge is not enforced, and production releases are not recorded as approved releases.                                                                           | Require an approving review before merge and record each production release with its approver.                                                                 |
| E-14 | CC2-02, CC9-01        | No log of vulnerability reports; no vendor assessment or review.                                                                                                                          | Keep a vulnerability report log; assess and periodically review each subservice organisation.                                                                  |

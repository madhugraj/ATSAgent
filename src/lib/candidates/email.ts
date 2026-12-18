/**
 * E-mail shape check for hand-entered candidates, shared by the Add candidate
 * form and createCandidate so both refuse the same input (recruiter test
 * TC-52: "qa-auto-bad" used to be saved). Deliberately loose: one "@", a dot
 * in the domain, no spaces. Deliverability is not checked.
 */
export const CANDIDATE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const CANDIDATE_EMAIL_MESSAGE = "Enter a valid e-mail address, like name@example.com.";

export function candidateEmailProblem(email: string): string | null {
  return CANDIDATE_EMAIL_RE.test(email.trim()) ? null : CANDIDATE_EMAIL_MESSAGE;
}

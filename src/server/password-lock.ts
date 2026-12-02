/**
 * Accounts whose password only the platform team sets (shared pilot logins).
 * PASSWORD_LOCKED_EMAILS is a comma-separated list; those users cannot change
 * or reset their password, and the account menu hides the option.
 */
export function isPasswordLocked(email: string | null | undefined): boolean {
  if (!email) return false;
  const list = (process.env["PASSWORD_LOCKED_EMAILS"] ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(email.trim().toLowerCase());
}

export const PASSWORD_LOCKED_MESSAGE =
  "The password for this account is managed by your administrator.";

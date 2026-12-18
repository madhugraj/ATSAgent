/**
 * The closing line of a bulk CV upload. A CV of someone already in the pool
 * refreshes their profile instead of adding a person, so it is counted apart:
 * "3 added, 1 existing profile refreshed, 1 failed".
 */
export function intakeSummaryText(s: { added: number; refreshed: number; failed: number }): string {
  const parts = [`${s.added} added`];
  if (s.refreshed)
    parts.push(`${s.refreshed} existing ${s.refreshed === 1 ? "profile" : "profiles"} refreshed`);
  if (s.failed) parts.push(`${s.failed} failed`);
  return parts.join(", ");
}

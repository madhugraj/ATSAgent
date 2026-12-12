// Routes that must render for signed-out visitors. The password-reset link,
// legal pages, candidate-facing apply/assess/pay/schedule links and an external
// panelist's scorecard and add-your-mobile links arrive with no session —
// gating them behind the sign-in screen made them unreachable. Consumed by
// every gate in __root.tsx (AuthGate, OrgGate), not just the first one.
const PUBLIC_PATHS = new Set(["/auth/reset", "/privacy", "/terms", "/dpa", "/cookies"]);

export function isPublicPath(pathname: string): boolean {
  return (
    PUBLIC_PATHS.has(pathname) ||
    pathname.startsWith("/apply/") ||
    pathname.startsWith("/assess/") ||
    pathname.startsWith("/pay/") ||
    pathname.startsWith("/documents/") ||
    pathname.startsWith("/negotiate/") ||
    pathname.startsWith("/schedule/") ||
    pathname.startsWith("/confirm/") ||
    pathname.startsWith("/offer/") ||
    pathname.startsWith("/scorecard/") ||
    pathname.startsWith("/panel-mobile/")
  );
}

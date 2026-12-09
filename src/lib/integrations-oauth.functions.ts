import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireOrg, requireRole } from "./auth.middleware";
import {
  buildAuthorizeUrl,
  emailDomainOf,
  oauthConfigured,
  type MeetingOAuthProvider,
} from "./meetings-oauth.server";
import { assertAllowedOrigin, signOAuthState } from "./oauth-state";

/**
 * One-click delegated OAuth connects for the meeting providers. The start fn
 * signs the caller's identity into the state (the only identity carrier for a
 * full-page browser navigation) and returns the provider's authorize URL; the
 * public callback exchanges the code and stores tokens org-scoped.
 */

const connectUrl = createServerOnlyFn(async function connectUrl(
  provider: MeetingOAuthProvider,
  origin: string,
  orgId: string,
  userId: string,
  memberEmail: string,
): Promise<{ url: string }> {
  if (!oauthConfigured(provider)) {
    throw new Error(
      "This meeting provider's connect flow is not set up on this platform yet — ask your ATSIQ administrator.",
    );
  }
  const safeOrigin = assertAllowedOrigin(origin);
  // Pins the callback to the organisation's own domain — the connected
  // meeting account must share it (organisation-specific invites).
  const expectedDomain = emailDomainOf(memberEmail);
  const state = signOAuthState({
    orgId,
    userId,
    provider,
    origin: safeOrigin,
    ts: Date.now(),
    ...(expectedDomain ? { emailDomain: expectedDomain } : {}),
  });
  // The silent panel agent reads interview transcripts: ask for that too.
  const { panelAgentPolicyOf } = await import("../server/panel/transcripts.server");
  const transcripts = (await panelAgentPolicyOf(orgId)).enabled;
  return { url: buildAuthorizeUrl(provider, state, safeOrigin, { transcripts }) };
});

export const startMicrosoftConnect = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((d: unknown) => z.object({ origin: z.string().url() }).parse(d))
  .handler(async ({ data, context }) =>
    connectUrl("microsoft", data.origin, context.orgId, context.userId, context.memberEmail),
  );

export const startGoogleMeetConnect = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((d: unknown) => z.object({ origin: z.string().url() }).parse(d))
  .handler(async ({ data, context }) =>
    connectUrl("google", data.origin, context.orgId, context.userId, context.memberEmail),
  );

export const startZoomConnect = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((d: unknown) => z.object({ origin: z.string().url() }).parse(d))
  .handler(async ({ data, context }) =>
    connectUrl("zoom", data.origin, context.orgId, context.userId, context.memberEmail),
  );

/**
 * One-click connect for the careers mailbox on Microsoft 365: the HR head signs
 * in as careers@ with ATSIQ's Microsoft app, granting read-only mail access to
 * that one mailbox (src/lib/m365-mailbox.server.ts). A credential change, so
 * HR head only; the callback records it in the audit log.
 */
export const startMailboxConnect = createServerFn({ method: "POST" })
  .middleware([requireRole("hr_head")])
  .validator((d: unknown) => z.object({ origin: z.string().url() }).parse(d))
  .handler(async ({ data, context }) => {
    if (!oauthConfigured("microsoft")) {
      throw new Error(
        "Microsoft sign-in is not set up on this platform yet — ask your ATSIQ administrator.",
      );
    }
    const { M365_DELEGATED_SCOPE } = await import("./m365-mailbox.server");
    const safeOrigin = assertAllowedOrigin(data.origin);
    const expectedDomain = emailDomainOf(context.memberEmail);
    const state = signOAuthState({
      orgId: context.orgId,
      userId: context.userId,
      provider: "microsoft",
      purpose: "mailbox",
      origin: safeOrigin,
      ts: Date.now(),
      ...(expectedDomain ? { emailDomain: expectedDomain } : {}),
    });
    return {
      url: buildAuthorizeUrl("microsoft", state, safeOrigin, { scope: M365_DELEGATED_SCOPE }),
    };
  });

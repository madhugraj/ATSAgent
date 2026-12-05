/**
 * Home's first paint without a browser round trip (perf plan, Phase 2): on the
 * server render of "/", the route loader runs Home's reads in the request
 * (same server functions, same session cookie and org middleware) and the
 * router ships the query cache inside the HTML. The browser hydrates that
 * cache, so Home renders with data instead of starting 20 calls after the
 * JavaScript boots. Client-side navigations skip this and fetch as before.
 */
import type { QueryClient } from "@tanstack/react-query";
import { createIsomorphicFn } from "@tanstack/react-start";

import { listAgentTasks } from "./agents.functions";
import { hiringOversight } from "./hiring-oversight.functions";
import { getHrPerformance } from "./hr-performance.functions";
import { myOrgAgreements } from "./org-agreements.functions";
import { readReturnOnIndividual } from "./roi.functions";
import { myCapabilities } from "./capabilities.server";
import {
  allScreeningRunsQuery,
  applicationsQuery,
  departmentsQuery,
  interviewsQuery,
  matchScoreSummariesQuery,
  offersQuery,
  requisitionsQuery,
  screeningQueueCountsQuery,
} from "./data";
import { myNotifications } from "./notifications.functions";
import { myOrg } from "./org.functions";
import { listAllOrganizations, platformState } from "./platform.functions";
import { homePoolSummary } from "./pool.functions";

/** Query key holding the email the server rendered for (AuthGate compares it). */
export const SSR_IDENTITY_KEY = ["ssr_identity"] as const;

export const prefetchHome = createIsomorphicFn()
  .server(async (qc: QueryClient) => {
    // Signed out or no organisation: every read below would fail, so stop early.
    const platform = await qc
      .fetchQuery({ queryKey: ["platform_state"], queryFn: () => platformState({}) })
      .catch(() => null);
    if (!platform?.email) return;
    const org = await qc
      .fetchQuery({ queryKey: ["my_org"], queryFn: () => myOrg({}) })
      .catch(() => null);
    if (!org?.org) return;
    qc.setQueryData(SSR_IDENTITY_KEY, platform.email);

    // Failed reads are simply not shipped; the browser fetches them as before.
    // Same visibility rules as Home and OrgGate, so nobody's server render does
    // work for panels they will not see.
    const { org: o, membership, roles = [] } = org;
    const isSuper = Boolean(platform.isSuperUser);
    const isExecutive =
      Boolean(membership?.isOwner) || roles.includes("president_cbo") || roles.includes("hr_head");
    const caps = await qc
      .fetchQuery({ queryKey: ["my_capabilities"], queryFn: () => myCapabilities({}) })
      .catch(() => null);
    const agreementsLive =
      membership?.status === "active" && (o.status === "active" || o.status === "pending");

    await Promise.allSettled([
      ...(isSuper || caps?.capabilities.includes("insights.reports")
        ? [
            qc.prefetchQuery({
              queryKey: ["return_on_individual", "mine"],
              queryFn: () => readReturnOnIndividual({ data: {} }),
            }),
          ]
        : []),
      ...(isExecutive
        ? [
            qc.prefetchQuery({ queryKey: ["hiring-oversight"], queryFn: () => hiringOversight() }),
            qc.prefetchQuery({
              queryKey: ["hr_performance", "dashboard", 90],
              queryFn: () => getHrPerformance({ data: { days: 90 } }),
            }),
          ]
        : []),
      ...(agreementsLive
        ? [
            qc.prefetchQuery({
              queryKey: ["my_org_agreements"],
              queryFn: () => myOrgAgreements({}),
            }),
          ]
        : []),
      qc.prefetchQuery(requisitionsQuery),
      qc.prefetchQuery(applicationsQuery),
      qc.prefetchQuery(matchScoreSummariesQuery),
      qc.prefetchQuery(offersQuery),
      qc.prefetchQuery(interviewsQuery),
      qc.prefetchQuery(allScreeningRunsQuery),
      qc.prefetchQuery(screeningQueueCountsQuery),
      qc.prefetchQuery({ queryKey: ["agent_tasks"], queryFn: () => listAgentTasks() }),
      qc.prefetchQuery({ queryKey: ["notifications"], queryFn: () => myNotifications({}) }),
      ...(isSuper
        ? [
            qc.prefetchQuery(departmentsQuery),
            qc.prefetchQuery({
              queryKey: ["platform_orgs", "dashboard"],
              queryFn: () => listAllOrganizations({}),
            }),
            qc.prefetchQuery({
              queryKey: ["candidates", "home-summary"],
              queryFn: () => homePoolSummary(),
            }),
          ]
        : []),
    ]);
  })
  .client(async (_qc: QueryClient) => {});

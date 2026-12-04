import { createRouter } from "@tanstack/react-router";
import { retryUnlessTimeout, TimedQueryClient } from "./lib/query-client";
import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  const queryClient = new TimedQueryClient({
    defaultOptions: {
      queries: {
        // Lists are org-wide and large; refetching all of them on every tab
        // focus made demo pages crawl (2026-12-04 RCA). Mutations invalidate
        // what they change, so a short freshness window is safe.
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // One retry, then show the error with a Retry button instead of
        // spinning through three backoff rounds.
        retry: retryUnlessTimeout,
      },
    },
  });

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreloadStaleTime: 0,
  });

  return router;
};

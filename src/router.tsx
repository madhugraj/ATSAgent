import { dehydrate, hydrate, type DehydratedState } from "@tanstack/react-query";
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
    // Reads a route loader ran during the server render travel inside the HTML
    // and seed the browser's cache (src/lib/home-prefetch.ts).
    // (DehydratedState holds `unknown` keys, which the router's serialisable
    // type cannot prove; the values are plain server-fn results.)
    dehydrate: () => ({ queries: dehydrate(queryClient) }) as never,
    hydrate: (d: { queries: DehydratedState }) => hydrate(queryClient, d.queries),
  });

  return router;
};

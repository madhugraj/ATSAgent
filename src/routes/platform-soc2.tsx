import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { KeyRound } from "lucide-react";

import { AgentMarkdown } from "@/components/AgentMarkdown";
import { PageHeader } from "@/components/ats";
import { Badge } from "@/components/ui/badge";
import { usePlatform } from "@/hooks/usePlatform";
import { platformSoc2Status } from "@/lib/platform-soc2.functions";

export const Route = createFileRoute("/platform-soc2")({
  head: () => ({
    meta: [
      { title: "Platform console — SOC 2 status" },
      {
        name: "description",
        content:
          "Super-user view of SOC 2 readiness: what is protected, what is proven, what is still open and who owns it.",
      },
    ],
  }),
  component: PlatformSoc2,
});

function PlatformSoc2() {
  const { isSuperUser, isLoading } = usePlatform();
  const fetchStatus = useServerFn(platformSoc2Status);
  const q = useQuery({
    queryKey: ["platform_soc2_status"],
    queryFn: () => fetchStatus({}),
    enabled: isSuperUser,
    staleTime: Infinity,
  });

  if (isLoading) return <p className="text-sm text-muted-foreground">Checking platform access…</p>;
  if (!isSuperUser) {
    return (
      <>
        <PageHeader eyebrow="Platform" title="SOC 2 status" description="Security readiness." />
        <section className="panel max-w-lg space-y-3 p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <KeyRound className="size-4 text-muted-foreground" /> Super-user access only
          </h2>
          <p className="text-sm text-muted-foreground">
            SOC 2 status is limited to the platform console&apos;s super users.
          </p>
        </section>
      </>
    );
  }

  const d = q.data;
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Platform"
        title="SOC 2 status"
        description="Security, privacy and data storage readiness for SOC 2: what is protected, what is proven, what is still open and who owns it. This is the security status document as it shipped in this release; changes to it reach this page with the next rollout."
      />
      {!d ? (
        <p className="text-sm text-muted-foreground">
          {q.error ? (q.error as Error).message : "Loading…"}
        </p>
      ) : (
        <>
          <section className="panel space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">{d.title}</h2>
              {d.lastChecked ? <Badge variant="outline">Last checked {d.lastChecked}</Badge> : null}
            </div>
            {d.intro ? (
              <div className="text-sm">
                <AgentMarkdown text={d.intro} />
              </div>
            ) : null}
            {d.sections.length ? (
              <nav aria-label="Sections" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {d.sections.map((s) => (
                  <a
                    key={s.id}
                    href={`#${s.id}`}
                    className="text-primary underline-offset-2 hover:underline"
                  >
                    {s.heading}
                  </a>
                ))}
              </nav>
            ) : null}
          </section>

          {d.sections.map((s) => (
            <section key={s.id} id={s.id} className="panel scroll-mt-20 space-y-2 p-4">
              <h2 className="text-sm font-semibold">{s.heading}</h2>
              <div className="text-sm">
                <AgentMarkdown text={s.body} />
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}

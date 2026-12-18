import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Download, KeyRound, Printer, ShieldCheck } from "lucide-react";

import { AgentMarkdown } from "@/components/AgentMarkdown";
import { PageHeader, StatCard } from "@/components/ats";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { usePlatform } from "@/hooks/usePlatform";
import {
  platformSoc2Controls,
  type Soc2Control,
  type Soc2Controls,
  type Soc2ControlStatus,
} from "@/lib/platform-soc2.functions";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/platform-soc2")({
  head: () => ({
    meta: [
      { title: "Platform console — SOC 2 controls" },
      {
        name: "description",
        content:
          "Super-user view of the SOC 2 control description, by Trust Services Criteria, for Yavar AI and its auditors.",
      },
    ],
  }),
  component: PlatformSoc2,
});

const STATUS_CLASS: Record<Soc2ControlStatus, string> = {
  Implemented: "border-success/30 bg-success/10 text-success",
  "Partially implemented": "border-warning/40 bg-warning/10 text-warning",
  Planned: "border-border bg-muted text-muted-foreground",
};

function StatusBadge({ status }: { status: Soc2ControlStatus }) {
  return (
    <Badge variant="outline" className={cn("whitespace-nowrap font-medium", STATUS_CLASS[status])}>
      {status}
    </Badge>
  );
}

function PlatformSoc2() {
  const { isSuperUser, isLoading } = usePlatform();
  const fetchControls = useServerFn(platformSoc2Controls);
  const q = useQuery({
    queryKey: ["platform_soc2_controls"],
    queryFn: () => fetchControls({}),
    enabled: isSuperUser,
    staleTime: Infinity,
  });

  if (isLoading) return <p className="text-sm text-muted-foreground">Checking platform access…</p>;
  if (!isSuperUser) {
    return (
      <>
        <PageHeader
          eyebrow="Platform"
          title="SOC 2 controls"
          description="Control description for auditors."
        />
        <section className="panel max-w-lg space-y-3 p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <KeyRound className="size-4 text-muted-foreground" /> Super-user access only
          </h2>
          <p className="text-sm text-muted-foreground">
            SOC 2 controls are limited to the platform console&apos;s super users.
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
        title="SOC 2 controls"
        description="The system's controls, organised by the AICPA Trust Services Criteria, with how each is implemented, its evidence and its status. Confidential to Yavar AI and its auditors."
        actions={
          d ? (
            <>
              <Button variant="outline" onClick={() => window.print()}>
                <Printer className="size-4" /> Print
              </Button>
              <Button
                onClick={() => void import("@/lib/soc2-export").then((m) => m.downloadSoc2Pdf(d))}
              >
                <Download className="size-4" /> Download PDF
              </Button>
            </>
          ) : null
        }
      />
      {!d ? (
        <p className="text-sm text-muted-foreground">
          {q.error ? (q.error as Error).message : "Loading…"}
        </p>
      ) : (
        <ControlDocument d={d} />
      )}
    </div>
  );
}

function ControlDocument({ d }: { d: Soc2Controls }) {
  const facts: [string, string][] = [
    ["Service organisation", d.meta.serviceOrganisation],
    ["Trust Services Criteria", d.meta.criteria],
    ["Document version", d.meta.version],
    ["Last reviewed", d.meta.lastReviewed],
    ["Next review", d.meta.nextReview],
    ["Classification", d.meta.classification],
  ];
  const link = "text-primary underline-offset-2 hover:underline";
  return (
    <article data-print-document className="space-y-6">
      <header className="panel overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border bg-muted/40 px-5 py-4">
          <div className="space-y-1">
            <div className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">
              {d.meta.system}
            </div>
            <h2 className="text-lg font-semibold">{d.title}</h2>
          </div>
          <ShieldCheck className="size-8 text-primary/70" aria-hidden />
        </div>
        <dl className="grid gap-x-6 gap-y-3 px-5 py-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {facts.map(([k, v]) => (
            <div key={k} className="space-y-0.5">
              <dt className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground">
                {k}
              </dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Controls" value={d.counts.total} hint="Across all criteria in scope" />
        <StatCard label="Implemented" value={d.counts.Implemented} tone="success" />
        <StatCard
          label="Partially implemented"
          value={d.counts["Partially implemented"]}
          tone="warning"
        />
        <StatCard label="Planned" value={d.counts.Planned} />
      </div>

      <nav aria-label="Contents" data-print-hide className="panel space-y-2 p-4 text-sm">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Contents
        </h2>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {d.narrative.map((n) => (
            <a key={n.id} href={`#${n.id}`} className={link}>
              {n.heading}
            </a>
          ))}
          {d.criteria.map((c) => (
            <a key={c.id} href={`#${c.id}`} className={link}>
              {c.code} {c.name}
            </a>
          ))}
          {d.exceptions.length ? (
            <a href="#exceptions" className={link}>
              Exceptions and remediation
            </a>
          ) : null}
        </div>
      </nav>

      {d.narrative.map((n) => (
        <section key={n.id} id={n.id} className="panel scroll-mt-20 space-y-2 p-5">
          <h2 className="text-base font-semibold">{n.heading}</h2>
          <div className="text-sm leading-relaxed">
            <AgentMarkdown text={n.body} />
          </div>
        </section>
      ))}

      {d.criteria.map((c) => (
        <section key={c.id} id={c.id} className="scroll-mt-20 space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border pb-2">
            <div>
              <div className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">
                {c.category} · {c.code}
              </div>
              <h2 className="text-base font-semibold">{c.name}</h2>
            </div>
            <span className="text-xs text-muted-foreground">
              {c.controls.length} {c.controls.length === 1 ? "control" : "controls"}
            </span>
          </div>
          {c.controls.map((ctl) => (
            <ControlCard key={ctl.id} ctl={ctl} />
          ))}
        </section>
      ))}

      {d.exceptions.length ? (
        <section id="exceptions" className="panel scroll-mt-20 space-y-3 p-5">
          <div className="space-y-1">
            <h2 className="text-base font-semibold">Exceptions and remediation</h2>
            <p className="text-sm text-muted-foreground">
              Controls that are partially implemented or planned, the exception an auditor would
              note, and the planned remediation.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wider text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Ref</th>
                  <th className="py-2 pr-3 font-medium">Control</th>
                  <th className="py-2 pr-3 font-medium">Exception</th>
                  <th className="py-2 font-medium">Planned remediation</th>
                </tr>
              </thead>
              <tbody>
                {d.exceptions.map((e) => (
                  <tr
                    key={e.ref}
                    className="break-inside-avoid border-b border-border align-top last:border-0"
                  >
                    <td className="num whitespace-nowrap py-2 pr-3 font-medium">{e.ref}</td>
                    <td className="whitespace-nowrap py-2 pr-3 font-mono text-xs">{e.controls}</td>
                    <td className="py-2 pr-3">{e.exception}</td>
                    <td className="py-2">{e.remediation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <p className="text-xs text-muted-foreground">
        {d.meta.document}, version {d.meta.version}, last reviewed {d.meta.lastReviewed}.{" "}
        {d.meta.classification} © Copyright 2026 Yavar AI. All rights reserved.
      </p>
    </article>
  );
}

function ControlCard({ ctl }: { ctl: Soc2Control }) {
  const rows: [string, string, boolean][] = [
    ["Implementation", ctl.implementation, false],
    ["Evidence", ctl.evidence, false],
    ["Owner", ctl.owner ?? "Not yet assigned", !ctl.owner],
    ["Criteria", ctl.criteria.join(", "), false],
  ];
  return (
    <div id={ctl.id.toLowerCase()} className="panel scroll-mt-20 space-y-3 p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-3">
          <span className="font-mono text-xs font-semibold text-primary">{ctl.id}</span>
          <h3 className="text-sm font-semibold">{ctl.title}</h3>
        </div>
        <StatusBadge status={ctl.status} />
      </div>
      <p className="text-sm leading-relaxed">{ctl.statement}</p>
      <dl className="grid gap-x-4 gap-y-2 border-t border-border pt-3 text-sm sm:grid-cols-[9rem_1fr]">
        {rows.map(([k, v, muted]) => (
          <div key={k} className="contents">
            <dt className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground sm:pt-0.5">
              {k}
            </dt>
            <dd className={cn("leading-relaxed", muted && "text-muted-foreground")}>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

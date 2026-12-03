import { Link } from "@tanstack/react-router";
import { Bot } from "lucide-react";
import { Bar, BarChart } from "recharts";

import { ChartContainer, type ChartConfig } from "@/components/ui/chart";
import { AGENT_LABEL } from "@/lib/agents.catalog";
import type { AgentActivity as Activity } from "@/lib/home-insights.functions";

const sparkConfig = {
  runs: { label: "Runs", theme: { light: "#2a78d6", dark: "#3987e5" } },
} satisfies ChartConfig;

function RunChip({ label, value, tone }: { label: string; value: number; tone: string }) {
  if (!value) return null;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.6875rem] ${tone}`}
    >
      {label}
      <span className="num font-semibold">{value}</span>
    </span>
  );
}

function AgentCard({ a, days }: { a: Activity; days: number }) {
  const total = a.daily.reduce((s, n) => s + n, 0);
  const data = a.daily.map((runs, i) => ({ i, runs }));
  return (
    <div className="panel flex flex-col gap-3 overflow-hidden p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <Bot className="size-4" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">
              {AGENT_LABEL[a.agentType] ?? a.agentType}
            </p>
            <p className="text-xs text-muted-foreground">
              {total ? `${total} run${total === 1 ? "" : "s"} · ${days} days` : "No runs this week"}
            </p>
          </div>
        </div>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-[0.6875rem] font-medium ${
            a.enabled
              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
              : "bg-secondary text-muted-foreground"
          }`}
        >
          {a.enabled ? "On" : "Off"}
        </span>
      </div>

      {total ? (
        <ChartContainer config={sparkConfig} className="h-10 w-full">
          <BarChart data={data} margin={{ top: 2, bottom: 0, left: 0, right: 0 }}>
            <Bar
              dataKey="runs"
              fill="var(--color-runs)"
              radius={[2, 2, 0, 0]}
              isAnimationActive={false}
            />
          </BarChart>
        </ChartContainer>
      ) : null}

      <div className="flex flex-wrap gap-1.5">
        <RunChip
          label="Done"
          value={a.runs.done}
          tone="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
        />
        <RunChip label="Running" value={a.runs.active} tone="bg-primary/10 text-primary" />
        <RunChip
          label="Stopped"
          value={a.runs.cancelled}
          tone="bg-secondary text-muted-foreground"
        />
        <RunChip label="Failed" value={a.runs.failed} tone="bg-destructive/10 text-destructive" />
      </div>

      {a.outcomes.length ? (
        <div className="space-y-2 border-t border-border pt-3">
          {a.outcomes.map((o) => (
            <div key={o.label}>
              <p className="text-xs">
                <span className="num font-semibold">{o.count}</span> {o.label.toLowerCase()}
              </p>
              <div className="mt-1 flex flex-wrap gap-1">
                {o.requisitions.slice(0, 3).map((r) => (
                  <Link
                    key={r.id}
                    to="/requisitions/$id"
                    params={{ id: r.id }}
                    className="inline-flex max-w-full items-center gap-1 rounded bg-secondary px-1.5 py-0.5 text-[0.6875rem] hover:bg-accent"
                  >
                    <span className="truncate">{r.title}</span>
                    <span className="num font-semibold">{r.count}</span>
                  </Link>
                ))}
                {o.requisitions.length > 3 ? (
                  <span className="px-1 py-0.5 text-[0.6875rem] text-muted-foreground">
                    +{o.requisitions.length - 3}
                  </span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** One card per agent the organisation runs: what it did this week, and where. */
export function AgentActivitySection({ agents, days }: { agents: Activity[]; days: number }) {
  if (!agents.length) return null;
  return (
    <section className="border-b border-border p-5 sm:p-7" data-testid="agent-activity">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="font-semibold">What the agents did</h2>
        <Link to="/agents" className="text-xs text-muted-foreground hover:text-foreground">
          All agents →
        </Link>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {agents.slice(0, 6).map((a) => (
          <AgentCard key={a.agentType} a={a} days={days} />
        ))}
      </div>
    </section>
  );
}

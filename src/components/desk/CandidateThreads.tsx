import { Fragment, type ReactNode } from "react";
import { X } from "lucide-react";

/**
 * A requisition's hiring desk thread, read by candidate: every message about
 * one candidate carries their chip, consecutive ones are grouped under it, and
 * the filter narrows the thread (and the composer) to one person.
 */

/** "all", "req" (the requisition as a whole) or an application id. */
export type CandidateFilterValue = string;

type Msg = { id: string; applicationId: string | null };
type Who = Record<string, { name: string; stage: string }>;

const HUES = [
  "bg-violet-100 text-violet-800 dark:bg-violet-900/50 dark:text-violet-200",
  "bg-teal-100 text-teal-800 dark:bg-teal-900/50 dark:text-teal-200",
  "bg-orange-100 text-orange-800 dark:bg-orange-900/50 dark:text-orange-200",
  "bg-pink-100 text-pink-800 dark:bg-pink-900/50 dark:text-pink-200",
  "bg-sky-100 text-sky-800 dark:bg-sky-900/50 dark:text-sky-200",
  "bg-lime-100 text-lime-800 dark:bg-lime-900/50 dark:text-lime-200",
];

/** Candidates in the order they first appear in the thread, so colours stay put. */
export function threadCandidates(messages: Msg[], who: Who): string[] {
  const seen: string[] = [];
  for (const m of messages)
    if (m.applicationId && who[m.applicationId] && !seen.includes(m.applicationId))
      seen.push(m.applicationId);
  return seen;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : ""))
    .toUpperCase()
    .slice(0, 2);
}

export function CandidateAvatar({ name, hue }: { name: string; hue: number }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${HUES[hue % HUES.length]}`}
    >
      {initials(name) || "?"}
    </span>
  );
}

/** Title-case a shouted name ("SWEATHA J" → "Sweatha J") for chips; leaves mixed case alone. */
export function displayName(name: string): string {
  return name === name.toUpperCase()
    ? name.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase())
    : name;
}

export function CandidateFilter({
  value,
  onChange,
  order,
  who,
  waiting,
}: {
  value: CandidateFilterValue;
  onChange: (v: CandidateFilterValue) => void;
  order: string[];
  who: Who;
  /** Open requests per candidate id (and "req"). */
  waiting: Record<string, number>;
}) {
  const chip = (key: string, label: ReactNode, title: string) => (
    <button
      key={key}
      type="button"
      aria-pressed={value === key}
      title={title}
      onClick={() => onChange(key)}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${
        value === key
          ? "border-primary/50 bg-primary/10 text-primary"
          : "border-border text-muted-foreground hover:bg-muted"
      }`}
    >
      {label}
      {waiting[key] ? (
        <span
          className="size-1.5 rounded-full bg-amber-500"
          aria-label={`${waiting[key]} waiting for you`}
        />
      ) : null}
    </button>
  );
  return (
    <div
      role="toolbar"
      aria-label="Show messages about"
      className="flex gap-1.5 overflow-x-auto border-b border-border px-4 py-2"
    >
      {chip("all", "All", "Every message")}
      {chip("req", "Requisition", "Messages about the role as a whole")}
      {order.map((id, i) => {
        const w = who[id]!;
        return chip(
          id,
          <>
            <CandidateAvatar name={w.name} hue={i} />
            {displayName(w.name)}
          </>,
          `${w.name} · ${w.stage}`,
        );
      })}
    </div>
  );
}

/**
 * Lay out the visible messages: runs of consecutive messages about the same
 * candidate sit in one group headed by that candidate (only in the "all"
 * view — a filtered view is one person already).
 */
export function GroupedMessages<M extends Msg>({
  messages,
  who,
  order,
  grouped,
  render,
  onPick,
}: {
  messages: M[];
  who: Who;
  order: string[];
  grouped: boolean;
  render: (m: M) => ReactNode;
  onPick: (applicationId: string) => void;
}) {
  if (!grouped)
    return (
      <>
        {messages.map((m) => (
          <Fragment key={m.id}>{render(m)}</Fragment>
        ))}
      </>
    );
  const runs: { key: string; app: string | null; items: M[] }[] = [];
  for (const m of messages) {
    const app = m.applicationId && who[m.applicationId] ? m.applicationId : null;
    const last = runs.at(-1);
    if (last && app && last.app === app) last.items.push(m);
    else runs.push({ key: m.id, app, items: [m] });
  }
  return (
    <>
      {runs.map((r) => {
        if (!r.app) return <Fragment key={r.key}>{r.items.map((m) => render(m))}</Fragment>;
        const w = who[r.app]!;
        const hue = Math.max(0, order.indexOf(r.app));
        return (
          <section
            key={r.key}
            aria-label={`About ${w.name}`}
            className="overflow-hidden rounded-lg border border-border"
          >
            <button
              type="button"
              onClick={() => onPick(r.app!)}
              title={`Show only ${w.name}`}
              className="flex w-full items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-left text-xs hover:bg-muted"
            >
              <CandidateAvatar name={w.name} hue={hue} />
              <span className="font-medium text-foreground">{displayName(w.name)}</span>
              <span className="text-muted-foreground">· {w.stage}</span>
            </button>
            <div className="space-y-3 p-3">
              {r.items.map((m) => (
                <Fragment key={m.id}>{render(m)}</Fragment>
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}

/** Above the composer when filtered to one candidate: who the next message is about. */
export function AboutChip({
  name,
  hue,
  onClear,
}: {
  name: string;
  hue: number;
  onClear: () => void;
}) {
  return (
    <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
      <span>About</span>
      <span className="inline-flex items-center gap-1.5 rounded-full border border-border py-0.5 pl-0.5 pr-1">
        <CandidateAvatar name={name} hue={hue} />
        <span className="text-foreground">{displayName(name)}</span>
        <button
          type="button"
          aria-label="Talk about the whole requisition"
          className="rounded-full p-0.5 hover:bg-muted"
          onClick={onClear}
        >
          <X className="size-3" />
        </button>
      </span>
    </div>
  );
}

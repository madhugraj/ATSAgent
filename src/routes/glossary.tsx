import { createFileRoute } from "@tanstack/react-router";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Ban, Check } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/ats";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useNavCtx } from "@/hooks/useNavCtx";
import {
  addGlossaryFormFn,
  decideGlossaryFormFn,
  listGlossaryFn,
  listGlossaryForFn,
  listGlossaryOrgsFn,
  type GlossaryLabel,
  type GlossaryRow,
} from "@/lib/glossary.functions";

export const Route = createFileRoute("/glossary")({
  head: () => ({ meta: [{ title: "Glossary — terms, abbreviations and languages" }] }),
  component: Glossary,
});

type View = "review" | "all" | "approved" | "blocked";
type Decision = "approved" | "blocked" | "suggested";

const VIEWS: { label: string; view: View; trust?: string }[] = [
  { label: "All", view: "all" },
  { label: "To review", view: "review", trust: "suggested" },
  { label: "Approved", view: "approved", trust: "approved" },
  { label: "Blocked", view: "blocked", trust: "blocked" },
];

const SOURCE: Record<string, string> = {
  cv_pair: "written out in CVs",
  jd_pair: "written out in job descriptions",
  ai_link: "from a job requirement",
  cv_skill: "grouped from CV skills",
  learned_miss: "learned from a missed CV",
  person: "added by a person",
  platform: "platform",
};

function Glossary() {
  const qc = useQueryClient();
  const list = useServerFn(listGlossaryFn);
  const listFor = useServerFn(listGlossaryForFn);
  const { inOrg, isSuperUser } = useNavCtx();
  // The product super admin reads any organisation's glossary, read-only; a
  // super admin who belongs to an organisation edits their own as before.
  const [orgPick, setOrgPick] = useState<string | undefined>(undefined);
  const lens = isSuperUser && (!inOrg || !!orgPick);
  const decide = useServerFn(decideGlossaryFormFn);
  const add = useServerFn(addGlossaryFormFn);
  const [view, setView] = useState<View>("all");
  const [q, setQ] = useState("");
  const [draft, setDraft] = useState({ label: "", term: "", lang: "en" });
  const data = useQuery({
    queryKey: ["glossary", lens ? (orgPick ?? "first") : "mine", view, q],
    queryFn: () =>
      lens ? listFor({ data: { orgId: orgPick, view, q } }) : list({ data: { view, q } }),
    placeholderData: keepPreviousData,
  });
  const orgs = useQuery({
    queryKey: ["glossary", "orgs"],
    queryFn: () => listGlossaryOrgsFn(),
    enabled: isSuperUser,
    staleTime: 5 * 60_000,
  });
  const orgOptions = orgs.data ?? [];
  const shownOrg = (data.data as { orgId?: string } | undefined)?.orgId;
  const count = (trust?: string) =>
    (data.data?.counts ?? [])
      .filter((c) => !trust || c.trust === trust)
      .reduce((s, c) => s + c.n, 0);

  async function setStatus(ids: string[], status: Decision) {
    try {
      await decide({ data: { ids, status } });
      void qc.invalidateQueries({ queryKey: ["glossary"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update");
    }
  }

  async function addLabel() {
    try {
      await add({ data: draft });
      setDraft({ label: draft.label, term: "", lang: draft.lang });
      void qc.invalidateQueries({ queryKey: ["glossary"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not add");
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Settings"
        title="Glossary"
        description="Abbreviations, synonyms and other-language terms every search uses."
      />
      <section className="panel space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-2">
          {VIEWS.map((x) => (
            <Button
              key={x.view}
              size="sm"
              variant={x.view === view && !q.trim() ? "default" : "outline"}
              onClick={() => {
                setView(x.view);
                setQ("");
              }}
            >
              {x.label}
              <span className="num ml-1 opacity-70">{count(x.trust)}</span>
            </Button>
          ))}
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search a term or abbreviation"
            className="ml-auto h-9 w-64"
          />
          {isSuperUser && orgOptions.length ? (
            <select
              aria-label="Organisation"
              value={lens ? (orgPick ?? shownOrg ?? "") : ""}
              onChange={(e) => setOrgPick(e.target.value || undefined)}
              className="h-9 rounded-md border bg-card px-2 text-sm"
            >
              {inOrg ? <option value="">My organisation</option> : null}
              {orgOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        {!lens && (
          <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_5rem_auto] gap-2">
            <Input
              value={draft.label}
              onChange={(e) => setDraft({ ...draft, label: e.target.value })}
              placeholder="Term (e.g. Radio Access Network)"
              className="h-9"
            />
            <Input
              value={draft.term}
              onChange={(e) => setDraft({ ...draft, term: e.target.value })}
              placeholder="Also written as (e.g. RAN)"
              className="h-9"
            />
            <Input
              value={draft.lang}
              onChange={(e) => setDraft({ ...draft, lang: e.target.value.toLowerCase() })}
              aria-label="Language code"
              className="h-9"
            />
            <Button
              size="sm"
              className="h-9"
              disabled={draft.label.trim().length < 2 || draft.term.trim().length < 2}
              onClick={() => void addLabel()}
            >
              Add
            </Button>
          </div>
        )}

        {q.trim() && data.data ? (
          <p className="text-sm text-muted-foreground">
            {data.data.rows.length} term{data.data.rows.length === 1 ? "" : "s"} with “{q.trim()}”
          </p>
        ) : null}
        <ul className="divide-y divide-border rounded-md border border-border">
          {(data.data?.rows ?? []).map((row) => (
            <ConceptRow
              key={row.conceptId}
              row={row}
              searching={!!q.trim()}
              onStatus={lens ? undefined : (ids, s) => void setStatus(ids, s)}
            />
          ))}
          {data.data && !data.data.rows.length ? (
            <li className="p-5 text-sm text-muted-foreground">Nothing here.</li>
          ) : null}
        </ul>
      </section>
    </>
  );
}

const LANG = new Intl.DisplayNames(["en"], { type: "language" });
const langName = (code: string) => {
  try {
    return LANG.of(code) ?? code;
  } catch {
    return code;
  }
};
const SHOWN = 8;

/** Group a concept's labels: abbreviations, other names, then one group per other language. */
function groups(labels: GlossaryLabel[]): { name: string; labels: GlossaryLabel[] }[] {
  const abbr = labels.filter((l) => l.type === "abbreviation");
  const names = labels.filter((l) => l.type !== "abbreviation" && l.lang === "en");
  const langs = [...new Set(labels.filter((l) => l.lang !== "en").map((l) => l.lang))].sort();
  return [
    { name: "Abbreviation", labels: abbr },
    { name: "Also called", labels: names },
    ...langs.map((l) => ({
      name: langName(l),
      labels: labels.filter((x) => x.lang === l && x.type !== "abbreviation"),
    })),
  ].filter((g) => g.labels.length);
}

function ConceptRow({
  row,
  searching,
  onStatus,
}: {
  row: GlossaryRow;
  searching: boolean;
  onStatus?: ((ids: string[], status: Decision) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const pending = row.labels.filter((l) => l.trust === "suggested");
  const order = (l: GlossaryLabel) => (l.match ? 0 : 4) + (l.trust === "blocked" ? 3 : 0);
  const gs = groups(row.labels);
  const hidden = gs.reduce((n, g) => n + Math.max(0, g.labels.length - SHOWN), 0);
  return (
    <li className="space-y-2 p-3">
      <div className="flex items-start justify-between gap-3">
        <span className="text-sm font-medium">{row.label}</span>
        {onStatus && pending.length > 1 ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              onStatus(
                pending.map((l) => l.id),
                "approved",
              )
            }
          >
            Approve {pending.length}
          </Button>
        ) : null}
      </div>
      {gs.map((g) => {
        const labels = [...g.labels].sort(
          (a, b) => order(a) - order(b) || b.confidence.score - a.confidence.score,
        );
        if (searching && !open && !labels.some((l) => l.match)) return null;
        return (
          <div key={g.name} className="flex flex-wrap items-center gap-1.5">
            <span className="w-24 shrink-0 text-[11px] text-muted-foreground">{g.name}</span>
            {(open ? labels : labels.slice(0, SHOWN)).map((l) => (
              <Chip key={l.id} l={l} onStatus={onStatus} />
            ))}
          </div>
        );
      })}
      {hidden > 0 || searching ? (
        <button
          type="button"
          className="text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setOpen(!open)}
        >
          {open ? "Show less" : `Show all ${row.labels.length}`}
        </button>
      ) : null}
    </li>
  );
}

function Chip({
  l,
  onStatus,
}: {
  l: GlossaryLabel;
  onStatus?: ((ids: string[], status: Decision) => void) | undefined;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${
        l.match ? "border-primary bg-primary/10 font-medium" : ""
      } ${
        l.trust === "blocked"
          ? "border-destructive/40 text-muted-foreground line-through"
          : l.trust === "approved"
            ? "border-primary/50"
            : l.trust === "suggested"
              ? "border-dashed border-border"
              : "border-border"
      }`}
      title={[
        `Confidence ${l.confidence.score}`,
        ...l.confidence.reasons.map(
          (r) => `${r.points > 0 && l.confidence.reasons[0] !== r ? "+" : ""}${r.points} ${r.why}`,
        ),
        ...(l.note ? [l.note] : []),
      ].join("\n")}
    >
      {l.text}
      {l.trust !== "blocked" ? (
        <span
          className={`num rounded px-1 text-[10px] ${
            l.confidence.score >= 75
              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              : l.confidence.score >= 50
                ? "bg-muted text-muted-foreground"
                : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
          }`}
        >
          {l.confidence.score}
        </span>
      ) : null}
      {onStatus && l.trust !== "approved" ? (
        <button
          type="button"
          aria-label={`Approve ${l.text}`}
          className="text-muted-foreground hover:text-primary"
          onClick={() => onStatus([l.id], "approved")}
        >
          <Check className="size-3" />
        </button>
      ) : null}
      {onStatus && l.trust !== "blocked" ? (
        <button
          type="button"
          aria-label={`Block ${l.text}`}
          className="text-muted-foreground hover:text-destructive"
          onClick={() => onStatus([l.id], "blocked")}
        >
          <Ban className="size-3" />
        </button>
      ) : null}
    </span>
  );
}

import { createFileRoute } from "@tanstack/react-router";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Ban, Check } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/ats";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addGlossaryFormFn, decideGlossaryFormFn, listGlossaryFn } from "@/lib/glossary.functions";

export const Route = createFileRoute("/glossary")({
  head: () => ({ meta: [{ title: "Glossary — search terms, abbreviations and languages" }] }),
  component: Glossary,
});

type Status = "all" | "suggested" | "approved" | "blocked";
type Source = "all" | "learned_miss" | "ai_expansion" | "person";

const VIEWS: { label: string; status: Status; source: Source }[] = [
  { label: "Learned from missed CVs", status: "suggested", source: "learned_miss" },
  { label: "All", status: "all", source: "all" },
  { label: "Approved", status: "approved", source: "all" },
  { label: "Blocked", status: "blocked", source: "all" },
];

const SOURCE_LABEL: Record<string, string> = {
  ai_expansion: "AI",
  learned_miss: "learned",
  person: "added",
  platform: "platform",
  ingest_mining: "mined",
};

function Glossary() {
  const qc = useQueryClient();
  const list = useServerFn(listGlossaryFn);
  const decide = useServerFn(decideGlossaryFormFn);
  const add = useServerFn(addGlossaryFormFn);
  const [view, setView] = useState(0);
  const [q, setQ] = useState("");
  const [draft, setDraft] = useState({ label: "", term: "", lang: "en" });
  const v = VIEWS[view]!;
  const data = useQuery({
    queryKey: ["glossary", v.status, v.source, q],
    queryFn: () => list({ data: { status: v.status, source: v.source, q } }),
    placeholderData: keepPreviousData,
  });
  const count = (status: string, source?: string) =>
    (data.data?.counts ?? [])
      .filter(
        (c) =>
          (status === "all" || c.status === status) &&
          (!source || source === "all" || c.source === source),
      )
      .reduce((s, c) => s + c.n, 0);

  async function setStatus(ids: string[], status: "approved" | "blocked" | "suggested") {
    try {
      await decide({ data: { ids, status } });
      void qc.invalidateQueries({ queryKey: ["glossary"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update");
    }
  }

  async function addForm() {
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
          {VIEWS.map((x, i) => (
            <Button
              key={x.label}
              size="sm"
              variant={i === view && !q.trim() ? "default" : "outline"}
              onClick={() => {
                setView(i);
                setQ("");
              }}
            >
              {x.label}
              <span className="num ml-1 opacity-70">{count(x.status, x.source)}</span>
            </Button>
          ))}
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search a requirement or term"
            className="ml-auto h-9 w-64"
          />
        </div>

        <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_5rem_auto] gap-2">
          <Input
            value={draft.label}
            onChange={(e) => setDraft({ ...draft, label: e.target.value })}
            placeholder="Requirement"
            className="h-9"
          />
          <Input
            value={draft.term}
            onChange={(e) => setDraft({ ...draft, term: e.target.value })}
            placeholder="Term"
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
            onClick={() => void addForm()}
          >
            Add
          </Button>
        </div>

        {q.trim() && data.data ? (
          <p className="text-sm text-muted-foreground">
            {data.data.rows.length} requirement{data.data.rows.length === 1 ? "" : "s"} with “
            {q.trim()}”
          </p>
        ) : null}
        <ul className="divide-y divide-border rounded-md border border-border">
          {(data.data?.rows ?? []).map((row) => (
            <ConceptRow
              key={row.conceptId}
              row={row}
              searching={!!q.trim()}
              onStatus={(ids, s) => void setStatus(ids, s)}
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

type Row = Awaited<ReturnType<typeof listGlossaryFn>>["rows"][number];
type Form = Row["forms"][number];

function ConceptRow({
  row,
  searching,
  onStatus,
}: {
  row: Row;
  searching: boolean;
  onStatus: (ids: string[], status: "approved" | "blocked" | "suggested") => void;
}) {
  const [open, setOpen] = useState(false);
  const pending = row.forms.filter((f) => f.status === "suggested" && f.source === "learned_miss");
  const order = (f: Form) =>
    (f.match ? 0 : 4) + (f.status === "approved" ? 0 : f.status === "blocked" ? 3 : 1);
  const langs = [...new Set(row.forms.map((f) => f.lang))].sort((a, b) =>
    a === "en" ? -1 : b === "en" ? 1 : a.localeCompare(b),
  );
  const hidden =
    row.forms.length -
    langs.reduce((n, l) => n + Math.min(SHOWN, row.forms.filter((f) => f.lang === l).length), 0);
  return (
    <li className="space-y-2 p-3">
      <div className="flex items-start justify-between gap-3">
        <span className="text-sm font-medium">{row.label}</span>
        {pending.length > 1 ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              onStatus(
                pending.map((f) => f.id),
                "approved",
              )
            }
          >
            Approve {pending.length} learned
          </Button>
        ) : null}
      </div>
      {langs.map((l) => {
        const forms = row.forms
          .filter((f) => f.lang === l)
          .sort((a, b) => order(a) - order(b) || b.evidence - a.evidence);
        const shown = open ? forms : forms.slice(0, SHOWN);
        if (searching && !open && !forms.some((f) => f.match)) return null;
        return (
          <div key={l} className="flex flex-wrap items-center gap-1.5">
            <span className="w-16 shrink-0 text-[11px] text-muted-foreground">{langName(l)}</span>
            {shown.map((f) => (
              <Chip key={f.id} f={f} onStatus={onStatus} />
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
          {open ? "Show less" : `Show all ${row.forms.length}`}
        </button>
      ) : null}
    </li>
  );
}

function Chip({
  f,
  onStatus,
}: {
  f: Form;
  onStatus: (ids: string[], status: "approved" | "blocked" | "suggested") => void;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${
        f.match ? "border-primary bg-primary/10 font-medium" : ""
      } ${
        f.status === "blocked"
          ? "border-destructive/40 text-muted-foreground line-through"
          : f.status === "approved"
            ? "border-primary/50"
            : "border-border"
      }`}
      title={`${SOURCE_LABEL[f.source] ?? f.source} · ${f.status} · seen ${f.evidence}×`}
    >
      {f.term}
      {f.source === "learned_miss" && f.status === "suggested" ? (
        <span className="text-[10px] text-amber-700">learned</span>
      ) : null}
      {f.status !== "approved" ? (
        <button
          type="button"
          aria-label={`Approve ${f.term}`}
          className="text-muted-foreground hover:text-primary"
          onClick={() => onStatus([f.id], "approved")}
        >
          <Check className="size-3" />
        </button>
      ) : null}
      {f.status !== "blocked" ? (
        <button
          type="button"
          aria-label={`Block ${f.term}`}
          className="text-muted-foreground hover:text-destructive"
          onClick={() => onStatus([f.id], "blocked")}
        >
          <Ban className="size-3" />
        </button>
      ) : null}
    </span>
  );
}

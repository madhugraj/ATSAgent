/**
 * The requisitions list's search, filters, sort and paging (TC-1, TC-42). The
 * page already holds the organisation's whole list, so this runs in the browser.
 */
export type RequisitionSort = "newest" | "oldest" | "title" | "status";

export const REQUISITION_SORTS: { value: RequisitionSort; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "title", label: "Title A–Z" },
  { value: "status", label: "Status" },
];

export const REQUISITIONS_PER_PAGE = 24;

/** Order of statuses when sorting by status: the approval path, then the ends. */
const STATUS_ORDER = [
  "draft",
  "changes_requested",
  "pending_dh",
  "pending_hr",
  "pending_cbo",
  "approved",
  "on_hold",
  "rejected",
  "closed",
];

type Row = {
  code: string;
  title: string;
  status: string;
  department_id: string | null;
  created_at: string;
};

export type RequisitionListOptions = {
  query: string;
  /** "all" or a status. */
  status: string;
  /** "all", "none" (no department) or a department id. */
  department: string;
  sort: RequisitionSort;
  page: number;
  perPage?: number;
};

export function listRequisitionPage<T extends Row>(
  rows: readonly T[],
  o: RequisitionListOptions,
): { rows: T[]; matched: number; total: number; page: number; pages: number } {
  const q = o.query.trim().toLowerCase();
  const matchedRows = rows.filter(
    (r) =>
      (!q || r.code.toLowerCase().includes(q) || r.title.toLowerCase().includes(q)) &&
      (o.status === "all" || r.status === o.status) &&
      (o.department === "all" ||
        (o.department === "none" ? !r.department_id : r.department_id === o.department)),
  );
  const time = (r: Row) => new Date(r.created_at).getTime() || 0;
  const rank = (s: string) => {
    const i = STATUS_ORDER.indexOf(s);
    return i === -1 ? STATUS_ORDER.length : i;
  };
  const sorted = [...matchedRows].sort((a, b) => {
    switch (o.sort) {
      case "oldest":
        return time(a) - time(b);
      case "title":
        return (
          a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) || time(b) - time(a)
        );
      case "status":
        return rank(a.status) - rank(b.status) || time(b) - time(a);
      default:
        return time(b) - time(a);
    }
  });
  const perPage = Math.max(1, o.perPage ?? REQUISITIONS_PER_PAGE);
  const pages = Math.max(1, Math.ceil(sorted.length / perPage));
  const page = Math.min(Math.max(1, Math.floor(o.page) || 1), pages);
  return {
    rows: sorted.slice((page - 1) * perPage, page * perPage),
    matched: sorted.length,
    total: rows.length,
    page,
    pages,
  };
}

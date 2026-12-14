import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Bot, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { AGENT_READY_STATUSES } from "@/lib/desk-agent-ready";
import { startDeskFromRequisition } from "@/lib/hiring-desk.functions";

/** Opens (or reopens) the hiring-desk thread for an existing requisition. */
export function HandToAgentsButton({
  requisitionId,
  status,
  variant = "outline",
}: {
  requisitionId: string;
  status: string;
  variant?: "outline" | "default";
}) {
  const start = useServerFn(startDeskFromRequisition);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (!AGENT_READY_STATUSES.includes(status)) return null;

  async function go() {
    setBusy(true);
    try {
      const { id } = await start({ data: { requisitionId } });
      void qc.invalidateQueries({ queryKey: ["desk_list"] });
      await navigate({ to: "/desk", search: { c: id } });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not hand the role to the agents.");
      setBusy(false);
    }
  }

  return (
    <Button variant={variant} onClick={() => void go()} disabled={busy}>
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Bot className="size-4" />}
      Hand to agents
    </Button>
  );
}

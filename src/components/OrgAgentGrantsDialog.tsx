/**
 * Platform super admin: which stock agents one organisation may run. Agents
 * not granted show as locked on the organisation's Agent settings page and
 * cannot run there (src/server/agents/grants.server.ts).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { readOrgAgentGrants, setOrgAgentGrant } from "@/lib/platform.functions";

const SOURCE: Record<string, string> = {
  always: "Always available",
  workflow: "Used by a granted workflow",
  voice_guard: "Reviews the phone agents",
};

export function OrgAgentGrantsDialog({
  org,
  onClose,
}: {
  org: { id: string; name: string } | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const read = useServerFn(readOrgAgentGrants);
  const set = useServerFn(setOrgAgentGrant);
  const [busy, setBusy] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["platform_org_agent_grants", org?.id],
    queryFn: () => read({ data: { orgId: org!.id } }),
    enabled: Boolean(org?.id),
  });
  const d = q.data;

  async function change(types: string[], granted: boolean) {
    setBusy(types.join(","));
    try {
      for (const agentType of types) await set({ data: { orgId: org!.id, agentType, granted } });
      await qc.invalidateQueries({ queryKey: ["platform_org_agent_grants", org!.id] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not change the agent");
    } finally {
      setBusy(null);
    }
  }

  const granted = d?.agents.filter((a) => a.source).length ?? 0;
  const missingStandard =
    d?.standard.filter((t) => !d.agents.find((a) => a.type === t)?.source) ?? [];

  return (
    <Dialog open={Boolean(org)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Agents — {org?.name}</DialogTitle>
          <DialogDescription>
            {d ? `${granted} of ${d.agents.length} agents available` : "Loading…"}
          </DialogDescription>
        </DialogHeader>
        {d && missingStandard.length ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void change(missingStandard, true)}
          >
            Grant the standard hiring set ({missingStandard.length})
          </Button>
        ) : null}
        <ul className="divide-y divide-border">
          {d?.agents.map((a) => {
            const fixed = a.source !== null && a.source !== "platform";
            return (
              <li key={a.type} className="flex items-start gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{a.label}</span>
                    {a.switchedOn && a.source ? <Badge variant="secondary">On</Badge> : null}
                    {fixed ? <Badge variant="outline">{SOURCE[a.source!]}</Badge> : null}
                  </div>
                  <p className="text-xs text-muted-foreground">{a.description}</p>
                </div>
                <Switch
                  checked={a.source !== null}
                  disabled={fixed || busy !== null}
                  onCheckedChange={(v) => void change([a.type], v)}
                  aria-label={`${a.label} available`}
                />
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

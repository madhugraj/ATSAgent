/**
 * Platform "SOC 2 controls" — platform super admins only, the same rule as the
 * rest of the Platform tab. The content is docs/security/soc2-controls.md as
 * built into this release (src/server/soc2-controls.server.ts).
 */
import { createServerFn } from "@tanstack/react-start";

import { requirePlatformAdmin } from "./auth.middleware";

export type {
  Soc2Control,
  Soc2Controls,
  Soc2ControlStatus,
  Soc2Criterion,
  Soc2Exception,
  Soc2Meta,
  Soc2Narrative,
} from "./soc2-controls";

export const platformSoc2Controls = createServerFn({ method: "POST" })
  .middleware([requirePlatformAdmin])
  .handler(async () => {
    const { soc2ControlsData } = await import("../server/soc2-controls.server");
    return soc2ControlsData();
  });

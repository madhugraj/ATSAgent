/**
 * Platform "SOC 2 status" — platform super admins only, the same rule as the
 * rest of the Platform tab. The content is docs/security/soc2-status.md as
 * built into this release (src/server/soc2-status.server.ts).
 */
import { createServerFn } from "@tanstack/react-start";

import { requirePlatformAdmin } from "./auth.middleware";

export type { Soc2Section, Soc2Status } from "./soc2-status";

export const platformSoc2Status = createServerFn({ method: "POST" })
  .middleware([requirePlatformAdmin])
  .handler(async () => {
    const { soc2StatusData } = await import("../server/soc2-status.server");
    return soc2StatusData();
  });

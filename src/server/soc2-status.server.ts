/**
 * The SOC 2 status document, bundled into the server build at build time (the
 * runtime image carries only .output, not docs/). Server-only: the document
 * names internal systems and open gaps, so it reaches the browser only through
 * the super-admin server function in src/lib/platform-soc2.functions.ts.
 */
import document from "../../docs/security/soc2-status.md?raw";

import { parseSoc2Status, type Soc2Status } from "../lib/soc2-status";

export function soc2StatusData(): Soc2Status {
  return parseSoc2Status(document);
}

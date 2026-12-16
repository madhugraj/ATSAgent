/**
 * The SOC 2 control description, bundled into the server build at build time
 * (the runtime image carries only .output, not docs/). Server-only: the
 * document is confidential to Yavar AI and its auditors, so it reaches the
 * browser only through the super-admin server function in
 * src/lib/platform-soc2.functions.ts.
 */
import document from "../../docs/security/soc2-controls.md?raw";

import { parseSoc2Controls, type Soc2Controls } from "../lib/soc2-controls";

export function soc2ControlsData(): Soc2Controls {
  return parseSoc2Controls(document);
}

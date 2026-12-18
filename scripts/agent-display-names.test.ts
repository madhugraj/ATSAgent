/**
 * People never see an agent's internal type id ("panel_l3"): every agent has a
 * label, old messages are read with it, and no code falls back to the id.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Glob } from "bun";

import { AGENT_CATALOG, agentDisplayName } from "../src/lib/agents.catalog";
import { withAgentNames } from "../src/server/desk/desk.server";

describe("agent display names", () => {
  test("every catalog agent shows its label, never its id", () => {
    for (const a of AGENT_CATALOG) {
      expect(agentDisplayName(a.type)).toBe(a.label);
      expect(agentDisplayName(a.type)).not.toContain("_");
    }
    expect(agentDisplayName("panel_l3")).toBe("L3 panel agent");
  });

  test("an unknown agent reads as its saved name or 'the agent', not the id", () => {
    expect(agentDisplayName("studio:abc", "Market scout")).toBe("Market scout");
    expect(agentDisplayName("studio:abc")).toBe("the agent");
    expect(agentDisplayName(null)).toBe("the agent");
  });

  test("messages saved with the id read with the label", () => {
    expect(withAgentNames("The panel_l1 agent stopped: the AI model…")).toBe(
      "The L1 panel agent stopped: the AI model…",
    );
    expect(withAgentNames("the panel_l3 agent is busy")).toBe("the L3 panel agent is busy");
    expect(withAgentNames("The made_up agent stopped")).toBe("The made_up agent stopped");
    expect(withAgentNames("Trying the panel_l1 again.")).toBe("Trying the L1 panel agent again.");
    expect(withAgentNames("Now: panel_l3 is working")).toBe("Now: L3 panel agent is working");
    expect(withAgentNames("score_band stays as it is")).toBe("score_band stays as it is");
  });

  test("no screen or desk message falls back to the raw agent type", () => {
    const raw = /\[\s*([\w.]*agentType|type|t)\s*\]\s*\?\?\s*\1\b/;
    const offenders: string[] = [];
    for (const f of new Glob("src/**/*.{ts,tsx}").scanSync(".")) {
      if (f.includes(".test.")) continue;
      readFileSync(f, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (
            (/AGENT_(LABEL|TITLE|NAME)\[/.test(line) && raw.test(line)) ||
            // `label || x.agentType`: the id as a display fallback.
            /\|\|\s*[\w.?]*\.agentType\s*(\|\||[;)]|$)/.test(line)
          )
            offenders.push(`${f}:${i + 1}`);
        });
    }
    expect(offenders).toEqual([]);
  });
});

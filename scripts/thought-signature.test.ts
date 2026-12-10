/** Saved Gemini thought signatures are swapped for the provider's stand-in when they can no longer match. */
import { describe, expect, test } from "bun:test";
import {
  SKIP_THOUGHT_SIGNATURE,
  isThoughtSignatureError,
  withSkippedSignatures,
  type AgentMessage,
} from "../src/lib/ai-gateway.server";

describe("thought signatures", () => {
  test("recognises the provider's rejection", () => {
    expect(isThoughtSignatureError("Invalid thought signature.")).toBe(true);
    expect(isThoughtSignatureError("Missing thought_signature in function call")).toBe(true);
    expect(isThoughtSignatureError("quota exceeded")).toBe(false);
    expect(isThoughtSignatureError(undefined)).toBe(false);
  });

  test("replaces only signatures that were saved", () => {
    const messages: AgentMessage[] = [
      { role: "user", content: "go" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "1", name: "a", args: {}, signature: "real" },
          { id: "2", name: "b", args: {} },
        ],
      },
      { role: "tool", toolCallId: "1", name: "a", content: "{}" },
    ];
    const out = withSkippedSignatures(messages);
    const calls = (out[1] as Extract<AgentMessage, { role: "assistant" }>).toolCalls!;
    expect(calls[0]!.signature).toBe(SKIP_THOUGHT_SIGNATURE);
    expect(calls[1]!.signature).toBeUndefined();
    expect(out[0]).toBe(messages[0]!);
    expect(
      (messages[1] as Extract<AgentMessage, { role: "assistant" }>).toolCalls![0]!.signature,
    ).toBe("real");
  });
});

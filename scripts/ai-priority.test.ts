import { expect, test } from "bun:test";

import {
  BULK_SLOTS,
  BUSY_BULK_SLOTS,
  aiPrioritySnapshot,
  asBulkWork,
  withAiPriority,
} from "../src/server/ai-priority";

const gate = () => {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

test("bulk calls are capped per organisation; interactive calls never wait", async () => {
  const org = `org-${Date.now()}`;
  const g = gate();
  let running = 0;
  let peak = 0;
  const bulkCall = () =>
    withAiPriority(org, async () => {
      running++;
      peak = Math.max(peak, running);
      await g.p;
      running--;
    });
  const bulk = asBulkWork(() => Promise.all(Array.from({ length: 10 }, bulkCall)));
  await tick();
  expect(aiPrioritySnapshot(org)).toEqual({
    bulk: BULK_SLOTS,
    interactive: 0,
    waiting: 10 - BULK_SLOTS,
  });
  // An interactive call goes straight through.
  expect(await withAiPriority(org, async () => "now")).toBe("now");
  g.open();
  await bulk;
  expect(peak).toBe(BULK_SLOTS);
  expect(aiPrioritySnapshot(org)).toBeNull();
});

test("while a person's call is in flight, bulk drops to the busy cap", async () => {
  const org = `org-busy-${Date.now()}`;
  const human = gate();
  const bulkGate = gate();
  const interactive = withAiPriority(org, () => human.p);
  let running = 0;
  let peak = 0;
  const bulk = asBulkWork(() =>
    Promise.all(
      Array.from({ length: 5 }, () =>
        withAiPriority(org, async () => {
          running++;
          peak = Math.max(peak, running);
          await bulkGate.p;
          running--;
        }),
      ),
    ),
  );
  await tick();
  expect(aiPrioritySnapshot(org)!.bulk).toBe(BUSY_BULK_SLOTS);
  human.open();
  await interactive;
  await tick();
  // Freed: more bulk work starts once nobody is waiting on the provider.
  expect(aiPrioritySnapshot(org)!.bulk).toBe(5);
  bulkGate.open();
  await bulk;
  expect(peak).toBe(5);
});

test("other organisations are unaffected", async () => {
  const a = `org-a-${Date.now()}`;
  const g = gate();
  const bulk = asBulkWork(() =>
    Promise.all(Array.from({ length: BULK_SLOTS + 2 }, () => withAiPriority(a, () => g.p))),
  );
  await tick();
  expect(await asBulkWork(() => withAiPriority(`org-b-${Date.now()}`, async () => 1))).toBe(1);
  g.open();
  await bulk;
});

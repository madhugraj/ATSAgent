import { and, eq } from "drizzle-orm";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { db } from "../server/db";
import { aiSettings } from "@db/schema";
import { assertRole, requireOrg, requireRole } from "./auth.middleware";

const Provider = z.enum(["openai", "anthropic", "google"]);

const SaveInput = z.object({
  provider: Provider,
  model: z.string().min(1).max(120),
  /** Blank keeps the stored key. */
  apiKey: z.string().default(""),
  /** Secondary provider used when the primary fails; null turns fallback off. Omitted = unchanged. */
  fallbackProvider: Provider.nullable().optional(),
  fallbackModel: z.string().max(120).nullable().optional(),
  /** Key for the secondary provider. Blank keeps the stored key. */
  fallbackApiKey: z.string().default(""),
});

/** Current model setting plus which bring-your-own keys are stored. */
export const getAiSettings = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    await assertRole(
      context.userId,
      context.orgId,
      ["hr_head", "president_cbo"],
      "Only the organisation owner, the HR head or the CBO can see the integration settings.",
    );
    const { DEFAULT_MODEL, hasProviderKey } = await import("./ai-gateway.server");
    const [data] = await db
      .select({
        provider: aiSettings.provider,
        model: aiSettings.model,
        lastTestStatus: aiSettings.lastTestStatus,
        lastTestMessage: aiSettings.lastTestMessage,
        lastTestedAt: aiSettings.lastTestedAt,
        monthlyTokenCap: aiSettings.monthlyTokenCap,
        dailyScoresPerRequisition: aiSettings.dailyScoresPerRequisition,
        fallbackProvider: aiSettings.fallbackProvider,
        fallbackModel: aiSettings.fallbackModel,
      })
      .from(aiSettings)
      .where(eq(aiSettings.orgId, context.orgId))
      .limit(1);

    return {
      provider: (data?.provider ?? "openai") as z.infer<typeof Provider>,
      model: data?.model ?? DEFAULT_MODEL.openai,
      fallback_provider: (data?.fallbackProvider ?? null) as z.infer<typeof Provider> | null,
      fallback_model: data?.fallbackModel ?? null,
      last_test_status: data?.lastTestStatus ?? "untested",
      last_test_message: data?.lastTestMessage ?? null,
      last_tested_at: data?.lastTestedAt ? data.lastTestedAt.toISOString() : null,
      // The model's published price on file (hiring cost uses it unless your own rates are set).
      list_price: await (async () => {
        const { priceEntry } = await import("../server/ai-pricing");
        const e = priceEntry(data?.provider ?? "openai", data?.model ?? DEFAULT_MODEL.openai);
        return e
          ? {
              currency: e.currency,
              basis: e.basis,
              periods: e.periods,
              source: e.source,
              checkedOn: e.checkedOn,
            }
          : null;
      })(),
      keys: {
        openai: await hasProviderKey(context.orgId, "openai"),
        anthropic: await hasProviderKey(context.orgId, "anthropic"),
        google: await hasProviderKey(context.orgId, "google"),
      },
      // Denial-of-wallet limits (migration 0064) and this month's use against them.
      limits: {
        monthly_token_cap: data?.monthlyTokenCap ?? null,
        daily_scores_per_requisition: data?.dailyScoresPerRequisition ?? null,
        month_tokens_used: await (async () => {
          const { monthTokensUsed } = await import("../server/ai-spend-cap");
          return monthTokensUsed(context.orgId);
        })(),
      },
      // Phone screening's AI voice: booleans only, never the credential.
      voice: await (async () => {
        const { voiceCredentialStatus } = await import("./ai-gateway.server");
        return voiceCredentialStatus(context.orgId);
      })(),
    };
  });

export const saveAiSettings = createServerFn({ method: "POST" })
  .middleware([requireRole("hr_head")])
  .validator((data: unknown) => SaveInput.parse(data))
  .handler(async ({ data, context }) => {
    const { writeProviderKey } = await import("./ai-gateway.server");
    if (data.apiKey.trim()) await writeProviderKey(context.orgId, data.provider, data.apiKey);
    if (data.fallbackProvider && data.fallbackApiKey.trim())
      await writeProviderKey(context.orgId, data.fallbackProvider, data.fallbackApiKey);

    const [existing] = await db
      .select({ id: aiSettings.id })
      .from(aiSettings)
      .where(eq(aiSettings.orgId, context.orgId))
      .limit(1);
    const payload = {
      provider: data.provider,
      model: data.model.trim(),
      ...(data.fallbackProvider !== undefined
        ? {
            fallbackProvider: data.fallbackProvider,
            fallbackModel: data.fallbackProvider ? data.fallbackModel?.trim() || null : null,
          }
        : {}),
      updatedAt: new Date(),
    };
    if (existing) {
      await db.update(aiSettings).set(payload).where(eq(aiSettings.id, existing.id));
    } else {
      await db.insert(aiSettings).values({ ...payload, orgId: context.orgId, singleton: true });
    }
    const { writeAudit } = await import("../server/audit");
    await writeAudit({
      actor: context.memberEmail,
      actorUserId: context.userId,
      orgId: context.orgId,
      action: "ai.settings.save",
      entityType: "ai_settings",
      detail: {
        provider: data.provider,
        model: data.model,
        keyChanged: Boolean(data.apiKey.trim()),
        ...(data.fallbackProvider !== undefined
          ? {
              fallbackProvider: data.fallbackProvider,
              fallbackModel: data.fallbackModel ?? null,
              fallbackKeyChanged: Boolean(data.fallbackProvider && data.fallbackApiKey.trim()),
            }
          : {}),
      },
    });
    return { ok: true };
  });

const LimitsInput = z.object({
  /** Null removes the cap. */
  monthlyTokenCap: z.number().int().min(10_000).max(1_000_000_000_000).nullable(),
  dailyScoresPerRequisition: z.number().int().min(1).max(100_000).nullable(),
});

/** Set the organisation's AI spend limits (docs/guardrails.md, P1-2). HR head; audited. */
export const saveAiLimits = createServerFn({ method: "POST" })
  .middleware([requireRole("hr_head")])
  .validator((data: unknown) => LimitsInput.parse(data))
  .handler(async ({ data, context }) => {
    const [existing] = await db
      .select({
        id: aiSettings.id,
        monthlyTokenCap: aiSettings.monthlyTokenCap,
        dailyScoresPerRequisition: aiSettings.dailyScoresPerRequisition,
      })
      .from(aiSettings)
      .where(eq(aiSettings.orgId, context.orgId))
      .limit(1);
    const payload = {
      monthlyTokenCap: data.monthlyTokenCap,
      dailyScoresPerRequisition: data.dailyScoresPerRequisition,
      updatedAt: new Date(),
    };
    if (existing) {
      await db
        .update(aiSettings)
        .set(payload)
        .where(and(eq(aiSettings.id, existing.id), eq(aiSettings.orgId, context.orgId)));
    } else {
      await db.insert(aiSettings).values({ ...payload, orgId: context.orgId, singleton: true });
    }
    const { clearSpendCapCache } = await import("../server/ai-spend-cap");
    clearSpendCapCache(context.orgId);
    const { writeAudit } = await import("../server/audit");
    await writeAudit({
      actor: context.memberEmail,
      actorUserId: context.userId,
      orgId: context.orgId,
      action: "ai.limits.save",
      entityType: "ai_settings",
      detail: {
        from: {
          monthlyTokenCap: existing?.monthlyTokenCap ?? null,
          dailyScoresPerRequisition: existing?.dailyScoresPerRequisition ?? null,
        },
        to: data,
      },
    });
    return { ok: true };
  });

export const removeAiKey = createServerFn({ method: "POST" })
  .middleware([requireRole("hr_head")])
  .validator((data: unknown) => z.object({ provider: Provider }).parse(data))
  .handler(async ({ data, context }) => {
    const { clearProviderKey } = await import("./ai-gateway.server");
    await clearProviderKey(context.orgId, data.provider);
    const { writeAudit } = await import("../server/audit");
    await writeAudit({
      actor: context.memberEmail,
      actorUserId: context.userId,
      orgId: context.orgId,
      action: "ai.key.remove",
      entityType: "ai_provider_credentials",
      detail: { provider: data.provider },
    });
    return { ok: true };
  });

const TestInput = z
  .object({
    /** Test what is on screen instead of what is saved. */
    provider: Provider.optional(),
    model: z.string().max(120).optional(),
    apiKey: z.string().optional(),
    /** Testing the secondary (fallback) provider: the primary's test status is left alone. */
    secondary: z.boolean().optional(),
  })
  .optional();

/** Fire a tiny real completion at the chosen (or saved) provider/model and record the outcome. */
export const testAiModel = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((data: unknown) => TestInput.parse(data))
  .handler(async ({ context, data }) => {
    const { aiJson, resolveAiConfig, resolveVertex, readProviderKey, DEFAULT_MODEL } =
      await import("./ai-gateway.server");
    let cfg = await resolveAiConfig(context.orgId);
    if (data && (data.provider || data.model || data.apiKey !== undefined)) {
      const provider = data.provider ?? cfg.provider;
      const model = data.model?.trim() || DEFAULT_MODEL[provider];
      const apiKey = data.apiKey?.trim() || (await readProviderKey(context.orgId, provider));
      // Test the route real calls take: Google models through Vertex AI when it is available.
      const vertex = provider === "google" ? await resolveVertex(context.orgId) : null;
      cfg = vertex ? { provider, model, apiKey, vertex } : { provider, model, apiKey };
    }
    const started = Date.now();
    const res = await aiJson<{ ok: boolean }>({
      system: 'Reply with exactly {"ok": true} and nothing else.',
      prompt: "connection test",
      config: cfg,
      orgId: context.orgId,
      feature: "model_test",
    });

    const outcome = res.ok
      ? {
          status: "ok",
          message: `${cfg.provider} · ${cfg.model} responded in ${Date.now() - started}ms.`,
        }
      : { status: "failed", message: res.message };

    if (data?.secondary) return outcome;
    const stamp = {
      lastTestStatus: outcome.status,
      lastTestMessage: outcome.message,
      lastTestedAt: new Date(),
    };
    const [existing] = await db
      .select({ id: aiSettings.id })
      .from(aiSettings)
      .where(eq(aiSettings.orgId, context.orgId))
      .limit(1);
    if (existing) {
      await db.update(aiSettings).set(stamp).where(eq(aiSettings.id, existing.id));
    } else {
      await db.insert(aiSettings).values({
        orgId: context.orgId,
        singleton: true,
        provider: cfg.provider,
        model: cfg.model,
        ...stamp,
      });
    }
    return outcome;
  });

/**
 * The models the organisation's stored key (or a key typed on screen, not yet
 * saved) can use for a provider, newest first, from the provider's own list.
 */
export const listAiModels = createServerFn({ method: "POST" })
  .middleware([requireRole("hr_head")])
  .validator((data: unknown) =>
    z.object({ provider: Provider, apiKey: z.string().max(400).optional() }).parse(data),
  )
  .handler(async ({ data, context }) => {
    const { listProviderModels, readProviderKey } = await import("./ai-gateway.server");
    const key = data.apiKey?.trim() || (await readProviderKey(context.orgId, data.provider));
    return { models: await listProviderModels(data.provider, key) };
  });

import { describe, expect, it } from "vitest";
import { aiBlockMessage, buildModelParams, calculateCredits, insufficientMessage, studioBlock, summarizeGenerations, type PricingModel } from "@/lib/ai-studio-rules";
import { verifyWebhookSignature } from "@/lib/higgsfield.server";

const base: PricingModel = { pricing_method: "fixed", base_credits: 150, min_credits: 1, duration_multipliers: { "10": 2 }, resolution_multipliers: { "4K": 1.5 }, audio_multiplier: 1.2, reference_adjustment: 10, charge_per_output: false, markup_percent: 0, params_schema: [{ key: "image_url", label: "Reference image", type: "image_url" }] };

describe("credit pricing", () => {
  it("charges the model's fixed price", () => expect(calculateCredits(base, {})).toEqual({ ok: true, credits: 150 }));
  it("makes a 10-second video cost more than a 5-second one", () => {
    expect(calculateCredits(base, { duration: 5 })).toEqual({ ok: true, credits: 150 });
    expect(calculateCredits(base, { duration: 10 })).toEqual({ ok: true, credits: 300 });
  });
  it("applies resolution, audio and reference adjustments and rounds up", () => {
    expect(calculateCredits(base, { resolution: "4K", generate_audio: true, image_url: "https://x/y.png" })).toEqual({ ok: true, credits: Math.ceil(150 * 1.5 * 1.2 + 10) });
  });
  it("charges per output image when configured", () => expect(calculateCredits({ ...base, charge_per_output: true }, { num_images: 3 })).toEqual({ ok: true, credits: 450 }));
  it("enforces the minimum charge", () => expect(calculateCredits({ ...base, base_credits: 2, min_credits: 20 }, {})).toEqual({ ok: true, credits: 20 }));
  it("blocks unpriced models", () => expect(calculateCredits({ ...base, base_credits: null }, {}).ok).toBe(false));
  it("cost-based: rounds up provider cost × rate × markup", () => {
    expect(calculateCredits({ ...base, pricing_method: "cost_based", markup_percent: 20 }, {}, { providerCostUsd: 0.094, creditsPerUsd: 100 })).toEqual({ ok: true, credits: 12 });
  });
  it("cost-based: blocks without a verified estimate or rate", () => {
    expect(calculateCredits({ ...base, pricing_method: "cost_based" }, {}, { providerCostUsd: null, creditsPerUsd: 100 }).ok).toBe(false);
    expect(calculateCredits({ ...base, pricing_method: "cost_based" }, {}, { providerCostUsd: 1, creditsPerUsd: null }).ok).toBe(false);
  });
});

describe("model settings", () => {
  const fields = [{ key: "duration", label: "Duration", type: "select" as const, options: [5, 10], default: 5 }, { key: "image_url", label: "Reference image", type: "image_url" as const, required: true }];
  it("rejects settings the model does not document", () => expect(buildModelParams(fields, { duration: 5, image_url: "https://a/b.png", seed: 1 }).ok).toBe(false));
  it("rejects unsupported option values", () => expect(buildModelParams(fields, { duration: 7, image_url: "https://a/b.png" }).ok).toBe(false));
  it("requires required inputs", () => expect(buildModelParams(fields, { duration: 5 }).ok).toBe(false));
  it("keeps the documented value type", () => expect(buildModelParams(fields, { duration: "10", image_url: "https://a/b.png" })).toEqual({ ok: true, params: { duration: 10, image_url: "https://a/b.png" } }));
});

describe("studio access", () => {
  const ok = { integrationEnabled: true, emergencyStop: false, accessStatus: "enabled", subscriptionStatus: "active", subscriptionEnd: null, walletStatus: "active", balance: 100, memberAllowed: true };
  it("allows an enabled, subscribed workspace with credits", () => expect(studioBlock(ok)).toBeNull());
  it("global emergency stop blocks every workspace", () => expect(studioBlock({ ...ok, emergencyStop: true })).toBe("AI_GLOBAL_DISABLED"));
  it("disabled workspace access blocks generation", () => expect(studioBlock({ ...ok, accessStatus: "disabled" })).toBe("AI_ACCESS_DISABLED"));
  it("expired subscription blocks generation", () => expect(studioBlock({ ...ok, subscriptionEnd: "2020-01-01T00:00:00Z" })).toBe("AI_SUBSCRIPTION_INACTIVE"));
  it("zero balance blocks generation", () => expect(studioBlock({ ...ok, balance: 0 })).toBe("AI_CREDITS_EXHAUSTED"));
  it("uses the exact insufficient-credits message", () => expect(insufficientMessage(100, 150)).toBe("Insufficient AI Credits. Your balance is 100 credits, but this generation requires 150 credits. Please upgrade your plan or contact Bedifly."));
  it("maps database limit codes to client messages", () => expect(aiBlockMessage("AI_DAILY_LIMIT").status).toBe(429));
});

describe("financial summary", () => {
  it("counts provider cost only for billed work and separates refunds", () => {
    const s = summarizeGenerations([
      { generation_type: "image", status: "completed", credits_reserved: 30, credits_refunded: 0, provider_cost_estimate_usd: 0.1, provider_billed: true },
      { generation_type: "video", status: "failed", credits_reserved: 300, credits_refunded: 300, provider_cost_estimate_usd: 1, provider_billed: false },
    ]);
    expect(s.creditsUsed).toBe(30);
    expect(s.creditsRefunded).toBe(300);
    expect(s.estimatedCostUsd).toBeCloseTo(0.1);
  });
});

describe("webhook signatures", () => {
  it("accepts a valid Standard Webhooks signature and rejects tampering or stale timestamps", async () => {
    const secret = `whsec_${btoa("test-secret-key-123")}`;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("test-secret-key-123"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const body = '{"request_id":"r1","status":"completed"}';
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`msg1.1000.${body}`)));
    const signature = `v1,${btoa(String.fromCharCode(...mac))}`;
    expect(await verifyWebhookSignature(secret, { id: "msg1", timestamp: "1000", signature }, body, 1000)).toBe(true);
    expect(await verifyWebhookSignature(secret, { id: "msg1", timestamp: "1000", signature }, body + " ", 1000)).toBe(false);
    expect(await verifyWebhookSignature(secret, { id: "msg1", timestamp: "1000", signature }, body, 2000)).toBe(false);
  });
});

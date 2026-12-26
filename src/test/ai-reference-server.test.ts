import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAiAction } from "@/lib/ai-studio.server";
import { ProviderError } from "@/lib/higgsfield.server";

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), signed: vi.fn(), estimate: vi.fn(), submit: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: mocks.from, rpc: mocks.rpc, storage: { from: () => ({ createSignedUrl: mocks.signed }) } } }));
vi.mock("@/lib/higgsfield.server", async (original) => ({ ...await original<typeof import("@/lib/higgsfield.server")>(), providerConfigured: () => true, estimateCost: mocks.estimate, submitGeneration: mocks.submit }));
const org = "4adcfdc8-2bc1-415a-99b5-03e88b4396b4";
const other = "7f0f87ad-39b4-46f1-a476-83641f53818a";
const modelId = "88888888-8888-4888-8888-888888888888";
const mediaId = "99999999-9999-4999-8999-999999999999";
const genId = "77777777-7777-4777-8777-777777777777";
const endpoint = "bytedance/seedance-2.0/text-to-video";
const model = { id: modelId, enabled: true, endpoint_path: endpoint, generation_type: "video", name: "Seedance", pricing_method: "fixed", base_credits: 100, min_credits: 1, duration_multipliers: {}, resolution_multipliers: {}, audio_multiplier: 1, reference_adjustment: 0, charge_per_output: false, markup_percent: 0, provider_cost_estimate_usd: null, params_schema: [{ key: "duration", label: "Duration", type: "number", default: 5 }], reference_settings: { enabled: true, image: true, video: true, audio: true, maxCount: 15, formats: ["image/png"] } };
const caller = { userId: modelId, assuranceLevel: "aal1", supabase: { rpc: vi.fn(async (name: string, args?: Record<string, string>) => ({ data: name === "is_org_member" ? args?.["_organization_id"] === org : name === "is_org_admin", error: null })) } } as never;
let rows: Record<string, Record<string, unknown>[]>;
function query(table: string) {
  let selected = rows[table] ?? [];
  let single = false;
  const chain = {
    select: () => chain,
    eq: (key: string, value: unknown) => { selected = selected.filter((r) => r[key] === value); return chain; },
    in: (key: string, values: unknown[]) => { selected = selected.filter((r) => values.includes(r[key])); return chain; },
    is: (key: string, value: unknown) => { selected = selected.filter((r) => (r[key] ?? null) === value); return chain; },
    single: () => { single = true; return chain; }, maybeSingle: () => { single = true; return chain; },
    update: (patch: Record<string, unknown>) => { selected.forEach((r) => Object.assign(r, patch)); return chain; },
    then: (resolve: (r: unknown) => unknown) => Promise.resolve({ data: single ? selected[0] ?? null : selected, error: null }).then(resolve),
  };
  return chain;
}
const input = { organizationId: org, modelId, prompt: "Test scene", params: { duration: 5 }, videoMode: "reference-to-video", referenceIds: [mediaId] };

describe("authorized reference request mapping", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rows = { ai_models: [{ ...model }], ai_media: [{ id: mediaId, organization_id: org, media_type: "image", mime_type: "image/png", file_name: "test.png", size_bytes: 100, storage_path: `${org}/references/${mediaId}` }], ai_global_settings: [{ id: true, credits_per_usd: 100 }], ai_credit_buckets: [{ organization_id: org, kind: "bonus", remaining: 1000, granted: 1000 }], ai_workspace_access: [], ai_generations: [] };
    mocks.from.mockImplementation(query);
    mocks.signed.mockResolvedValue({ data: { signedUrl: "https://private.test/signed-image" }, error: null });
    mocks.estimate.mockResolvedValue(1);
  });
  it("quotes the official reference endpoint with only authorized, server-signed arrays", async () => {
    const result = await runAiAction("quote", caller, input);
    expect(result).toMatchObject({ priced: true, credits: 100 });
    expect(mocks.signed).toHaveBeenCalledWith(`${org}/references/${mediaId}`, 604800);
    expect(mocks.estimate).toHaveBeenCalledWith("bytedance/seedance-2.0/reference-to-video", { prompt: "Test scene", duration: 5, image_urls: ["https://private.test/signed-image"] });
  });
  it("cannot use another workspace's media ID even when the user belongs to the requesting workspace", async () => {
    rows["ai_media"]![0]!["organization_id"] = other;
    await expect(runAiAction("quote", caller, input)).rejects.toMatchObject({ status: 403 });
    expect(mocks.signed).not.toHaveBeenCalled(); expect(mocks.estimate).not.toHaveBeenCalled();
  });
  it("rejects client URLs and mixed frame inputs", async () => {
    await expect(runAiAction("quote", caller, { ...input, params: { image_urls: ["https://other.test/x"] } })).rejects.toMatchObject({ status: 400 });
    expect(mocks.signed).not.toHaveBeenCalled();
  });
  it("keeps text-to-video payload unchanged", async () => {
    await runAiAction("quote", caller, { ...input, videoMode: "text-to-video", referenceIds: [] });
    expect(mocks.estimate).toHaveBeenCalledWith(endpoint, { prompt: "Test scene", duration: 5 });
  });
  it("reserves in the existing queue with an atomic mode marker, then submits with the stored endpoint and idempotency key", async () => {
    const key = "66666666-6666-4666-8666-666666666666";
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "ai_reserve_generation") {
        const params = { ...args["_params"] as Record<string, unknown> }; delete params["__video_mode"];
        rows["ai_generations"] = [{ id: genId, organization_id: org, model_name: "Seedance", generation_type: "video", status: "reserved", prompt: "Test scene", params, endpoint_path: "bytedance/seedance-2.0/reference-to-video", idempotency_key: key, credits_reserved: 100, credits_refunded: 0 }];
        return { data: genId, error: null };
      }
      return { data: null, error: null };
    });
    mocks.submit.mockResolvedValue({ requestId: "provider-1", status: "queued" });
    const result = await runAiAction("generate", caller, { ...input, idempotencyKey: key, confirmedCredits: 100 });
    expect(result).toMatchObject({ generation: { status: "queued", creditsReserved: 100 } });
    expect(mocks.rpc).toHaveBeenCalledWith("ai_reserve_generation", expect.objectContaining({ _model_id: modelId, _params: { duration: 5, image_urls: ["https://private.test/signed-image"], __video_mode: "reference-to-video" } }));
    expect(mocks.submit).toHaveBeenCalledWith("bytedance/seedance-2.0/reference-to-video", { prompt: "Test scene", duration: 5, image_urls: ["https://private.test/signed-image"] }, key, null);
  });
  it("keeps automatic refunds on provider rejection in the original settlement function", async () => {
    const key = "66666666-6666-4666-8666-666666666666";
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === "ai_reserve_generation") {
        rows["ai_generations"] = [{ id: genId, organization_id: org, model_name: "Seedance", generation_type: "video", status: "reserved", prompt: "Test scene", params: {}, endpoint_path: "bytedance/seedance-2.0/reference-to-video", idempotency_key: key, credits_reserved: 100, credits_refunded: 0 }];
        return { data: genId, error: null };
      }
      if (name === "ai_settle_generation") return { data: { ...rows["ai_generations"]![0], status: "failed", credits_refunded: 100 }, error: null };
      return { data: null, error: null };
    });
    mocks.submit.mockRejectedValue(new ProviderError("The provider rejected: resolution.", "validation", 422));
    const result = await runAiAction("generate", caller, { ...input, idempotencyKey: key, confirmedCredits: 100 });
    expect(result).toMatchObject({ generation: { status: "failed", creditsRefunded: 100 } });
    expect(mocks.rpc).toHaveBeenCalledWith("ai_settle_generation", { _generation_id: genId, _status: "failed", _error_code: "SUBMIT_VALIDATION", _error_message: "The provider rejected: resolution.", _provider_billed: false });
  });
});
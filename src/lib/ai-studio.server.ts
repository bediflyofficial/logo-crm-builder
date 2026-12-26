import { AdminError, type authenticateCaller } from "@/lib/crm-admin.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { z } from "zod";
import { matchesReferenceBytes, referencePayload, referenceSettings, referenceSettingsSchema, referenceSizeLimit, validateReferences, validateReferenceSettings, providerVideoParams, videoCapabilities, videoParamFields } from "./ai-video-capabilities";
import type { Database, Json } from "@/integrations/supabase/types";
import {
  accessInput,
  adjustCreditsInput,
  adminGenerationsInput,
  aiBlockMessage,
  alertInput,
  buildModelParams,
  calculateCredits,
  financialsInput,
  generateInput,
  generationInput,
  globalSettingsInput,
  insufficientMessage,
  listGenerationsInput,
  mediaInput,
  mediaUpdateInput,
  memberGenerationInput,
  modelInput,
  orgInput,
  paymentInput,
  planInput,
  quoteInput,
  renewInput,
  studioBlock,
  subscriptionInput,
  summarizeGenerations,
  TERMINAL_STATUSES,
  uploadInput,
  type AiAction,
  type ParamField,
  type PricingModel,
} from "./ai-studio-rules";
import {
  cancelRequest,
  estimateCost,
  getStatus,
  ProviderError,
  providerConfigured,
  submitGeneration,
  uploadReference,
  verifyCredential,
  type ProviderStatus,
} from "./higgsfield.server";

type Caller = Awaited<ReturnType<typeof authenticateCaller>>;
type Tables = Database["public"]["Tables"];
type ModelRow = Tables["ai_models"]["Row"];
type GenerationRow = Tables["ai_generations"]["Row"];
const NIL = null as unknown as string;
const BUCKET = "ai-media";
const PUBLISHED_ORIGIN = "https://lead-lantern-workspaces.lovable.app";
const ACTIVE_STATUSES = ["reserved", "submit_uncertain", "queued", "in_progress"];

function fail(message: string, status = 400): never {
  throw new AdminError(message, status);
}

function dbFail(error: { message?: string } | null, fallback: string): never {
  const code = error?.message?.match(/AI_[A-Z_]+(?::\d+)?/)?.[0];
  if (code) {
    const mapped = aiBlockMessage(code);
    fail(mapped.message, mapped.status);
  }
  console.error("[ai db]", error?.message);
  fail(fallback, 500);
}

async function requirePlatformAdmin(caller: Caller) {
  if (caller.assuranceLevel !== "aal2") fail("Verify your authenticator to continue as Super Admin.", 403);
  const { data, error } = await caller.supabase.rpc("is_platform_admin");
  if (error || !data) fail("Only the Bedifly Super Admin can do this.", 403);
}

async function requireMember(caller: Caller, organizationId: string) {
  const { data, error } = await caller.supabase.rpc("is_org_member", { _organization_id: organizationId });
  if (error || !data) fail("You don't have access to this workspace.", 403);
  const { data: isAdmin } = await caller.supabase.rpc("is_org_admin", { _organization_id: organizationId });
  return { isAdmin: Boolean(isAdmin) };
}

async function audit(caller: Caller, action: string, organizationId: string | null, details: Record<string, unknown>) {
  const { error } = await supabaseAdmin.from("audit_logs").insert({
    organization_id: organizationId,
    user_id: caller.userId,
    action,
    entity_type: "ai_management",
    entity_id: organizationId,
    details: details as NonNullable<Json>,
  });
  if (error) fail("The audit entry could not be saved, so the change was not confirmed.", 500);
}

async function raiseAlert(key: string, kind: string, message: string, severity: "info" | "warning" | "critical", organizationId: string | null = null) {
  await supabaseAdmin
    .from("ai_alerts")
    .upsert({ alert_key: key, kind, message, severity, organization_id: organizationId }, { onConflict: "alert_key", ignoreDuplicates: true });
}

async function globalSettings() {
  const { data, error } = await supabaseAdmin.from("ai_global_settings").select("*").eq("id", true).single();
  if (error || !data) fail("AI settings could not be loaded.", 500);
  return data;
}

async function workspaceAccess(organizationId: string) {
  const { data } = await supabaseAdmin.from("ai_workspace_access").select("*").eq("organization_id", organizationId).maybeSingle();
  return data;
}

async function balanceByKind(organizationId: string) {
  const { data, error } = await supabaseAdmin
    .from("ai_credit_buckets")
    .select("kind, granted, remaining, expires_at, created_at")
    .eq("organization_id", organizationId);
  if (error) fail("The credit wallet could not be loaded.", 500);
  const now = Date.now();
  const live = (data ?? []).filter((b) => !b.expires_at || new Date(b.expires_at).getTime() > now);
  const sum = (kind: string, field: "granted" | "remaining") => live.filter((b) => b.kind === kind).reduce((t, b) => t + b[field], 0);
  const nextExpiry = live.filter((b) => b.remaining > 0 && b.expires_at).map((b) => b.expires_at!).sort()[0] ?? null;
  return {
    subscription: sum("subscription", "remaining"),
    bonus: sum("bonus", "remaining"),
    purchased: sum("purchased", "remaining"),
    subscriptionAllocated: sum("subscription", "granted"),
    bonusAllocated: sum("bonus", "granted"),
    purchasedAllocated: sum("purchased", "granted"),
    total: live.reduce((t, b) => t + b.remaining, 0),
    allocated: live.reduce((t, b) => t + b.granted, 0),
    nextExpiry,
  };
}

function pricingModel(model: ModelRow): PricingModel {
  return {
    pricing_method: model.pricing_method as PricingModel["pricing_method"],
    base_credits: model.base_credits,
    min_credits: model.min_credits,
    duration_multipliers: (model.duration_multipliers ?? {}) as Record<string, number>,
    resolution_multipliers: (model.resolution_multipliers ?? {}) as Record<string, number>,
    audio_multiplier: Number(model.audio_multiplier),
    reference_adjustment: model.reference_adjustment,
    charge_per_output: model.charge_per_output,
    markup_percent: Number(model.markup_percent),
    params_schema: (model.params_schema ?? []) as unknown as ParamField[],
  };
}

async function loadModel(modelId: string) {
  const { data } = await supabaseAdmin.from("ai_models").select("*").eq("id", modelId).maybeSingle();
  if (!data || !data.enabled) fail("This model is not available right now.", 403);
  return data;
}

async function priceFor(model: ModelRow, params: Record<string, unknown>, prompt: string, endpoint = model.endpoint_path) {
  const settings = await globalSettings();
  const providerParams = { prompt, ...params };
  const cost = providerConfigured() ? await estimateCost(endpoint, providerParams) : null;
  const providerCost = cost ?? (model.provider_cost_estimate_usd != null ? Number(model.provider_cost_estimate_usd) : null);
  const price = calculateCredits(pricingModel(model), params, {
    providerCostUsd: model.pricing_method === "cost_based" ? cost : providerCost,
    creditsPerUsd: settings.credits_per_usd != null ? Number(settings.credits_per_usd) : null,
    referencePresent: ["image_urls", "video_urls", "audio_urls"].some((key) => Array.isArray(params[key]) && (params[key] as unknown[]).length > 0),
  });
  return { price, providerCost };
}

async function studioState(caller: Caller, body: unknown) {
  const { organizationId } = orgInput.parse(body);
  const { isAdmin } = await requireMember(caller, organizationId);
  const [settings, access, wallet] = await Promise.all([globalSettings(), workspaceAccess(organizationId), balanceByKind(organizationId)]);
  const plan = access?.plan_id
    ? (await supabaseAdmin.from("ai_plans").select("*").eq("id", access.plan_id).maybeSingle()).data
    : null;
  const block = studioBlock({
    integrationEnabled: settings.integration_enabled && providerConfigured(),
    emergencyStop: settings.emergency_stop,
    accessStatus: access?.access_status ?? "disabled",
    subscriptionStatus: plan && plan.status === "active" ? access?.subscription_status ?? "none" : "none",
    subscriptionEnd: access?.subscription_end ?? null,
    walletStatus: access?.wallet_status ?? "active",
    balance: wallet.total,
    memberAllowed: isAdmin || (access?.members_can_generate ?? true),
  });
  const blockMessages: Record<string, string> = {
    AI_GLOBAL_DISABLED: settings.emergency_stop ? settings.maintenance_message : "Higgsfield AI Studio is currently unavailable. Please try again later.",
    AI_ACCESS_DISABLED: "Higgsfield AI Studio is currently unavailable for your workspace. Please contact your Bedifly account manager to activate AI generation.",
    AI_SUBSCRIPTION_INACTIVE: "Your AI subscription has expired. Renew your subscription to continue generating images and videos.",
    AI_WALLET_SUSPENDED: "Your AI credit wallet is suspended. Please contact Bedifly.",
    AI_MEMBER_NOT_ALLOWED: "Your workspace administrator has not enabled AI generation for team members.",
    AI_CREDITS_EXHAUSTED: "You have used all your AI credits. Please upgrade your plan or purchase additional credits if available.",
  };
  let models: unknown[] = [];
  if (plan && access?.access_status === "enabled") {
    const { data } = await supabaseAdmin.from("ai_models").select("*").eq("enabled", true).in("id", plan.allowed_model_ids.length ? plan.allowed_model_ids : ["00000000-0000-0000-0000-000000000000"]);
    models = (data ?? [])
      .filter((m) => (m.generation_type === "image" ? plan.allow_image : plan.allow_video))
      .map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description,
        generationType: m.generation_type,
        generationMode: m.generation_mode,
        endpointPath: m.endpoint_path,
        referenceSettings: referenceSettings(m.reference_settings),
        paramsSchema: (m.params_schema as unknown as ParamField[]).filter((field) => {
          if (field.key === "duration" && plan.max_video_duration) field.options = (field.options ?? []).filter((o) => Number(o) <= plan.max_video_duration!);
          if (field.key === "resolution" && plan.allowed_resolutions.length) field.options = (field.options ?? []).filter((o) => plan.allowed_resolutions.includes(String(o)));
          return true;
        }),
        priced: m.pricing_method === "cost_based" || Boolean(m.base_credits),
        fixedFrom: m.pricing_method === "fixed" ? m.base_credits : null,
        verified: m.verification_status,
      }));
  }
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString();
  const { data: monthRows } = await supabaseAdmin.from("ai_generations").select("credits_reserved, credits_refunded").eq("organization_id", organizationId).gte("created_at", monthStart);
  return {
    blocked: block,
    blockMessage: block ? blockMessages[block] ?? "AI Studio is unavailable." : null,
    isWorkspaceAdmin: isAdmin,
    membersCanGenerate: access?.members_can_generate ?? true,
    wallet: { ...wallet, usedThisMonth: (monthRows ?? []).reduce((t, r) => t + r.credits_reserved - r.credits_refunded, 0) },
    subscription: {
      planName: plan?.name ?? null,
      price: plan ? Number(plan.price_amount) : null,
      currency: plan?.currency ?? null,
      billingCycle: plan?.billing_cycle ?? null,
      monthlyCredits: plan?.monthly_credits ?? null,
      status: access?.subscription_status ?? "none",
      start: access?.subscription_start ?? null,
      end: access?.subscription_end ?? null,
      maxVideoDuration: plan?.max_video_duration ?? null,
      allowedResolutions: plan?.allowed_resolutions ?? [],
    },
    models,
  };
}

async function quote(caller: Caller, body: unknown) {
  const input = quoteInput.parse(body);
  await requireMember(caller, input.organizationId);
  const model = await loadModel(input.modelId);
  const built = await prepareVideoParams(caller, model, input);
  const { price } = await priceFor(model, built.params, input.prompt, built.endpoint);
  const wallet = await balanceByKind(input.organizationId);
  if (!price.ok) return { priced: false, reason: price.reason, balance: wallet.total };
  return { priced: true, credits: price.credits, balance: wallet.total, remainingAfter: wallet.total - price.credits, sufficient: wallet.total >= price.credits };
}

async function prepareVideoParams(caller: Caller, model: ModelRow, input: z.infer<typeof quoteInput>) {
  const mode = input.videoMode;
  const capability = videoCapabilities(model.endpoint_path);
  if (mode && (model.generation_type !== "video" || !capability.modes.includes(mode))) fail("This video mode is not supported by the selected model.");
  const fields = mode ? videoParamFields(model.endpoint_path, mode, pricingModel(model).params_schema) : pricingModel(model).params_schema;
  // Shared uploads pass media IDs, never arbitrary client URLs, for Seedance reference/frame modes.
  const secureFrames = mode === "image-to-video" && capability.referenceEndpoint;
  const built = buildModelParams(secureFrames ? fields.filter((f) => f.key !== "image_url") : fields, input.params);
  if (!built.ok) fail(built.reason);
  let endpoint = model.endpoint_path;
  if (mode && capability.referenceEndpoint) endpoint = `bytedance/seedance-2.0/${mode}`;
  const typed = providerVideoParams(endpoint, built.params);
  if (!typed.ok) fail(typed.reason);
  const params: Record<string, unknown> = { ...typed.params };
  if (mode === "reference-to-video" || secureFrames) {
    const { data, error } = await supabaseAdmin.from("ai_media").select("*").eq("organization_id", input.organizationId).in("id", input.referenceIds).is("deleted_at", null);
    if (error || !data || data.length !== input.referenceIds.length) fail("A reference is unavailable in this workspace.", 403);
    const ordered = input.referenceIds.map((id) => data.find((m) => m.id === id)!);
    const settings = secureFrames ? { enabled: true, image: true, video: false, audio: false, maxCount: 1, formats: ["image/png", "image/jpeg", "image/webp"] as const } : referenceSettings(model.reference_settings);
    const problem = validateReferences(model.endpoint_path, { ...settings, formats: [...settings.formats] }, ordered);
    if (problem) fail(problem);
    const signed = [];
    for (const media of ordered) {
      const { data: link, error: linkError } = await supabaseAdmin.storage.from(BUCKET).createSignedUrl(media.storage_path, 7 * 86400);
      if (linkError || !link) fail("The private reference link could not be created.", 500);
      signed.push({ ...media, url: link.signedUrl });
    }
    if (secureFrames) params["image_url"] = signed[0]!.url;
    else Object.assign(params, referencePayload(signed));
  } else if (input.referenceIds.length) fail("References are not supported in this mode.");
  return { params, endpoint, mode: mode && capability.referenceEndpoint ? mode : null };
}

async function saveOutputs(gen: GenerationRow, status: ProviderStatus) {
  let saved = 0;
  for (const [index, output] of status.outputs.entries()) {
    const response = await fetch(output.url, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (!response?.ok) throw new Error("download failed");
    const declared = Number(response.headers.get("content-length") ?? 0);
    if (declared > 100 * 1024 * 1024) throw new Error("too large");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > 100 * 1024 * 1024) throw new Error("too large");
    const mime = response.headers.get("content-type")?.split(";")[0] ?? (output.type === "video" ? "video/mp4" : "image/png");
    const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : mime.includes("jpeg") || mime.includes("jpg") ? "jpg" : mime.includes("quicktime") ? "mov" : mime.includes("webm") ? "webm" : output.type === "video" ? "mp4" : "png";
    const path = `${gen.organization_id}/${gen.id}/${index}.${ext}`;
    const { error: uploadError } = await supabaseAdmin.storage.from(BUCKET).upload(path, bytes, { contentType: mime, upsert: true });
    if (uploadError) throw new Error("upload failed");
    await supabaseAdmin.from("ai_media").upsert(
      {
        organization_id: gen.organization_id,
        generation_id: gen.id,
        user_id: gen.user_id,
        media_type: output.type,
        storage_path: path,
        mime_type: mime,
        file_name: `${gen.model_name.slice(0, 60)} ${index + 1}.${ext}`,
        size_bytes: bytes.byteLength,
      },
      { onConflict: "storage_path", ignoreDuplicates: true },
    );
    saved += 1;
  }
  return saved;
}

/** Applies an authoritative provider status: saves media, then settles credits exactly once. */
export async function applyProviderStatus(gen: GenerationRow, status: ProviderStatus): Promise<GenerationRow> {
  if (status.status === "queued" || status.status === "in_progress") {
    const { data } = await supabaseAdmin.from("ai_generations").update({ status: status.status, last_polled_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", gen.id).not("status", "in", `(${TERMINAL_STATUSES.join(",")})`).select("*").maybeSingle();
    return data ?? gen;
  }
  if (status.status === "completed") {
    let mediaSaved = gen.media_saved;
    if (!mediaSaved) {
      try {
        mediaSaved = (await saveOutputs(gen, status)) > 0;
      } catch (error) {
        console.error("[ai media]", gen.id, error instanceof Error ? error.message : "unknown");
        mediaSaved = false;
      }
    }
    const { data, error } = await supabaseAdmin.rpc("ai_settle_generation", { _generation_id: gen.id, _status: "completed", _error_code: NIL, _error_message: NIL, _provider_billed: true });
    if (error) dbFail(error, "The generation could not be settled.");
    await supabaseAdmin.from("ai_generations").update({ media_saved: mediaSaved, error_code: mediaSaved ? null : "MEDIA_COPY_PENDING", last_polled_at: new Date().toISOString() }).eq("id", gen.id);
    return { ...(data as unknown as GenerationRow), media_saved: mediaSaved };
  }
  const { data, error } = await supabaseAdmin.rpc("ai_settle_generation", {
    _generation_id: gen.id,
    _status: status.status,
    _error_code: status.status === "nsfw" ? "CONTENT_REJECTED" : status.status.toUpperCase(),
    _error_message: status.status === "nsfw" ? "The prompt or result was rejected by content moderation." : status.error ?? "Generation failed at the provider.",
    _provider_billed: false,
  });
  if (error) dbFail(error, "The generation could not be settled.");
  const settled = data as unknown as GenerationRow;
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await supabaseAdmin.from("ai_generations").select("id", { count: "exact", head: true }).eq("organization_id", gen.organization_id).in("status", ["failed", "nsfw"]).gte("created_at", hourAgo);
  if ((count ?? 0) >= 5) await raiseAlert(`failures:${gen.organization_id}:${hourAgo.slice(0, 13)}`, "repeated_failures", `${count} failed generations in the last hour for one workspace.`, "warning", gen.organization_id);
  return settled;
}

async function submitReserved(gen: GenerationRow): Promise<GenerationRow> {
  const params = { prompt: gen.prompt, ...(gen.params as Record<string, unknown>) };
  const webhook = process.env["HIGGSFIELD_WEBHOOK_SECRET"] ? `${PUBLISHED_ORIGIN}/api/public/ai/webhook` : null;
  let lastError: ProviderError | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await submitGeneration(gen.endpoint_path, params, gen.idempotency_key, webhook);
      const { data } = await supabaseAdmin.from("ai_generations").update({ provider_request_id: result.requestId, status: result.status, submitted_at: new Date().toISOString(), error_code: null, error_message: null, updated_at: new Date().toISOString() }).eq("id", gen.id).select("*").single();
      return data ?? gen;
    } catch (error) {
      lastError = error instanceof ProviderError ? error : new ProviderError("Unexpected submission error.", "uncertain");
      if (lastError.kind !== "uncertain") break;
    }
  }
  const err = lastError!;
  if (err.kind === "uncertain") {
    const { data } = await supabaseAdmin.from("ai_generations").update({ status: "submit_uncertain", error_code: "SUBMIT_UNCERTAIN", error_message: "Higgsfield did not confirm the request. Credits stay reserved until the request is re-checked.", updated_at: new Date().toISOString() }).eq("id", gen.id).select("*").single();
    return data ?? gen;
  }
  if (err.kind === "auth" || err.kind === "config") {
    await supabaseAdmin.from("ai_global_settings").update({ last_verification_status: "failed", last_verification_error: "The Higgsfield API key was rejected during a generation.", last_verified_at: new Date().toISOString() }).eq("id", true);
    await raiseAlert(`auth:${new Date().toISOString().slice(0, 13)}`, "provider_auth_failure", "Higgsfield rejected the central API key.", "critical");
  }
  if (err.kind === "rate_limit") await raiseAlert(`ratelimit:${new Date().toISOString().slice(0, 13)}`, "high_concurrency", "Higgsfield rate-limited generation requests.", "warning");
  const { data, error } = await supabaseAdmin.rpc("ai_settle_generation", {
    _generation_id: gen.id,
    _status: "failed",
    _error_code: `SUBMIT_${err.kind.toUpperCase()}`,
    _error_message: err.kind === "validation" ? err.message : err.kind === "rate_limit" ? "Higgsfield is busy. Please try again shortly." : "Higgsfield could not accept this request right now.",
    _provider_billed: false,
  });
  if (error) dbFail(error, "The generation could not be settled.");
  return data as unknown as GenerationRow;
}

function publicGeneration(gen: GenerationRow) {
  return {
    id: gen.id,
    status: gen.status,
    modelName: gen.model_name,
    generationType: gen.generation_type,
    prompt: gen.prompt,
    params: gen.params,
    creditsReserved: gen.credits_reserved,
    creditsCharged: gen.credits_charged,
    creditsRefunded: gen.credits_refunded,
    errorMessage: gen.error_message,
    mediaSaved: gen.media_saved,
    createdAt: gen.created_at,
    completedAt: gen.completed_at,
    cancelable: gen.status === "queued",
  };
}

async function generate(caller: Caller, body: unknown) {
  const input = generateInput.parse(body);
  const { isAdmin } = await requireMember(caller, input.organizationId);
  const access = await workspaceAccess(input.organizationId);
  if (!isAdmin && access && !access.members_can_generate) fail("Your workspace administrator has not enabled AI generation for team members.", 403);
  if (!providerConfigured()) fail("AI generation is temporarily unavailable. Please try again later.", 503);
  const model = await loadModel(input.modelId);
  const built = await prepareVideoParams(caller, model, input);
  const { price, providerCost } = await priceFor(model, built.params, input.prompt, built.endpoint);
  if (!price.ok) fail(price.reason, 409);
  if (price.credits !== input.confirmedCredits) fail(`The price changed to ${price.credits} credits. Please review and confirm again.`, 409);
  const { data: genId, error } = await supabaseAdmin.rpc("ai_reserve_generation", {
    _organization_id: input.organizationId,
    _user_id: caller.userId,
    _model_id: model.id,
    _credits: price.credits,
    _prompt: input.prompt,
    _params: { ...built.params, ...(built.mode ? { __video_mode: built.mode } : {}) } as Json,
    _idempotency_key: input.idempotencyKey,
    _cost_estimate: (providerCost ?? null) as unknown as number,
  });
  if (error) {
    const code = error.message.match(/AI_INSUFFICIENT:(\d+)/);
    if (code) fail(insufficientMessage(Number(code[1]), price.credits), 402);
    if (error.message.includes("AI_CONCURRENCY_LIMIT")) await raiseAlert(`concurrency:${new Date().toISOString().slice(0, 13)}`, "high_concurrency", "The platform concurrent-job limit was reached.", "warning");
    if (error.message.includes("AI_BUDGET_REACHED")) await raiseAlert(`budget-hit:${new Date().toISOString().slice(0, 10)}`, "budget_reached", "The provider spending limit was reached; new paid generations are blocked.", "critical");
    dbFail(error, "The generation could not be started.");
  }
  const { data: gen } = await supabaseAdmin.from("ai_generations").select("*").eq("id", genId as string).single();
  if (!gen) fail("The generation could not be started.", 500);
  const result = gen.status === "reserved" ? await submitReserved(gen) : gen;
  void budgetAlerts(input.organizationId).catch(() => undefined);
  return { generation: publicGeneration(result) };
}

async function budgetAlerts(organizationId: string) {
  const settings = await globalSettings();
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  if (settings.monthly_budget_usd) {
    const { data } = await supabaseAdmin.from("ai_generations").select("provider_cost_estimate_usd").gte("created_at", monthStart).not("status", "in", "(failed,nsfw,canceled)");
    const spent = (data ?? []).reduce((t, r) => t + Number(r.provider_cost_estimate_usd ?? 0), 0);
    const ratio = spent / Number(settings.monthly_budget_usd);
    const month = monthStart.slice(0, 7);
    if (ratio >= 0.9) await raiseAlert(`budget90:${month}`, "budget_90", `Provider spending reached ${Math.round(ratio * 100)}% of the monthly budget.`, "critical");
    else if (ratio >= 0.75) await raiseAlert(`budget75:${month}`, "budget_75", `Provider spending reached ${Math.round(ratio * 100)}% of the monthly budget.`, "warning");
  }
  const dayAgo = new Date(Date.now() - 86400_000).toISOString();
  const [{ data: used }, wallet] = await Promise.all([
    supabaseAdmin.from("ai_generations").select("credits_reserved, credits_refunded").eq("organization_id", organizationId).gte("created_at", dayAgo),
    balanceByKind(organizationId),
  ]);
  const consumed = (used ?? []).reduce((t, r) => t + r.credits_reserved - r.credits_refunded, 0);
  if (wallet.allocated > 0 && consumed > wallet.allocated * 0.5)
    await raiseAlert(`fast:${organizationId}:${dayAgo.slice(0, 10)}`, "fast_consumption", `A workspace used ${consumed.toLocaleString("en-US")} credits in 24 hours (over half its allocation).`, "warning", organizationId);
}

async function loadOwnGeneration(caller: Caller, body: unknown) {
  const input = generationInput.parse(body);
  await requireMember(caller, input.organizationId);
  const { data } = await supabaseAdmin.from("ai_generations").select("*").eq("id", input.generationId).eq("organization_id", input.organizationId).maybeSingle();
  if (!data) fail("Generation not found.", 404);
  return { input, gen: data };
}

export async function refreshGeneration(gen: GenerationRow, minIntervalMs = 4000): Promise<GenerationRow> {
  if (gen.status === "reserved") return submitReserved(gen);
  if (gen.status === "submit_uncertain") return submitReserved(gen);
  const needsMedia = gen.status === "completed" && !gen.media_saved && gen.completed_at && Date.now() - new Date(gen.completed_at).getTime() < 6 * 86400_000;
  if (!ACTIVE_STATUSES.includes(gen.status) && !needsMedia) return gen;
  if (!gen.provider_request_id) return gen;
  if (gen.last_polled_at && Date.now() - new Date(gen.last_polled_at).getTime() < minIntervalMs) return gen;
  try {
    const status = await getStatus(gen.provider_request_id);
    if (needsMedia && status.status === "completed") {
      const count = await saveOutputs(gen, status).catch(() => 0);
      if (count > 0) await supabaseAdmin.from("ai_generations").update({ media_saved: true, error_code: null }).eq("id", gen.id);
      return { ...gen, media_saved: count > 0 };
    }
    return await applyProviderStatus(gen, status);
  } catch (error) {
    if (error instanceof AdminError) throw error;
    await supabaseAdmin.from("ai_generations").update({ last_polled_at: new Date().toISOString() }).eq("id", gen.id);
    return gen;
  }
}

async function generationStatus(caller: Caller, body: unknown) {
  const { gen } = await loadOwnGeneration(caller, body);
  const updated = await refreshGeneration(gen);
  const { data: media } = await supabaseAdmin.from("ai_media").select("id, media_type, file_name, saved_to_library").eq("generation_id", gen.id).is("deleted_at", null);
  return { generation: publicGeneration(updated), media: media ?? [] };
}

async function cancelGeneration(caller: Caller, body: unknown) {
  const { gen } = await loadOwnGeneration(caller, body);
  if (gen.status !== "queued" || !gen.provider_request_id) fail("Only generations that are still queued can be canceled.", 409);
  const accepted = await cancelRequest(gen.provider_request_id).catch(() => false);
  if (!accepted) return { canceled: false, message: "The generation has already started and can no longer be canceled." };
  const { error } = await supabaseAdmin.rpc("ai_settle_generation", { _generation_id: gen.id, _status: "canceled", _error_code: "CANCELED", _error_message: "Canceled before processing started.", _provider_billed: false });
  if (error) dbFail(error, "The cancellation could not be recorded.");
  return { canceled: true, message: "Generation canceled and credits refunded." };
}

async function uploadRef(caller: Caller, body: unknown) {
  const input = uploadInput.parse(body);
  await requireMember(caller, input.organizationId);
  const state = await studioState(caller, { organizationId: input.organizationId });
  if (state.blocked) fail(state.blockMessage ?? "AI Studio is unavailable.", 403);
  const bytes = Uint8Array.from(atob(input.dataBase64), (c) => c.charCodeAt(0));
  if (bytes.byteLength > 10 * 1024 * 1024) fail("Reference images must be 10 MB or smaller.");
  try {
    return { url: await uploadReference(input.contentType, bytes) };
  } catch {
    fail("The reference image could not be uploaded. Please try again.", 502);
  }
}

async function uploadReferenceFile(caller: Caller, body: unknown) {
  const input = orgInput.extend({ modelId: z.string().uuid(), videoMode: z.enum(["image-to-video", "reference-to-video"]), file: z.instanceof(File) }).parse(body);
  await requireMember(caller, input.organizationId);
  const state = await studioState(caller, { organizationId: input.organizationId });
  if (state.blocked || !state.models.some((m) => (m as { id: string }).id === input.modelId)) fail("AI generation is not available for this workspace.", 403);
  const model = await loadModel(input.modelId);
  const capability = videoCapabilities(model.endpoint_path);
  if (!capability.referenceEndpoint) fail("This model does not support shared references.");
  const mime = input.file.type;
  const mediaType = mime.split("/")[0] ?? "";
  const settings = input.videoMode === "image-to-video" ? { enabled: true, image: true, video: false, audio: false, maxCount: 1, formats: ["image/png", "image/jpeg", "image/webp"] as const } : referenceSettings(model.reference_settings);
  const metadata = { id: crypto.randomUUID(), media_type: mediaType, mime_type: mime, file_name: input.file.name.slice(0, 120), size_bytes: input.file.size };
  const problem = validateReferences(model.endpoint_path, { ...settings, formats: [...settings.formats] }, [metadata], false);
  if (problem) fail(problem);
  if (!input.file.size || input.file.size > referenceSizeLimit(mime)) fail("Reference file exceeds the upload size limit.");
  const bytes = new Uint8Array(await input.file.arrayBuffer());
  if (!matchesReferenceBytes(mime, bytes)) fail("The file contents do not match the selected media format.");
  const path = `${input.organizationId}/references/${metadata.id}`;
  const { error } = await supabaseAdmin.storage.from(BUCKET).upload(path, bytes, { contentType: mime });
  if (error) fail("The private reference could not be uploaded.", 502);
  const { error: saveError } = await supabaseAdmin.from("ai_media").insert({ ...metadata, storage_path: path, organization_id: input.organizationId, user_id: caller.userId, saved_to_library: false });
  if (saveError) { await supabaseAdmin.storage.from(BUCKET).remove([path]); fail("The reference could not be saved.", 500); }
  return { media: metadata };
}

async function adminSaveReferences(caller: Caller, body: unknown) {
  const input = z.object({ modelId: z.string().uuid(), settings: referenceSettingsSchema, reason: z.string().trim().min(3).max(300) }).parse(body);
  const { data: model } = await supabaseAdmin.from("ai_models").select("*").eq("id", input.modelId).single();
  if (!model || model.generation_type !== "video") fail("Video model not found.", 404);
  const problem = validateReferenceSettings(model.endpoint_path, input.settings);
  if (problem) fail(problem);
  const { error } = await supabaseAdmin.from("ai_models").update({ reference_settings: input.settings }).eq("id", input.modelId);
  if (error) fail("Reference settings could not be saved.", 500);
  await audit(caller, "ai.reference_settings_changed", null, { model_id: model.id, old: model.reference_settings, new: input.settings, reason: input.reason });
  return { ok: true };
}

async function listGenerations(caller: Caller, body: unknown) {
  const input = listGenerationsInput.parse(body);
  await requireMember(caller, input.organizationId);
  let query = supabaseAdmin.from("ai_generations").select("*").eq("organization_id", input.organizationId).order("created_at", { ascending: false }).limit(200);
  if (input.type !== "all") query = query.eq("generation_type", input.type);
  if (input.status !== "all") query = query.eq("status", input.status);
  if (input.modelId !== "all") query = query.eq("model_id", input.modelId);
  if (input.from) query = query.gte("created_at", input.from);
  if (input.to) query = query.lte("created_at", input.to);
  const { data, error } = await query;
  if (error) fail("Generation history could not be loaded.", 500);
  const ids = (data ?? []).map((g) => g.id);
  const { data: media } = ids.length ? await supabaseAdmin.from("ai_media").select("id, generation_id, media_type, file_name, saved_to_library").in("generation_id", ids).is("deleted_at", null) : { data: [] };
  return { generations: (data ?? []).map((g) => ({ ...publicGeneration(g), media: (media ?? []).filter((m) => m.generation_id === g.id) })) };
}

async function listMedia(caller: Caller, body: unknown) {
  const { organizationId } = orgInput.parse(body);
  await requireMember(caller, organizationId);
  const { data } = await supabaseAdmin.from("ai_media").select("id, generation_id, media_type, file_name, mime_type, size_bytes, created_at").eq("organization_id", organizationId).eq("saved_to_library", true).is("deleted_at", null).order("created_at", { ascending: false }).limit(300);
  return { media: data ?? [] };
}

async function ownMedia(caller: Caller, organizationId: string, mediaId: string) {
  await requireMember(caller, organizationId);
  const { data } = await supabaseAdmin.from("ai_media").select("*").eq("id", mediaId).eq("organization_id", organizationId).is("deleted_at", null).maybeSingle();
  if (!data) fail("Media not found.", 404);
  return data;
}

async function mediaUrl(caller: Caller, body: unknown) {
  const input = mediaInput.extend({}).parse(body);
  const media = await ownMedia(caller, input.organizationId, input.mediaId);
  const [view, download] = await Promise.all([
    supabaseAdmin.storage.from(BUCKET).createSignedUrl(media.storage_path, 3600),
    supabaseAdmin.storage.from(BUCKET).createSignedUrl(media.storage_path, 3600, { download: media.file_name }),
  ]);
  if (view.error || download.error) fail("The file link could not be created.", 500);
  return { url: view.data.signedUrl, downloadUrl: download.data.signedUrl, mediaType: media.media_type };
}

async function mediaUpdate(caller: Caller, body: unknown) {
  const input = mediaUpdateInput.parse(body);
  await ownMedia(caller, input.organizationId, input.mediaId);
  const patch: Tables["ai_media"]["Update"] = {};
  if (input.fileName !== undefined) patch.file_name = input.fileName;
  if (input.savedToLibrary !== undefined) patch.saved_to_library = input.savedToLibrary;
  await supabaseAdmin.from("ai_media").update(patch).eq("id", input.mediaId);
  return { ok: true };
}

async function mediaDelete(caller: Caller, body: unknown) {
  const input = mediaInput.parse(body);
  const media = await ownMedia(caller, input.organizationId, input.mediaId);
  await supabaseAdmin.storage.from(BUCKET).remove([media.storage_path]);
  await supabaseAdmin.from("ai_media").update({ deleted_at: new Date().toISOString(), saved_to_library: false }).eq("id", media.id);
  return { ok: true };
}

async function usage(caller: Caller, body: unknown) {
  const { organizationId } = orgInput.parse(body);
  await requireMember(caller, organizationId);
  const [state, gens, txs] = await Promise.all([
    studioState(caller, { organizationId }),
    supabaseAdmin.from("ai_generations").select("id, model_name, generation_type, status, credits_reserved, credits_refunded, provider_cost_estimate_usd, provider_billed").eq("organization_id", organizationId).limit(5000),
    supabaseAdmin.from("ai_credit_transactions").select("id, created_at, generation_id, transaction_type, credit_kind, amount, balance_after, reason").eq("organization_id", organizationId).order("created_at", { ascending: false }).limit(200),
  ]);
  const rows = gens.data ?? [];
  const summary = summarizeGenerations(rows);
  const names = new Map(rows.map((g) => [g.id, g.model_name]));
  return {
    subscription: state.subscription,
    wallet: state.wallet,
    stats: { images: summary.images, videos: summary.videos, total: summary.total, creditsUsed: summary.creditsUsed, failed: summary.failed, refunds: summary.creditsRefunded },
    transactions: (txs.data ?? []).map((t) => ({ ...t, model: t.generation_id ? names.get(t.generation_id) ?? null : null })),
  };
}

async function setMemberGeneration(caller: Caller, body: unknown) {
  const input = memberGenerationInput.parse(body);
  const { isAdmin } = await requireMember(caller, input.organizationId);
  if (!isAdmin) fail("Only a workspace administrator can change team access.", 403);
  const access = await workspaceAccess(input.organizationId);
  if (!access) fail("AI Studio has not been activated for this workspace.", 409);
  await supabaseAdmin.from("ai_workspace_access").update({ members_can_generate: input.allowed, updated_by: caller.userId, updated_at: new Date().toISOString() }).eq("organization_id", input.organizationId);
  await audit(caller, "ai.team_access_changed", input.organizationId, { members_can_generate: { old: access.members_can_generate, new: input.allowed } });
  return { ok: true };
}

/* ---------------- Master Admin ---------------- */

async function adminOverview() {
  const settings = await globalSettings();
  const { data: gens } = await supabaseAdmin.from("ai_generations").select("generation_type, status, credits_reserved, credits_refunded, provider_cost_estimate_usd, provider_billed").limit(50000);
  const summary = summarizeGenerations(gens ?? []);
  const { count: openAlerts } = await supabaseAdmin.from("ai_alerts").select("id", { count: "exact", head: true }).is("acknowledged_at", null);
  return {
    provider: "Higgsfield AI",
    configured: providerConfigured(),
    webhookConfigured: Boolean(process.env["HIGGSFIELD_WEBHOOK_SECRET"]),
    settings,
    totals: { requests: summary.total, completed: summary.completed, failed: summary.failed, inFlight: summary.inFlight, estimatedCostUsd: summary.estimatedCostUsd, actualCostUsd: null as number | null },
    openAlerts: openAlerts ?? 0,
  };
}

async function adminVerify(caller: Caller) {
  let status = "failed";
  let message = "The Higgsfield API key is missing. Add HIGGSFIELD_API_KEY in Secrets.";
  if (providerConfigured()) {
    try {
      const result = await verifyCredential();
      status = result.ok ? "ok" : "failed";
      message = result.message;
    } catch (error) {
      message = error instanceof ProviderError ? error.message : "Higgsfield could not be reached.";
    }
  }
  await supabaseAdmin.from("ai_global_settings").update({ last_verified_at: new Date().toISOString(), last_verification_status: status, last_verification_error: status === "ok" ? null : message }).eq("id", true);
  await audit(caller, "ai.provider_verified", null, { status });
  if (status !== "ok") await raiseAlert(`auth:${new Date().toISOString().slice(0, 13)}`, "provider_auth_failure", message, "critical");
  return { ok: status === "ok", message };
}

async function adminUpdateGlobal(caller: Caller, body: unknown) {
  const input = globalSettingsInput.parse(body);
  const before = await globalSettings();
  const patch = {
    integration_enabled: input.integrationEnabled,
    emergency_stop: input.emergencyStop,
    maintenance_message: input.maintenanceMessage,
    monthly_budget_usd: input.monthlyBudgetUsd,
    daily_budget_usd: input.dailyBudgetUsd,
    max_concurrent_jobs: input.maxConcurrentJobs,
    max_requests_per_user_hour: input.maxRequestsPerUserHour,
    max_requests_per_workspace_hour: input.maxRequestsPerWorkspaceHour,
    max_image_generations_daily: input.maxImageGenerationsDaily,
    max_video_generations_daily: input.maxVideoGenerationsDaily,
    credits_per_usd: input.creditsPerUsd,
    refund_failed_generations: input.refundFailedGenerations,
  };
  if (input.integrationEnabled && !providerConfigured()) fail("Add a valid HIGGSFIELD_API_KEY before enabling the integration.", 409);
  const { error } = await supabaseAdmin.from("ai_global_settings").update({ ...patch, updated_by: caller.userId, updated_at: new Date().toISOString() }).eq("id", true);
  if (error) dbFail(error, "Settings could not be saved.");
  const changes = Object.fromEntries(Object.entries(patch).filter(([k, v]) => String((before as Record<string, unknown>)[k]) !== String(v)).map(([k, v]) => [k, { old: (before as Record<string, unknown>)[k], new: v }]));
  await audit(caller, "ai.global_settings_changed", null, { changes, reason: input.reason });
  return { ok: true };
}

async function adminClients() {
  const [{ data: orgs }, { data: access }, { data: plans }, { data: buckets }, { data: gens }, { data: roles }] = await Promise.all([
    supabaseAdmin.from("organizations").select("id, name, contact_person, email, status").is("deleted_at", null).order("name"),
    supabaseAdmin.from("ai_workspace_access").select("*"),
    supabaseAdmin.from("ai_plans").select("id, name"),
    supabaseAdmin.from("ai_credit_buckets").select("organization_id, granted, remaining, expires_at"),
    supabaseAdmin.from("ai_generations").select("organization_id, credits_reserved, credits_refunded, provider_cost_estimate_usd, status, provider_billed").limit(50000),
    supabaseAdmin.from("user_roles").select("organization_id, user_id").eq("role", "client_admin"),
  ]);
  const now = Date.now();
  const planName = new Map((plans ?? []).map((p) => [p.id, p.name]));
  const memberIds = (roles ?? []).map((r) => r.user_id);
  const { data: members } = memberIds.length ? await supabaseAdmin.from("organization_members").select("organization_id, user_id, full_name, email").in("user_id", memberIds) : { data: [] };
  return {
    clients: (orgs ?? []).map((org) => {
      const a = (access ?? []).find((x) => x.organization_id === org.id);
      const live = (buckets ?? []).filter((b) => b.organization_id === org.id && (!b.expires_at || new Date(b.expires_at).getTime() > now));
      const total = live.reduce((t, b) => t + b.granted, 0);
      const remaining = live.reduce((t, b) => t + b.remaining, 0);
      const orgGens = (gens ?? []).filter((g) => g.organization_id === org.id);
      const owner = (members ?? []).find((m) => m.organization_id === org.id && (roles ?? []).some((r) => r.user_id === m.user_id && r.organization_id === org.id));
      return {
        id: org.id,
        name: org.name,
        owner: owner?.full_name || owner?.email || org.contact_person || "—",
        planId: a?.plan_id ?? null,
        planName: a?.plan_id ? planName.get(a.plan_id) ?? "—" : null,
        subscriptionStatus: a?.subscription_status ?? "none",
        subscriptionStart: a?.subscription_start ?? null,
        subscriptionEnd: a?.subscription_end ?? null,
        accessStatus: a?.access_status ?? "disabled",
        walletStatus: a?.wallet_status ?? "active",
        membersCanGenerate: a?.members_can_generate ?? true,
        dailyCreditLimit: a?.daily_credit_limit ?? null,
        monthlyCreditLimit: a?.monthly_credit_limit ?? null,
        creditExpiryDays: a?.credit_expiry_days ?? null,
        rolloverPolicy: a?.rollover_policy ?? null,
        consumptionPriority: a?.consumption_priority ?? ["subscription", "bonus", "purchased"],
        totalCredits: total,
        remainingCredits: remaining,
        usedCredits: orgGens.reduce((t, g) => t + g.credits_reserved - g.credits_refunded, 0),
        providerCostUsd: orgGens.filter((g) => g.status === "completed" || g.provider_billed).reduce((t, g) => t + Number(g.provider_cost_estimate_usd ?? 0), 0),
      };
    }),
  };
}

async function ensureOrg(organizationId: string) {
  const { data } = await supabaseAdmin.from("organizations").select("id").eq("id", organizationId).is("deleted_at", null).maybeSingle();
  if (!data) fail("Workspace not found.", 404);
}

async function adminUpdateAccess(caller: Caller, body: unknown) {
  const input = accessInput.parse(body);
  await ensureOrg(input.organizationId);
  const before = await workspaceAccess(input.organizationId);
  const { error } = await supabaseAdmin.from("ai_workspace_access").upsert({ organization_id: input.organizationId, access_status: input.accessStatus, wallet_status: input.walletStatus, members_can_generate: input.membersCanGenerate, updated_by: caller.userId, updated_at: new Date().toISOString() }, { onConflict: "organization_id" });
  if (error) dbFail(error, "Access could not be saved.");
  await audit(caller, "ai.access_changed", input.organizationId, {
    access_status: { old: before?.access_status ?? "disabled", new: input.accessStatus },
    wallet_status: { old: before?.wallet_status ?? "active", new: input.walletStatus },
    members_can_generate: { old: before?.members_can_generate ?? true, new: input.membersCanGenerate },
    reason: input.reason,
  });
  return { ok: true };
}

async function adminUpdateSubscription(caller: Caller, body: unknown) {
  const input = subscriptionInput.parse(body);
  await ensureOrg(input.organizationId);
  if (input.planId) {
    const { data: plan } = await supabaseAdmin.from("ai_plans").select("status").eq("id", input.planId).maybeSingle();
    if (!plan || plan.status === "archived") fail("Choose an active plan.");
  }
  const before = await workspaceAccess(input.organizationId);
  const patch = {
    plan_id: input.planId,
    subscription_status: input.subscriptionStatus,
    subscription_start: input.subscriptionStart,
    subscription_end: input.subscriptionEnd,
    daily_credit_limit: input.dailyCreditLimit,
    monthly_credit_limit: input.monthlyCreditLimit,
    credit_expiry_days: input.creditExpiryDays,
    rollover_policy: input.rolloverPolicy,
    consumption_priority: input.consumptionPriority,
  };
  const { error } = await supabaseAdmin.from("ai_workspace_access").upsert({ organization_id: input.organizationId, ...patch, updated_by: caller.userId, updated_at: new Date().toISOString() }, { onConflict: "organization_id" });
  if (error) dbFail(error, "The subscription could not be saved.");
  await audit(caller, "ai.subscription_changed", input.organizationId, { old: before ? Object.fromEntries(Object.keys(patch).map((k) => [k, (before as Record<string, unknown>)[k]])) : null, new: patch, reason: input.reason });
  return { ok: true };
}

async function adminRenew(caller: Caller, body: unknown) {
  const input = renewInput.parse(body);
  const { data, error } = await supabaseAdmin.rpc("ai_renew_subscription", { _organization_id: input.organizationId, _reason: input.reason, _actor_id: caller.userId, _payment_id: input.paymentId ?? NIL });
  if (error) dbFail(error, "The subscription could not be renewed.");
  await audit(caller, "ai.subscription_renewed", input.organizationId, { payment_id: input.paymentId, balance_after: data, reason: input.reason });
  return { balance: data };
}

async function adminAdjust(caller: Caller, body: unknown) {
  const input = adjustCreditsInput.parse(body);
  await ensureOrg(input.organizationId);
  const before = await balanceByKind(input.organizationId);
  const { data, error } = await supabaseAdmin.rpc("ai_adjust_credits", { _organization_id: input.organizationId, _kind: input.kind, _amount: input.amount, _expires_at: input.expiresAt ?? NIL, _reason: input.reason, _actor_id: caller.userId });
  if (error) dbFail(error, "Credits could not be adjusted.");
  await audit(caller, input.amount > 0 ? (input.kind === "bonus" ? "ai.bonus_credits_issued" : "ai.credits_allocated") : "ai.credits_deducted", input.organizationId, { kind: input.kind, amount: input.amount, expires_at: input.expiresAt, balance: { old: before.total, new: data }, reason: input.reason });
  return { balance: data };
}

async function adminWallet(body: unknown) {
  const { organizationId } = orgInput.parse(body);
  const [wallet, { data: txs }, { data: buckets }, { data: payments }] = await Promise.all([
    balanceByKind(organizationId),
    supabaseAdmin.from("ai_credit_transactions").select("*").eq("organization_id", organizationId).order("created_at", { ascending: false }).limit(300),
    supabaseAdmin.from("ai_credit_buckets").select("*").eq("organization_id", organizationId).order("created_at", { ascending: false }),
    supabaseAdmin.from("ai_payments").select("*").eq("organization_id", organizationId).order("paid_at", { ascending: false }).limit(50),
  ]);
  return { wallet, transactions: txs ?? [], buckets: buckets ?? [], payments: payments ?? [] };
}

async function adminPlans() {
  const { data } = await supabaseAdmin.from("ai_plans").select("*").order("created_at");
  return { plans: data ?? [] };
}

async function adminSavePlan(caller: Caller, body: unknown) {
  const input = planInput.parse(body);
  if (input.rolloverPolicy === "capped" && input.rolloverCap == null) fail("Set a rollover cap for capped rollover.");
  const row = {
    name: input.name, description: input.description, price_amount: input.priceAmount, currency: input.currency, billing_cycle: input.billingCycle,
    monthly_credits: input.monthlyCredits, allowed_model_ids: input.allowedModelIds, allow_image: input.allowImage, allow_video: input.allowVideo,
    max_video_duration: input.maxVideoDuration, allowed_resolutions: input.allowedResolutions, daily_credit_limit: input.dailyCreditLimit,
    monthly_credit_limit: input.monthlyCreditLimit, rollover_policy: input.rolloverPolicy, rollover_cap: input.rolloverCap,
    overage_allowed: false, status: input.status, updated_at: new Date().toISOString(),
  };
  const before = input.id ? (await supabaseAdmin.from("ai_plans").select("*").eq("id", input.id).maybeSingle()).data : null;
  const { data, error } = input.id
    ? await supabaseAdmin.from("ai_plans").update(row).eq("id", input.id).select("id").single()
    : await supabaseAdmin.from("ai_plans").insert(row).select("id").single();
  if (error || !data) dbFail(error, "The plan could not be saved.");
  await audit(caller, input.id ? "ai.plan_changed" : "ai.plan_created", null, { plan_id: data.id, old: before, new: row, reason: input.reason });
  return { id: data.id };
}

async function adminModels() {
  const { data } = await supabaseAdmin.from("ai_models").select("*").order("generation_type").order("name");
  return { models: data ?? [] };
}

async function adminSaveModel(caller: Caller, body: unknown) {
  const input = modelInput.parse(body);
  if (input.pricingMethod === "fixed" && input.enabled && !input.baseCredits) fail("Set a credit price before enabling this model.");
  const row = {
    name: input.name, description: input.description, endpoint_path: input.endpointPath, generation_type: input.generationType,
    generation_mode: input.generationMode, params_schema: input.paramsSchema as unknown as NonNullable<Json>, docs_url: input.docsUrl,
    verification_status: input.verificationStatus, pricing_method: input.pricingMethod, base_credits: input.baseCredits,
    min_credits: input.minCredits, duration_multipliers: input.durationMultipliers, resolution_multipliers: input.resolutionMultipliers,
    audio_multiplier: input.audioMultiplier, reference_adjustment: input.referenceAdjustment, charge_per_output: input.chargePerOutput,
    markup_percent: input.markupPercent, provider_cost_estimate_usd: input.providerCostEstimateUsd, pricing_verified: input.pricingVerified,
    enabled: input.enabled, updated_at: new Date().toISOString(),
  };
  const before = input.id ? (await supabaseAdmin.from("ai_models").select("*").eq("id", input.id).maybeSingle()).data : null;
  const { data, error } = input.id
    ? await supabaseAdmin.from("ai_models").update(row).eq("id", input.id).select("id").single()
    : await supabaseAdmin.from("ai_models").insert(row).select("id").single();
  if (error || !data) dbFail(error, error?.message.includes("duplicate") ? "Another model already uses this endpoint." : "The model could not be saved.");
  const pricingKeys = ["pricing_method", "base_credits", "min_credits", "duration_multipliers", "resolution_multipliers", "audio_multiplier", "reference_adjustment", "charge_per_output", "markup_percent", "provider_cost_estimate_usd"];
  const pricingChanged = !before || pricingKeys.some((k) => JSON.stringify((before as Record<string, unknown>)[k]) !== JSON.stringify((row as Record<string, unknown>)[k]));
  await audit(caller, pricingChanged ? "ai.model_pricing_changed" : "ai.model_changed", null, {
    model_id: data.id,
    old: before ? Object.fromEntries(pricingKeys.concat(["enabled"]).map((k) => [k, (before as Record<string, unknown>)[k]])) : null,
    new: Object.fromEntries(pricingKeys.concat(["enabled"]).map((k) => [k, (row as Record<string, unknown>)[k]])),
    reason: input.reason,
  });
  return { id: data.id };
}

async function adminGenerations(body: unknown) {
  const input = adminGenerationsInput.parse(body);
  let query = supabaseAdmin.from("ai_generations").select("*").order("created_at", { ascending: false }).limit(300);
  if (input.organizationId !== "all") query = query.eq("organization_id", input.organizationId);
  if (input.status !== "all") query = query.eq("status", input.status);
  if (input.type !== "all") query = query.eq("generation_type", input.type);
  const { data } = await query;
  const { data: orgs } = await supabaseAdmin.from("organizations").select("id, name");
  const names = new Map((orgs ?? []).map((o) => [o.id, o.name]));
  return {
    generations: (data ?? []).map((g) => ({ ...publicGeneration(g), organizationName: names.get(g.organization_id) ?? "—", providerRequestId: g.provider_request_id, costUsd: g.provider_cost_estimate_usd, providerBilled: g.provider_billed, errorCode: g.error_code })),
  };
}

export async function syncPending(limit = 10) {
  const { data } = await supabaseAdmin.from("ai_generations").select("*").in("status", ACTIVE_STATUSES).order("created_at").limit(limit);
  const { data: media } = await supabaseAdmin.from("ai_generations").select("*").eq("status", "completed").eq("media_saved", false).gte("completed_at", new Date(Date.now() - 6 * 86400_000).toISOString()).limit(5);
  let checked = 0;
  for (const gen of [...(data ?? []), ...(media ?? [])]) {
    await refreshGeneration(gen, 0).catch(() => undefined);
    checked += 1;
  }
  return { checked };
}

async function adminFinancials(body: unknown) {
  const input = financialsInput.parse(body);
  let query = supabaseAdmin.from("ai_generations").select("organization_id, model_id, model_name, generation_type, status, credits_reserved, credits_refunded, provider_cost_estimate_usd, provider_billed, created_at").gte("created_at", input.from).lte("created_at", input.to).limit(50000);
  if (input.organizationId !== "all") query = query.eq("organization_id", input.organizationId);
  if (input.modelId !== "all") query = query.eq("model_id", input.modelId);
  if (input.type !== "all") query = query.eq("generation_type", input.type);
  let payQuery = supabaseAdmin.from("ai_payments").select("organization_id, payment_kind, amount, currency, paid_at").gte("paid_at", input.from).lte("paid_at", input.to);
  if (input.organizationId !== "all") payQuery = payQuery.eq("organization_id", input.organizationId);
  const yearAgo = new Date(Date.now() - 365 * 86400_000).toISOString();
  const [{ data: rows }, { data: payments }, { data: yearPayments }, clients] = await Promise.all([query, payQuery, supabaseAdmin.from("ai_payments").select("amount, currency, payment_kind").gte("paid_at", yearAgo), adminClients()]);
  const gens = rows ?? [];
  const summary = summarizeGenerations(gens);
  const byCurrency = (list: { amount: number; currency: string; payment_kind: string }[], kind?: string) =>
    list.filter((p) => !kind || p.payment_kind === kind).reduce<Record<string, number>>((acc, p) => ({ ...acc, [p.currency]: (acc[p.currency] ?? 0) + Number(p.amount) }), {});
  const daily = new Map<string, { date: string; images: number; videos: number; costUsd: number }>();
  const models = new Map<string, { name: string; count: number; costUsd: number }>();
  const orgUse = new Map<string, { credits: number; costUsd: number; revenue: Record<string, number> }>();
  for (const g of gens) {
    const day = g.created_at.slice(0, 10);
    const d = daily.get(day) ?? { date: day, images: 0, videos: 0, costUsd: 0 };
    const billed = g.status === "completed" || g.provider_billed === true;
    const cost = billed ? Number(g.provider_cost_estimate_usd ?? 0) : 0;
    if (g.generation_type === "image") d.images += 1;
    else d.videos += 1;
    d.costUsd += cost;
    daily.set(day, d);
    const m = models.get(g.model_name) ?? { name: g.model_name, count: 0, costUsd: 0 };
    m.count += 1;
    m.costUsd += cost;
    models.set(g.model_name, m);
    const o = orgUse.get(g.organization_id) ?? { credits: 0, costUsd: 0, revenue: {} };
    o.credits += g.credits_reserved - g.credits_refunded;
    o.costUsd += cost;
    orgUse.set(g.organization_id, o);
  }
  for (const p of payments ?? []) {
    const o = orgUse.get(p.organization_id) ?? { credits: 0, costUsd: 0, revenue: {} };
    o.revenue[p.currency] = (o.revenue[p.currency] ?? 0) + Number(p.amount);
    orgUse.set(p.organization_id, o);
  }
  const completedImages = gens.filter((g) => g.status === "completed" && g.generation_type === "image");
  const completedVideos = gens.filter((g) => g.status === "completed" && g.generation_type === "video");
  const avg = (list: typeof gens) => (list.length ? list.reduce((t, g) => t + Number(g.provider_cost_estimate_usd ?? 0), 0) / list.length : 0);
  return {
    summary,
    failureRate: summary.total ? summary.failed / summary.total : 0,
    averageImageCostUsd: avg(completedImages),
    averageVideoCostUsd: avg(completedVideos),
    revenue: {
      subscriptions: byCurrency(payments ?? [], "subscription"),
      creditPacks: byCurrency(payments ?? [], "credit_pack"),
      lastYear: byCurrency(yearPayments ?? []),
    },
    activeSubscribers: clients.clients.filter((c) => c.subscriptionStatus === "active").length,
    overdueSubscriptions: clients.clients.filter((c) => c.subscriptionStatus === "active" && c.subscriptionEnd && new Date(c.subscriptionEnd) < new Date()).length,
    daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
    topModels: [...models.values()].sort((a, b) => b.count - a.count).slice(0, 10),
    expensiveModels: [...models.values()].sort((a, b) => b.costUsd - a.costUsd).slice(0, 10),
    workspaces: clients.clients.map((c) => {
      const o = orgUse.get(c.id);
      return { id: c.id, name: c.name, planName: c.planName, allocated: c.totalCredits, used: o?.credits ?? 0, remaining: c.remainingCredits, costUsd: o?.costUsd ?? 0, revenue: o?.revenue ?? {} };
    }).sort((a, b) => b.used - a.used),
  };
}

async function adminRecordPayment(caller: Caller, body: unknown) {
  const input = paymentInput.parse(body);
  await ensureOrg(input.organizationId);
  const { data, error } = await supabaseAdmin.from("ai_payments").insert({ organization_id: input.organizationId, plan_id: input.planId, payment_kind: input.paymentKind, amount: input.amount, currency: input.currency, paid_at: input.paidAt, reference: input.reference, note: input.note || null, recorded_by: caller.userId }).select("id").single();
  if (error || !data) dbFail(error, "The payment could not be recorded.");
  await audit(caller, "ai.payment_recorded", input.organizationId, { payment_id: data.id, kind: input.paymentKind, amount: input.amount, currency: input.currency, reference: input.reference });
  return { id: data.id };
}

async function adminAlerts() {
  const { data } = await supabaseAdmin.from("ai_alerts").select("*").order("created_at", { ascending: false }).limit(100);
  return { alerts: data ?? [] };
}

async function adminAckAlert(caller: Caller, body: unknown) {
  const { alertId } = alertInput.parse(body);
  await supabaseAdmin.from("ai_alerts").update({ acknowledged_at: new Date().toISOString(), acknowledged_by: caller.userId }).eq("id", alertId);
  return { ok: true };
}

async function adminAudit() {
  const { data } = await supabaseAdmin.from("audit_logs").select("id, organization_id, user_id, action, details, created_at").eq("entity_type", "ai_management").order("created_at", { ascending: false }).limit(300);
  const userIds = [...new Set((data ?? []).map((r) => r.user_id).filter(Boolean))] as string[];
  const { data: members } = userIds.length ? await supabaseAdmin.from("organization_members").select("user_id, full_name, email").in("user_id", userIds) : { data: [] };
  const { data: orgs } = await supabaseAdmin.from("organizations").select("id, name");
  return {
    entries: (data ?? []).map((r) => {
      const m = (members ?? []).find((x) => x.user_id === r.user_id);
      return { ...r, actor: m?.full_name || m?.email || (r.user_id ? "Super Admin" : "System"), organizationName: (orgs ?? []).find((o) => o.id === r.organization_id)?.name ?? null };
    }),
  };
}

export async function runAiAction(action: AiAction, caller: Caller, body: unknown): Promise<unknown> {
  if (action.startsWith("admin-")) await requirePlatformAdmin(caller);
  switch (action) {
    case "studio-state": return studioState(caller, body);
    case "quote": return quote(caller, body);
    case "upload-reference": return uploadRef(caller, body);
    case "upload-reference-file": return uploadReferenceFile(caller, body);
    case "generate": return generate(caller, body);
    case "generation-status": return generationStatus(caller, body);
    case "cancel-generation": return cancelGeneration(caller, body);
    case "list-generations": return listGenerations(caller, body);
    case "list-media": return listMedia(caller, body);
    case "media-url": return mediaUrl(caller, body);
    case "media-update": return mediaUpdate(caller, body);
    case "media-delete": return mediaDelete(caller, body);
    case "usage": return usage(caller, body);
    case "set-member-generation": return setMemberGeneration(caller, body);
    case "admin-overview": return adminOverview();
    case "admin-verify-provider": return adminVerify(caller);
    case "admin-update-global": return adminUpdateGlobal(caller, body);
    case "admin-clients": return adminClients();
    case "admin-update-access": return adminUpdateAccess(caller, body);
    case "admin-update-subscription": return adminUpdateSubscription(caller, body);
    case "admin-renew": return adminRenew(caller, body);
    case "admin-adjust-credits": return adminAdjust(caller, body);
    case "admin-wallet": return adminWallet(body);
    case "admin-plans": return adminPlans();
    case "admin-save-plan": return adminSavePlan(caller, body);
    case "admin-models": return adminModels();
    case "admin-save-model": return adminSaveModel(caller, body);
    case "admin-save-references": return adminSaveReferences(caller, body);
    case "admin-generations": return adminGenerations(body);
    case "admin-sync-pending": return syncPending(10);
    case "admin-financials": return adminFinancials(body);
    case "admin-record-payment": return adminRecordPayment(caller, body);
    case "admin-alerts": return adminAlerts();
    case "admin-ack-alert": return adminAckAlert(caller, body);
    case "admin-audit": return adminAudit();
  }
}

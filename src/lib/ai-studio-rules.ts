import { z } from "zod";

/** Client-safe rules for Bedifly AI Studio: actions, inputs, credit pricing and block messages. */

export const AI_CLIENT_ACTIONS = [
  "studio-state",
  "quote",
  "upload-reference",
  "upload-reference-file",
  "generate",
  "generation-status",
  "cancel-generation",
  "list-generations",
  "list-media",
  "media-url",
  "media-update",
  "media-delete",
  "usage",
  "set-member-generation",
] as const;

export const AI_ADMIN_ACTIONS = [
  "admin-overview",
  "admin-verify-provider",
  "admin-update-global",
  "admin-clients",
  "admin-update-access",
  "admin-update-subscription",
  "admin-renew",
  "admin-adjust-credits",
  "admin-wallet",
  "admin-plans",
  "admin-save-plan",
  "admin-models",
  "admin-save-model",
  "admin-save-references",
  "admin-generations",
  "admin-sync-pending",
  "admin-financials",
  "admin-record-payment",
  "admin-alerts",
  "admin-ack-alert",
  "admin-audit",
] as const;

export const AI_ACTIONS = [...AI_CLIENT_ACTIONS, ...AI_ADMIN_ACTIONS] as const;
export type AiAction = (typeof AI_ACTIONS)[number];
export const CREDIT_KINDS = ["subscription", "bonus", "purchased"] as const;
export type CreditKind = (typeof CREDIT_KINDS)[number];
export const TERMINAL_STATUSES = ["completed", "failed", "nsfw", "canceled"] as const;

export type ParamField = {
  key: string;
  label: string;
  type: "text" | "textarea" | "select" | "number" | "boolean" | "image_url";
  options?: (string | number)[];
  default?: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  required?: boolean;
};

const paramFieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/),
  label: z.string().trim().min(1).max(80),
  type: z.enum(["text", "textarea", "select", "number", "boolean", "image_url"]),
  options: z.array(z.union([z.string().max(40), z.number()])).max(40).optional(),
  default: z.union([z.string().max(500), z.number(), z.boolean()]).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
  required: z.boolean().optional(),
});
export const paramsSchemaSchema = z
  .array(paramFieldSchema)
  .max(30)
  .refine((fields) => !fields.some((field) => field.key === "prompt"), "The prompt field is built in.")
  .refine((fields) => new Set(fields.map((f) => f.key)).size === fields.length, "Field keys must be unique.");

export type PricingModel = {
  pricing_method: "fixed" | "cost_based";
  base_credits: number | null;
  min_credits: number;
  duration_multipliers: Record<string, number>;
  resolution_multipliers: Record<string, number>;
  audio_multiplier: number;
  reference_adjustment: number;
  charge_per_output: boolean;
  markup_percent: number;
  params_schema: ParamField[];
};

export type PriceResult = { ok: true; credits: number } | { ok: false; reason: string };

/** Calculates the Bedifly credits for one generation. Cost-based pricing needs a provider estimate and a credits-per-USD rate. */
export function calculateCredits(
  model: PricingModel,
  params: Record<string, unknown>,
  options: { providerCostUsd?: number | null; creditsPerUsd?: number | null; referencePresent?: boolean } = {},
): PriceResult {
  let credits: number;
  if (model.pricing_method === "fixed") {
    if (!model.base_credits || model.base_credits <= 0)
      return { ok: false, reason: "This model has no credit price yet. Ask your Bedifly administrator." };
    credits = model.base_credits;
  } else {
    const cost = options.providerCostUsd;
    const rate = options.creditsPerUsd;
    if (cost == null || !Number.isFinite(cost) || cost < 0)
      return { ok: false, reason: "A verified provider cost estimate is not available for these settings." };
    if (!rate || rate <= 0)
      return { ok: false, reason: "The credit conversion rate has not been configured by Bedifly." };
    credits = cost * rate * (1 + (model.markup_percent || 0) / 100);
  }
  const duration = params["duration"];
  if (duration != null) credits *= model.duration_multipliers[String(duration)] ?? 1;
  const resolution = params["resolution"];
  if (resolution != null) credits *= model.resolution_multipliers[String(resolution)] ?? 1;
  if (params["audio"] === true || params["generate_audio"] === true) credits *= model.audio_multiplier || 1;
  const hasReference = options.referencePresent || model.params_schema.some(
    (field) => field.type === "image_url" && typeof params[field.key] === "string" && params[field.key] !== "",
  );
  if (hasReference) credits += model.reference_adjustment || 0;
  if (model.charge_per_output) {
    const outputs = Number(params["num_images"] ?? params["num_outputs"] ?? 1);
    credits *= Number.isFinite(outputs) && outputs > 0 ? outputs : 1;
  }
  const total = Math.max(model.min_credits || 1, Math.ceil(credits - 1e-9));
  if (!Number.isFinite(total) || total <= 0) return { ok: false, reason: "The credit price could not be calculated." };
  return { ok: true, credits: total };
}

/** Builds provider params only from the model's documented fields, applying defaults and limits. */
export function buildModelParams(
  fields: ParamField[],
  input: Record<string, unknown>,
): { ok: true; params: Record<string, string | number | boolean> } | { ok: false; reason: string } {
  const params: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(input)) {
    if (!fields.some((field) => field.key === key)) return { ok: false, reason: `“${key}” is not supported by this model.` };
  }
  for (const field of fields) {
    const raw = input[field.key] ?? field.default;
    if (raw === undefined || raw === "" || raw === null) {
      if (field.required) return { ok: false, reason: `${field.label} is required.` };
      continue;
    }
    if (field.type === "number") {
      const value = Number(raw);
      if (!Number.isFinite(value)) return { ok: false, reason: `${field.label} must be a number.` };
      if (field.min != null && value < field.min) return { ok: false, reason: `${field.label} must be at least ${field.min}.` };
      if (field.max != null && value > field.max) return { ok: false, reason: `${field.label} must be at most ${field.max}.` };
      params[field.key] = value;
    } else if (field.type === "boolean") {
      params[field.key] = raw === true || raw === "true";
    } else if (field.type === "select") {
      const match = (field.options ?? []).find((option) => String(option) === String(raw));
      if (match === undefined) return { ok: false, reason: `Choose a supported ${field.label.toLowerCase()}.` };
      params[field.key] = match;
    } else if (field.type === "image_url") {
      const value = String(raw);
      if (!/^https:\/\/[^\s]+$/.test(value) || value.length > 2000)
        return { ok: false, reason: `${field.label} must be an uploaded image.` };
      params[field.key] = value;
    } else {
      const value = String(raw);
      if (value.length > 2000) return { ok: false, reason: `${field.label} is too long.` };
      params[field.key] = value;
    }
  }
  return { ok: true, params };
}

/** Maps database rule codes to the messages clients and admins see. */
export function aiBlockMessage(code: string): { message: string; status: number } {
  if (code.startsWith("AI_INSUFFICIENT:")) {
    const balance = Number(code.split(":")[1] ?? 0);
    return { message: `Insufficient AI Credits. Your balance is ${balance.toLocaleString("en-US")} credits.`, status: 402 };
  }
  const table: Record<string, [string, number]> = {
    AI_GLOBAL_DISABLED: ["AI generation is temporarily unavailable. Please try again later.", 503],
    AI_ACCESS_DISABLED: ["Higgsfield AI Studio is currently unavailable for your workspace. Please contact your Bedifly account manager to activate AI generation.", 403],
    AI_SUBSCRIPTION_INACTIVE: ["Your AI subscription has expired. Renew your subscription to continue generating images and videos.", 403],
    AI_WALLET_SUSPENDED: ["Your AI credit wallet is suspended. Please contact Bedifly.", 403],
    AI_MODEL_UNAVAILABLE: ["This model is not available right now.", 403],
    AI_MODEL_NOT_IN_PLAN: ["This model is not included in your AI plan.", 403],
    AI_SETTING_NOT_IN_PLAN: ["These settings are not included in your AI plan.", 403],
    AI_CONCURRENCY_LIMIT: ["Too many generations are running right now. Please wait for one to finish.", 429],
    AI_RATE_LIMIT: ["You have reached the hourly generation limit. Please try again later.", 429],
    AI_PLATFORM_LIMIT: ["Today's generation limit has been reached. Please try again tomorrow.", 429],
    AI_BUDGET_REACHED: ["AI generation is paused because the platform budget has been reached. Please contact Bedifly.", 503],
    AI_BUDGET_UNKNOWN_COST: ["This generation can't be checked against the platform budget yet. Please contact Bedifly.", 503],
    AI_DAILY_LIMIT: ["Your workspace has reached its daily credit limit.", 429],
    AI_MONTHLY_LIMIT: ["Your workspace has reached its monthly credit limit.", 429],
    AI_PRICE_UNAVAILABLE: ["This model has no credit price yet. Ask your Bedifly administrator.", 409],
    AI_DUPLICATE_KEY: ["This generation request was already used.", 409],
    AI_REASON_REQUIRED: ["Enter a reason for this change.", 400],
    AI_INVALID_AMOUNT: ["Enter a credit amount other than zero.", 400],
    AI_NO_PLAN: ["Assign a plan before renewing.", 400],
    AI_PLAN_NOT_ACTIVE: ["This plan is not active.", 400],
    AI_PAYMENT_INVALID: ["That payment can't be used for this renewal.", 400],
  };
  const hit = table[code];
  return hit ? { message: hit[0], status: hit[1] } : { message: "The AI request could not be completed.", status: 500 };
}

export function insufficientMessage(balance: number, required: number) {
  return `Insufficient AI Credits. Your balance is ${balance.toLocaleString("en-US")} credits, but this generation requires ${required.toLocaleString("en-US")} credits. Please upgrade your plan or contact Bedifly.`;
}

export type AccessSnapshot = {
  integrationEnabled: boolean;
  emergencyStop: boolean;
  accessStatus: string;
  subscriptionStatus: string;
  subscriptionEnd: string | null;
  walletStatus: string;
  balance: number;
  memberAllowed: boolean;
};

/** Shared eligibility predicate for the studio screen; the database repeats every check when credits are reserved. */
export function studioBlock(snapshot: AccessSnapshot, now = new Date()): string | null {
  if (!snapshot.integrationEnabled || snapshot.emergencyStop) return "AI_GLOBAL_DISABLED";
  if (snapshot.accessStatus !== "enabled") return "AI_ACCESS_DISABLED";
  if (
    snapshot.subscriptionStatus !== "active" ||
    (snapshot.subscriptionEnd && new Date(snapshot.subscriptionEnd) <= now)
  )
    return "AI_SUBSCRIPTION_INACTIVE";
  if (snapshot.walletStatus !== "active") return "AI_WALLET_SUSPENDED";
  if (!snapshot.memberAllowed) return "AI_MEMBER_NOT_ALLOWED";
  if (snapshot.balance <= 0) return "AI_CREDITS_EXHAUSTED";
  return null;
}

const uuid = z.string().uuid();
const reason = z.string().trim().min(3, "Enter a reason for this change.").max(300);
export const orgInput = z.object({ organizationId: uuid });
export const quoteInput = orgInput.extend({ modelId: uuid, prompt: z.string().max(4000).default(""), params: z.record(z.string(), z.unknown()).default({}), videoMode: z.enum(["text-to-video", "image-to-video", "reference-to-video"]).optional(), referenceIds: z.array(uuid).max(15).default([]) });
export const generateInput = quoteInput.extend({
  prompt: z.string().trim().min(3, "Write a prompt of at least 3 characters.").max(4000),
  idempotencyKey: uuid,
  confirmedCredits: z.number().int().positive(),
});
export const generationInput = orgInput.extend({ generationId: uuid });
export const uploadInput = orgInput.extend({
  contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  dataBase64: z.string().min(10).max(14_000_000, "Reference images must be 10 MB or smaller."),
});
export const listGenerationsInput = orgInput.extend({
  type: z.enum(["all", "image", "video"]).default("all"),
  status: z.string().max(20).default("all"),
  modelId: z.string().default("all"),
  from: z.string().max(40).optional(),
  to: z.string().max(40).optional(),
});
export const mediaInput = orgInput.extend({ mediaId: uuid });
export const mediaUpdateInput = mediaInput.extend({
  fileName: z.string().trim().min(1).max(120).optional(),
  savedToLibrary: z.boolean().optional(),
});
export const memberGenerationInput = orgInput.extend({ allowed: z.boolean() });

export const globalSettingsInput = z.object({
  integrationEnabled: z.boolean(),
  emergencyStop: z.boolean(),
  maintenanceMessage: z.string().trim().min(5).max(300),
  monthlyBudgetUsd: z.number().nonnegative().nullable(),
  dailyBudgetUsd: z.number().nonnegative().nullable(),
  maxConcurrentJobs: z.number().int().min(1).max(500),
  maxRequestsPerUserHour: z.number().int().min(1).max(10000),
  maxRequestsPerWorkspaceHour: z.number().int().min(1).max(100000),
  maxImageGenerationsDaily: z.number().int().nonnegative().nullable(),
  maxVideoGenerationsDaily: z.number().int().nonnegative().nullable(),
  creditsPerUsd: z.number().positive().nullable(),
  refundFailedGenerations: z.boolean(),
  reason,
});
export const accessInput = orgInput.extend({
  accessStatus: z.enum(["enabled", "disabled", "suspended"]),
  walletStatus: z.enum(["active", "suspended"]),
  membersCanGenerate: z.boolean(),
  reason,
});
export const subscriptionInput = orgInput.extend({
  planId: uuid.nullable(),
  subscriptionStatus: z.enum(["none", "active", "expired", "suspended"]),
  subscriptionStart: z.string().datetime({ offset: true }).nullable(),
  subscriptionEnd: z.string().datetime({ offset: true }).nullable(),
  dailyCreditLimit: z.number().int().positive().nullable(),
  monthlyCreditLimit: z.number().int().positive().nullable(),
  creditExpiryDays: z.number().int().positive().nullable(),
  rolloverPolicy: z.enum(["none", "full", "capped"]).nullable(),
  consumptionPriority: z.array(z.enum(CREDIT_KINDS)).length(3).refine((v) => new Set(v).size === 3, "Use each credit type once."),
  reason,
});
export const renewInput = orgInput.extend({ reason, paymentId: uuid.nullable().default(null) });
export const adjustCreditsInput = orgInput.extend({
  kind: z.enum(CREDIT_KINDS),
  amount: z.number().int().refine((v) => v !== 0, "Enter a credit amount other than zero.").refine((v) => Math.abs(v) <= 10_000_000, "That amount is too large."),
  expiresAt: z.string().datetime({ offset: true }).nullable(),
  reason,
});
export const planInput = z.object({
  id: uuid.nullable(),
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).default(""),
  priceAmount: z.number().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  billingCycle: z.enum(["monthly", "yearly"]),
  monthlyCredits: z.number().int().nonnegative(),
  allowedModelIds: z.array(uuid).max(200),
  allowImage: z.boolean(),
  allowVideo: z.boolean(),
  maxVideoDuration: z.number().int().positive().nullable(),
  allowedResolutions: z.array(z.string().max(20)).max(20),
  dailyCreditLimit: z.number().int().positive().nullable(),
  monthlyCreditLimit: z.number().int().positive().nullable(),
  rolloverPolicy: z.enum(["none", "full", "capped"]),
  rolloverCap: z.number().int().nonnegative().nullable(),
  overageAllowed: z.boolean(),
  status: z.enum(["active", "suspended", "archived"]),
  reason,
});
const multipliers = z.record(z.string().max(20), z.number().positive().max(1000));
export const modelInput = z.object({
  id: uuid.nullable(),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).default(""),
  endpointPath: z.string().regex(/^[a-z0-9][a-z0-9._/-]*$/, "Use the endpoint path from the model's API reference.").max(200).refine((v) => !v.includes(".."), "Invalid endpoint path."),
  generationType: z.enum(["image", "video"]),
  generationMode: z.string().trim().min(2).max(60),
  paramsSchema: paramsSchemaSchema,
  docsUrl: z.string().url().max(500).nullable(),
  verificationStatus: z.enum(["documented", "unverified", "live_verified"]),
  pricingMethod: z.enum(["fixed", "cost_based"]),
  baseCredits: z.number().int().positive().nullable(),
  minCredits: z.number().int().min(1),
  durationMultipliers: multipliers,
  resolutionMultipliers: multipliers,
  audioMultiplier: z.number().positive().max(100),
  referenceAdjustment: z.number().int().min(-100000).max(100000),
  chargePerOutput: z.boolean(),
  markupPercent: z.number().nonnegative().max(10000),
  providerCostEstimateUsd: z.number().nonnegative().nullable(),
  pricingVerified: z.boolean(),
  enabled: z.boolean(),
  reason,
});
export const adminGenerationsInput = z.object({
  organizationId: z.string().default("all"),
  status: z.string().max(20).default("all"),
  type: z.enum(["all", "image", "video"]).default("all"),
});
export const financialsInput = z.object({
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
  organizationId: z.string().default("all"),
  modelId: z.string().default("all"),
  type: z.enum(["all", "image", "video"]).default("all"),
});
export const paymentInput = orgInput.extend({
  planId: uuid.nullable(),
  paymentKind: z.enum(["subscription", "credit_pack"]),
  amount: z.number().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  paidAt: z.string().datetime({ offset: true }),
  reference: z.string().trim().min(2).max(120),
  note: z.string().trim().max(300).default(""),
});
export const alertInput = z.object({ alertId: uuid });

/** Summarises generation rows for dashboards; estimated costs stay separate from confirmed revenue. */
export function summarizeGenerations(
  rows: { generation_type: string; status: string; credits_reserved: number; credits_refunded: number; provider_cost_estimate_usd: number | null; provider_billed: boolean | null }[],
) {
  const summary = { total: 0, images: 0, videos: 0, completed: 0, failed: 0, inFlight: 0, creditsUsed: 0, creditsRefunded: 0, estimatedCostUsd: 0, imageCostUsd: 0, videoCostUsd: 0, lostCostUsd: 0 };
  for (const row of rows) {
    summary.total += 1;
    if (row.generation_type === "image") summary.images += 1;
    else summary.videos += 1;
    if (row.status === "completed") summary.completed += 1;
    else if (["failed", "nsfw", "canceled"].includes(row.status)) summary.failed += 1;
    else summary.inFlight += 1;
    summary.creditsUsed += row.credits_reserved - row.credits_refunded;
    summary.creditsRefunded += row.credits_refunded;
    const cost = row.provider_cost_estimate_usd ?? 0;
    const billed = row.status === "completed" || row.provider_billed === true;
    if (billed) {
      summary.estimatedCostUsd += cost;
      if (row.generation_type === "image") summary.imageCostUsd += cost;
      else summary.videoCostUsd += cost;
      if (row.status !== "completed") summary.lostCostUsd += cost;
    }
  }
  return summary;
}

/** Server-only Higgsfield API client. The central credential never leaves this module. */
const BASE_URL = "https://api.higgsfield.ai";

export class ProviderError extends Error {
  constructor(
    message: string,
    public kind: "auth" | "validation" | "rate_limit" | "unavailable" | "uncertain" | "config" | "other",
    public status = 0,
  ) {
    super(message);
  }
}

function credential(): string {
  const value = process.env["HIGGSFIELD_API_KEY"]?.trim() ?? "";
  if (!/^[^:\s]+:[^:\s]+$/.test(value))
    throw new ProviderError("The Higgsfield API key is missing or not in KEY_ID:KEY_SECRET form.", "config");
  return value;
}

export function providerConfigured(): boolean {
  try {
    credential();
    return true;
  } catch {
    return false;
  }
}

function classify(status: number): ProviderError["kind"] {
  if (status === 401 || status === 403) return "auth";
  if (status === 400 || status === 422) return "validation";
  if (status === 429) return "rate_limit";
  if (status === 404 || status === 423 || status === 503) return "unavailable";
  if (status >= 500) return "uncertain";
  return "other";
}

async function call(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Key ${credential()}`);
  headers.set("Accept", "application/json");
  try {
    return await fetch(`${BASE_URL}${path}`, { ...init, headers, signal: AbortSignal.timeout(init.timeoutMs ?? 20_000) });
  } catch {
    throw new ProviderError("Higgsfield did not respond in time.", "uncertain");
  }
}

async function safeDetail(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;
  const detail = body?.detail;
  if (typeof detail === "string") return detail.slice(0, 200);
  if (Array.isArray(detail)) {
    const fields = detail
      .map((d) => (Array.isArray((d as { loc?: unknown }).loc) ? (d as { loc: unknown[] }).loc.filter((x) => typeof x === "string" && x !== "body").join(".") : ""))
      .filter((f) => /^[a-z0-9_.]{1,40}$/i.test(f));
    return fields.length ? `The provider rejected: ${[...new Set(fields)].join(", ")}.` : "The provider rejected one or more settings.";
  }
  return `Provider error ${response.status}`;
}

export type ProviderStatus = {
  status: "queued" | "in_progress" | "completed" | "failed" | "nsfw" | "canceled";
  requestId: string;
  error: string | null;
  outputs: { url: string; type: "image" | "video" }[];
};

function parseStatus(body: Record<string, unknown>): ProviderStatus {
  const status = String(body["status"] ?? "");
  if (!["queued", "in_progress", "completed", "failed", "nsfw", "canceled"].includes(status))
    throw new ProviderError("Higgsfield returned an unknown status.", "other");
  const outputs: ProviderStatus["outputs"] = [];
  const source = (body["payload"] as Record<string, unknown> | null | undefined) ?? body;
  const images = source["images"];
  if (Array.isArray(images))
    for (const item of images) {
      const url = (item as { url?: unknown }).url;
      if (typeof url === "string" && url.startsWith("https://")) outputs.push({ url, type: "image" });
    }
  const video = source["video"] as { url?: unknown } | undefined;
  if (video && typeof video.url === "string" && video.url.startsWith("https://")) outputs.push({ url: video.url, type: "video" });
  const error = body["error"];
  return {
    status: status as ProviderStatus["status"],
    requestId: String(body["request_id"] ?? ""),
    error: typeof error === "string" ? error.slice(0, 200) : null,
    outputs,
  };
}

/** Confirms the credential is accepted without creating a paid request: an unknown request id returns 404 when authenticated. */
export async function verifyCredential(): Promise<{ ok: boolean; message: string }> {
  const response = await call(`/requests/${crypto.randomUUID()}/status`, { method: "GET", timeoutMs: 10_000 });
  if (response.status === 401 || response.status === 403) return { ok: false, message: "Higgsfield rejected the API key." };
  if (response.status === 404 || response.ok) return { ok: true, message: "Higgsfield accepted the API key." };
  return { ok: false, message: `Higgsfield returned status ${response.status}.` };
}

export async function estimateCost(endpointPath: string, params: Record<string, unknown>): Promise<number | null> {
  try {
    const response = await call(`/estimate/${endpointPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      timeoutMs: 10_000,
    });
    if (!response.ok) return null;
    const body = (await response.json().catch(() => null)) as { usd?: unknown } | null;
    const usd = Number(body?.usd);
    return Number.isFinite(usd) && usd >= 0 ? usd : null;
  } catch {
    return null;
  }
}

export async function submitGeneration(
  endpointPath: string,
  params: Record<string, unknown>,
  idempotencyKey: string,
  webhookUrl: string | null,
): Promise<{ requestId: string; status: ProviderStatus["status"] }> {
  const query = webhookUrl ? `?hf_webhook=${encodeURIComponent(webhookUrl)}` : "";
  const response = await call(`/${endpointPath}${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify(params),
    timeoutMs: 25_000,
  });
  if (!response.ok) throw new ProviderError(await safeDetail(response), classify(response.status), response.status);
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const requestId = typeof body?.["request_id"] === "string" ? body["request_id"] : "";
  if (!requestId) throw new ProviderError("Higgsfield accepted the request without a request id.", "uncertain");
  const status = String(body?.["status"] ?? "queued");
  return { requestId, status: (["queued", "in_progress"].includes(status) ? status : "queued") as ProviderStatus["status"] };
}

export async function getStatus(requestId: string): Promise<ProviderStatus> {
  const response = await call(`/requests/${encodeURIComponent(requestId)}/status`, { method: "GET" });
  if (!response.ok) throw new ProviderError(await safeDetail(response), classify(response.status), response.status);
  return parseStatus((await response.json()) as Record<string, unknown>);
}

export function parseWebhookBody(body: unknown): ProviderStatus {
  if (!body || typeof body !== "object") throw new ProviderError("Invalid webhook body.", "validation");
  return parseStatus(body as Record<string, unknown>);
}

/** Returns true when Higgsfield accepted the cancellation (only possible while queued). */
export async function cancelRequest(requestId: string): Promise<boolean> {
  const response = await call(`/requests/${encodeURIComponent(requestId)}/cancel`, { method: "POST" });
  if (response.status === 202 || response.ok) return true;
  if (response.status === 400) return false;
  throw new ProviderError(await safeDetail(response), classify(response.status), response.status);
}

/** Uploads reference media through Higgsfield's presigned flow; the storage PUT carries no provider credentials. */
export async function uploadReference(contentType: string, bytes: Uint8Array): Promise<string> {
  const response = await call("/files/generate-upload-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content_type: contentType }),
  });
  if (!response.ok) throw new ProviderError(await safeDetail(response), classify(response.status), response.status);
  const body = (await response.json()) as { public_url?: string; upload_url?: string; upload_headers?: Record<string, string> };
  if (!body.upload_url || !body.public_url) throw new ProviderError("Higgsfield did not return an upload address.", "other");
  const put = await fetch(body.upload_url, {
    method: "PUT",
    headers: body.upload_headers ?? { "Content-Type": contentType },
    body: bytes as unknown as BodyInit,
    signal: AbortSignal.timeout(60_000),
  }).catch(() => null);
  if (!put || !put.ok) throw new ProviderError("The reference image could not be uploaded.", "other");
  return body.public_url;
}

/** Verifies a Standard Webhooks signature (Higgsfield webhook signing secret, whsec_ prefix). */
export async function verifyWebhookSignature(
  secret: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  rawBody: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!headers.id || !headers.timestamp || !headers.signature) return false;
  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > 300) return false;
  const keyBytes = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${headers.id}.${headers.timestamp}.${rawBody}`)));
  const expected = btoa(String.fromCharCode(...mac));
  return headers.signature.split(" ").some((entry) => {
    const [version, value] = entry.split(",");
    if (version !== "v1" || !value || value.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < value.length; i += 1) diff |= value.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
  });
}

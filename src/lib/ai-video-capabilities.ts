import { z } from "zod";
import type { ParamField } from "./ai-studio-rules";

export const VIDEO_MODES = ["text-to-video", "image-to-video", "reference-to-video"] as const;
export type VideoMode = typeof VIDEO_MODES[number];
export const REFERENCE_FORMATS = ["image/png", "image/jpeg", "image/webp", "video/mp4", "video/quicktime", "video/webm", "audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/ogg"] as const;
export const referenceSettingsSchema = z.object({
  enabled: z.boolean(), image: z.boolean(), video: z.boolean(), audio: z.boolean(),
  maxCount: z.number().int().min(1).max(15), formats: z.array(z.enum(REFERENCE_FORMATS)).max(11),
});
export type ReferenceSettings = z.infer<typeof referenceSettingsSchema>;
export const NO_REFERENCES: ReferenceSettings = { enabled: false, image: false, video: false, audio: false, maxCount: 15, formats: [] };
export type ReferenceMedia = { id: string; media_type: string; mime_type: string; file_name: string; size_bytes: number };

const seedance = "bytedance/seedance-2.0/";
/** Official schemas: docs.higgsfield.ai/docs/models/seedance-2/{workflow}.md.
 * Unknown/future models are fail-closed until their official adapter is added here. */
export function videoCapabilities(endpoint: string) {
  if (VIDEO_MODES.some((mode) => endpoint === seedance + mode)) return {
    modes: [...VIDEO_MODES], referenceEndpoint: seedance + "reference-to-video",
    limits: { image: 9, video: 3, audio: 3 }, formats: [...REFERENCE_FORMATS],
  };
  // Reviewed official Kling 2.5 Turbo and Hailuo 2.3 schemas expose only
  // image_url on their image-to-video endpoint; no multi-reference endpoint.
  const mode = endpoint.endsWith("/image-to-video") ? "image-to-video" : "text-to-video";
  return { modes: [mode] as VideoMode[], referenceEndpoint: null, limits: { image: 0, video: 0, audio: 0 }, formats: [] as string[] };
}

export function referenceSettings(value: unknown): ReferenceSettings {
  const parsed = referenceSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : NO_REFERENCES;
}

export function validateReferenceSettings(endpoint: string, settings: ReferenceSettings): string | null {
  if (!videoCapabilities(endpoint).referenceEndpoint && (settings.enabled || settings.image || settings.video || settings.audio))
    return "This endpoint does not document Reference-to-Video support.";
  if (settings.enabled && (!settings.image && !settings.video)) return "Enable image or video references; audio alone is not supported.";
  if (settings.enabled && !settings.formats.some((f) => (settings.image && f.startsWith("image/")) || (settings.video && f.startsWith("video/"))))
    return "Allow at least one enabled image or video format.";
  return null;
}

export function validateReferences(endpoint: string, settings: ReferenceSettings, media: ReferenceMedia[], requireVisual = true): string | null {
  const capability = videoCapabilities(endpoint);
  if (!capability.referenceEndpoint || !settings.enabled) return "Reference-to-Video is not enabled for this model.";
  if (media.length > settings.maxCount) return `Use at most ${settings.maxCount} reference files.`;
  if (new Set(media.map((m) => m.id)).size !== media.length) return "Remove duplicate references.";
  for (const kind of ["image", "video", "audio"] as const) {
    const items = media.filter((m) => m.media_type === kind);
    if (items.length && !settings[kind]) return `${kind} references are disabled for this model.`;
    if (items.length > capability.limits[kind]) return `Use at most ${capability.limits[kind]} ${kind} references.`;
  }
  for (const m of media) {
    if (!["image", "video", "audio"].includes(m.media_type) || !m.mime_type.startsWith(`${m.media_type}/`) || !settings.formats.includes(m.mime_type as typeof REFERENCE_FORMATS[number]))
      return "A reference file has an unsupported format.";
    if (m.size_bytes > referenceSizeLimit(m.mime_type)) return "A reference exceeds the upload size limit.";
  }
  if (requireVisual && !media.some((m) => m.media_type === "image" || m.media_type === "video")) return "Add at least one image or video reference. Audio alone is not supported.";
  return null;
}

export function referenceSizeLimit(mime: string) { return (mime.startsWith("image/") ? 10 : 20) * 1024 * 1024; }

export function referencePayload(media: (ReferenceMedia & { url: string })[]): Record<string, string[]> {
  const payload: Record<string, string[]> = {};
  for (const kind of ["image", "video", "audio"] as const) {
    const urls = media.filter((m) => m.media_type === kind).map((m) => m.url);
    if (urls.length) payload[`${kind}_urls`] = urls;
  }
  return payload;
}

const SEEDANCE_RESOLUTIONS = ["480p", "720p", "1080p", "4k"];
const SEEDANCE_RATIOS = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"];
/** Converts settings to the JSON types the official Seedance 2.0 schema requires (duration is an
 * integer, generate_audio a boolean), whatever type the stored model settings or the browser used. */
export function providerVideoParams(endpoint: string, params: Record<string, unknown>): { ok: true; params: Record<string, unknown> } | { ok: false; reason: string } {
  if (!endpoint.startsWith(seedance)) return { ok: true, params };
  const out: Record<string, unknown> = { ...params };
  if (out["duration"] != null) {
    const duration = typeof out["duration"] === "string" ? Number(out["duration"].trim() || NaN) : out["duration"];
    if (typeof duration !== "number" || !Number.isInteger(duration) || duration < 4 || duration > 15) return { ok: false, reason: "Duration must be a whole number of seconds from 4 to 15." };
    out["duration"] = duration;
  }
  if (out["generate_audio"] != null) out["generate_audio"] = out["generate_audio"] === true || out["generate_audio"] === "true";
  if (out["resolution"] != null) {
    out["resolution"] = String(out["resolution"]);
    if (!SEEDANCE_RESOLUTIONS.includes(out["resolution"] as string)) return { ok: false, reason: "Choose a supported resolution." };
  }
  if (out["aspect_ratio"] != null) {
    out["aspect_ratio"] = String(out["aspect_ratio"]);
    if (!SEEDANCE_RATIOS.includes(out["aspect_ratio"] as string)) return { ok: false, reason: "Choose a supported aspect ratio." };
    if (endpoint.endsWith("/image-to-video")) delete out["aspect_ratio"];
  }
  return { ok: true, params: out };
}

export function videoParamFields(endpoint: string, mode: VideoMode, original: ParamField[]): ParamField[] {
  if (!videoCapabilities(endpoint).referenceEndpoint || mode === "text-to-video") return original;
  const fields = original.filter((f) => ["duration", "resolution", "generate_audio", ...(mode === "reference-to-video" ? ["aspect_ratio"] : [])].includes(f.key)).map((f) => {
    if (f.key === "duration") return { ...f, min: 4, max: Math.min(f.max ?? 15, 15), ...(f.options ? { options: f.options.filter((o) => Number(o) >= 4 && Number(o) <= 15) } : {}) };
    if (f.key === "resolution") return { ...f, type: "select" as const, options: (f.options ?? ["480p", "720p", "1080p", "4k"]).filter((o) => ["480p", "720p", "1080p", "4k"].includes(String(o))) };
    if (f.key === "aspect_ratio") return { ...f, type: "select" as const, options: (f.options ?? ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"]).filter((o) => ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"].includes(String(o))) };
    return f;
  });
  if (mode === "image-to-video") fields.push({ key: "image_url", label: "Reference image", type: "image_url", required: true });
  return fields;
}

/** Inspect bytes as well as the declared MIME, so arbitrary documents cannot be signed as media. */
export function matchesReferenceBytes(mime: string, bytes: Uint8Array): boolean {
  const text = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (mime === "image/png") return bytes[0] === 137 && text(1, 4) === "PNG";
  if (mime === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (mime === "image/webp") return text(0, 4) === "RIFF" && text(8, 12) === "WEBP";
  if (["video/mp4", "video/quicktime", "audio/mp4"].includes(mime)) return text(4, 8) === "ftyp";
  if (mime === "video/webm") return bytes[0] === 26 && bytes[1] === 69 && bytes[2] === 223 && bytes[3] === 163;
  if (mime === "audio/wav" || mime === "audio/x-wav") return text(0, 4) === "RIFF" && text(8, 12) === "WAVE";
  if (mime === "audio/ogg") return text(0, 4) === "OggS";
  if (mime === "audio/mpeg") return text(0, 3) === "ID3" || (bytes[0] === 255 && ((bytes[1] ?? 0) & 224) === 224);
  return false;
}
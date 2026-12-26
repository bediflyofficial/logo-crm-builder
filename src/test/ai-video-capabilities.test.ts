import { describe, expect, it } from "vitest";
import { matchesReferenceBytes, referencePayload, validateReferences, validateReferenceSettings, videoCapabilities, videoParamFields, providerVideoParams, type ReferenceMedia, type ReferenceSettings } from "@/lib/ai-video-capabilities";
import { buildModelParams, calculateCredits, type PricingModel } from "@/lib/ai-studio-rules";

const endpoint = "bytedance/seedance-2.0/text-to-video";
const settings: ReferenceSettings = { enabled: true, image: true, video: true, audio: true, maxCount: 15, formats: ["image/png", "video/mp4", "audio/mpeg"] };
const image: ReferenceMedia = { id: "i1", media_type: "image", mime_type: "image/png", file_name: "test.png", size_bytes: 100 };
const video: ReferenceMedia = { id: "v1", media_type: "video", mime_type: "video/mp4", file_name: "test.mp4", size_bytes: 100 };
const audio: ReferenceMedia = { id: "a1", media_type: "audio", mime_type: "audio/mpeg", file_name: "test.mp3", size_bytes: 100 };

describe("documented video capabilities", () => {
  it("maps Seedance variants without adding duplicate model entries", () => {
    for (const mode of ["text-to-video", "image-to-video", "reference-to-video"]) expect(videoCapabilities(`bytedance/seedance-2.0/${mode}`).referenceEndpoint).toBe("bytedance/seedance-2.0/reference-to-video");
  });
  it("fails closed for unsupported and future endpoints", () => {
    for (const e of ["kling-video/v2.5-turbo/pro/image-to-video", "kling-video/v2.5-turbo/standard/image-to-video", "minimax/hailuo-2.3/standard/image-to-video", "new/model/reference-to-video"]) {
      expect(videoCapabilities(e).referenceEndpoint).toBeNull();
      expect(validateReferenceSettings(e, settings)).toMatch(/does not document/);
    }
  });
  it("accepts mixed references and maps only official arrays", () => {
    expect(validateReferences(endpoint, settings, [image, video, audio])).toBeNull();
    expect(referencePayload([image, video, audio].map((m) => ({ ...m, url: `https://private.test/${m.id}` })))).toEqual({ image_urls: ["https://private.test/i1"], video_urls: ["https://private.test/v1"], audio_urls: ["https://private.test/a1"] });
  });
  it("omits empty arrays", () => expect(referencePayload([{ ...image, url: "https://private.test/i1" }])).toEqual({ image_urls: ["https://private.test/i1"] }));
  it("requires a visual reference, not audio alone", () => {
    expect(validateReferences(endpoint, settings, [audio])).toMatch(/Audio alone/);
    expect(validateReferences(endpoint, settings, [])).toMatch(/at least one/);
  });
  it("enforces official per-type limits and configured total", () => {
    expect(validateReferences(endpoint, settings, Array.from({ length: 10 }, (_, i) => ({ ...image, id: `i${i}` })))).toMatch(/9 image/);
    expect(validateReferences(endpoint, settings, Array.from({ length: 4 }, (_, i) => ({ ...video, id: `v${i}` })))).toMatch(/3 video/);
    expect(validateReferences(endpoint, settings, [image, ...Array.from({ length: 4 }, (_, i) => ({ ...audio, id: `a${i}` }))])).toMatch(/3 audio/);
    expect(validateReferences(endpoint, { ...settings, maxCount: 1 }, [image, video])).toMatch(/at most 1/);
  });
  it("enforces admin switches, types, formats, size and deduplication", () => {
    expect(validateReferences(endpoint, { ...settings, enabled: false }, [image])).toMatch(/not enabled/);
    expect(validateReferences(endpoint, { ...settings, video: false }, [image, video])).toMatch(/disabled/);
    expect(validateReferences(endpoint, settings, [{ ...image, mime_type: "image/svg+xml" }])).toMatch(/unsupported/);
    expect(validateReferences(endpoint, settings, [{ ...image, size_bytes: 11 * 1024 * 1024 }])).toMatch(/size limit/);
    expect(validateReferences(endpoint, settings, [image, image])).toMatch(/duplicate/);
  });
  it("does not allow an audio-only enabled configuration", () => expect(validateReferenceSettings(endpoint, { ...settings, image: false, video: false })).toMatch(/audio alone/));
  it("never mixes frame and reference parameters", () => {
    const fields = [{ key: "image_url", label: "Image", type: "image_url" as const }, { key: "duration", label: "Duration", type: "number" as const, default: 5 }];
    const referenceFields = videoParamFields(endpoint, "reference-to-video", fields);
    expect(referenceFields.some((f) => f.key === "image_url")).toBe(false);
    expect(buildModelParams(referenceFields, { duration: 16 }).ok).toBe(false);
    expect(buildModelParams(referenceFields, { image_url: "https://x/y.png" }).ok).toBe(false);
    expect(videoParamFields(endpoint, "text-to-video", fields)).toBe(fields);
  });
  it("rejects documents disguised as media", () => {
    expect(matchesReferenceBytes("image/png", new TextEncoder().encode("not an image"))).toBe(false);
    expect(matchesReferenceBytes("image/png", new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
    expect(matchesReferenceBytes("video/mp4", new TextEncoder().encode("0000ftypisom"))).toBe(true);
    expect(matchesReferenceBytes("application/pdf", new TextEncoder().encode("%PDF"))).toBe(false);
  });
  it("uses the existing reference credit adjustment once, regardless of reference count", () => {
    const model: PricingModel = { pricing_method: "fixed", base_credits: 100, min_credits: 1, duration_multipliers: {}, resolution_multipliers: {}, audio_multiplier: 1, reference_adjustment: 10, charge_per_output: false, markup_percent: 0, params_schema: [] };
    expect(calculateCredits(model, {}, { referencePresent: true })).toEqual({ ok: true, credits: 110 });
    expect(calculateCredits(model, {})).toEqual({ ok: true, credits: 100 });
  });
});
describe("Seedance 2.0 provider payload types", () => {
  const stored = [
    { key: "duration", label: "Duration", type: "select" as const, default: "5", options: ["4", "5", "6", "8", "10", "12", "15"] },
    { key: "resolution", label: "Resolution", type: "select" as const, default: "720p", options: ["480p", "720p", "1080p", "4k"] },
    { key: "aspect_ratio", label: "Aspect Ratio", type: "select" as const, default: "16:9", options: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"] },
    { key: "generate_audio", label: "Generate Audio", type: "boolean" as const, default: true },
  ];
  const send = (mode: "text-to-video" | "image-to-video" | "reference-to-video", input: Record<string, unknown>) => {
    const built = buildModelParams(videoParamFields(endpoint, mode, stored).filter((f) => f.key !== "image_url"), input);
    if (!built.ok) throw new Error(built.reason);
    const typed = providerVideoParams(`bytedance/seedance-2.0/${mode}`, built.params);
    if (!typed.ok) throw new Error(typed.reason);
    return typed.params;
  };
  it("sends duration as an integer and generate_audio as a boolean in every mode", () => {
    for (const mode of ["text-to-video", "image-to-video", "reference-to-video"] as const) {
      const params = send(mode, { duration: "5", resolution: "720p", generate_audio: "true" });
      expect(params["duration"]).toBe(5);
      expect(JSON.stringify(params)).toContain('"duration":5');
      expect(params["generate_audio"]).toBe(true);
      expect(params["resolution"]).toBe("720p");
    }
  });
  it("keeps aspect_ratio for text and reference modes and omits it for image-to-video", () => {
    expect(send("text-to-video", {})["aspect_ratio"]).toBe("16:9");
    expect(send("reference-to-video", {})["aspect_ratio"]).toBe("16:9");
    expect("aspect_ratio" in send("image-to-video", {})).toBe(false);
  });
  it("rejects durations the documented schema does not allow", () => {
    for (const duration of ["5.5", 3, 16, "abc", ""]) expect(providerVideoParams(endpoint, { duration }).ok).toBe(false);
  });
  it("leaves other providers' settings untouched", () => {
    const params = { duration: "5" };
    expect(providerVideoParams("kling-video/v2.5-turbo/pro/text-to-video", params)).toEqual({ ok: true, params });
  });
});

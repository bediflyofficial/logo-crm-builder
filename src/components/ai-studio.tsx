import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Film, Image as ImageIcon, LoaderCircle, Lock, RefreshCw, Sparkles, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { callAiApi } from "@/lib/ai-studio-client";
import type { ParamField } from "@/lib/ai-studio-rules";
import { AiReferenceUpload } from "@/components/ai-reference-upload";
import { NO_REFERENCES, referenceSettings, videoCapabilities, videoParamFields, VIDEO_MODES, type VideoMode, type ReferenceMedia, type ReferenceSettings } from "@/lib/ai-video-capabilities";

type StudioModel = { id: string; name: string; description: string; generationType: "image" | "video"; generationMode: string; paramsSchema: ParamField[]; priced: boolean; fixedFrom: number | null; verified: string; endpointPath: string; referenceSettings: ReferenceSettings };
type Wallet = { subscription: number; bonus: number; purchased: number; subscriptionAllocated: number; bonusAllocated: number; purchasedAllocated: number; total: number; allocated: number; nextExpiry: string | null; usedThisMonth: number };
type Subscription = { planName: string | null; price: number | null; currency: string | null; billingCycle: string | null; monthlyCredits: number | null; status: string; start: string | null; end: string | null; maxVideoDuration: number | null; allowedResolutions: string[] };
type StudioState = { blocked: string | null; blockMessage: string | null; isWorkspaceAdmin: boolean; membersCanGenerate: boolean; wallet: Wallet; subscription: Subscription; models: StudioModel[] };
type MediaRef = { id: string; media_type: string; file_name: string; saved_to_library: boolean };
type Generation = { id: string; status: string; modelName: string; generationType: string; prompt: string; params: Record<string, unknown>; creditsReserved: number; creditsCharged: number; creditsRefunded: number; errorMessage: string | null; mediaSaved: boolean; createdAt: string; completedAt: string | null; cancelable: boolean; media?: MediaRef[] };
type Quote = { priced: true; credits: number; balance: number; remainingAfter: number; sufficient: boolean } | { priced: false; reason: string; balance: number };

const n = (v: number | null | undefined) => (v ?? 0).toLocaleString("en-US");
const date = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString() : "—");
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
const STATUS_LABEL: Record<string, string> = { reserved: "Starting", submit_uncertain: "Checking with provider", queued: "Queued", in_progress: "Processing", completed: "Completed", failed: "Failed", nsfw: "Content rejected", canceled: "Canceled" };

export function AiStudio({ organizationId }: { organizationId: string | null }) {
  const state = useQuery({ queryKey: ["ai-studio", organizationId], queryFn: () => callAiApi<StudioState>("studio-state", { organizationId }), enabled: Boolean(organizationId), retry: false });
  if (!organizationId) return <div className="crm-card p-8 text-center text-sm text-muted-foreground">Choose a workspace to open AI Studio.</div>;
  if (state.isPending) return <p className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />Loading AI Studio</p>;
  if (state.error) return <div role="alert" className="crm-card p-6 text-sm text-destructive">{state.error.message}</div>;
  const s = state.data;
  const locked = s.blocked && s.blocked !== "AI_CREDITS_EXHAUSTED";
  return <div className="space-y-5">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div><p className="text-xs font-semibold tracking-[0.14em] text-primary">BEDIFLY AI</p><h1 className="text-2xl font-semibold">AI Studio</h1><p className="text-sm text-muted-foreground">Create images and videos with your workspace's Bedifly AI Credits.</p></div>
      <div className="crm-card px-4 py-3 text-right"><p className="text-xs text-muted-foreground">Available credits</p><p className="text-xl font-semibold">{n(s.wallet.total)}</p></div>
    </header>
    {s.blocked && <div role="alert" className="crm-card flex items-start gap-3 border-l-4 border-l-accent p-4 text-sm"><Lock className="mt-0.5 size-4 shrink-0" /><p>{s.blockMessage}</p></div>}
    <Tabs defaultValue={locked ? "usage" : "image"}>
      <TabsList className="flex h-auto flex-wrap justify-start">
        <TabsTrigger value="image">Image generation</TabsTrigger><TabsTrigger value="video">Video generation</TabsTrigger><TabsTrigger value="history">Generation history</TabsTrigger><TabsTrigger value="library">Media library</TabsTrigger><TabsTrigger value="usage">My AI usage</TabsTrigger><TabsTrigger value="subscription">My subscription</TabsTrigger>
      </TabsList>
      <TabsContent value="image"><Generator type="image" organizationId={organizationId} state={s} /></TabsContent>
      <TabsContent value="video"><Generator type="video" organizationId={organizationId} state={s} /></TabsContent>
      <TabsContent value="history"><History organizationId={organizationId} models={s.models} /></TabsContent>
      <TabsContent value="library"><Library organizationId={organizationId} /></TabsContent>
      <TabsContent value="usage"><Usage organizationId={organizationId} /></TabsContent>
      <TabsContent value="subscription"><SubscriptionPanel organizationId={organizationId} state={s} /></TabsContent>
    </Tabs>
  </div>;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(",")[1] ?? ""); r.onerror = () => reject(new Error("The file could not be read.")); r.readAsDataURL(file); });
}

function Generator({ type, organizationId, state }: { type: "image" | "video"; organizationId: string; state: StudioState }) {
  const qc = useQueryClient();
  const models = state.models.filter((m) => m.generationType === type);
  const [modelId, setModelId] = useState(models[0]?.id ?? "");
  const model = models.find((m) => m.id === modelId);
  const [prompt, setPrompt] = useState("");
  const [params, setParams] = useState<Record<string, unknown>>({});
  const [videoMode, setVideoMode] = useState<VideoMode | null>(null);
  const [references, setReferences] = useState<ReferenceMedia[]>([]);
  const capability = videoCapabilities(model?.endpointPath ?? "");
  const mode = videoMode ?? (model?.endpointPath?.endsWith("/image-to-video") ? "image-to-video" : "text-to-video");
  const modeAvailable = (v: VideoMode) => capability.modes.includes(v) && (v !== "reference-to-video" || referenceSettings(model?.referenceSettings).enabled);
  const referenceMode = type === "video" && Boolean(capability.referenceEndpoint) && mode !== "text-to-video";
  const refSettings = mode === "image-to-video" ? { ...NO_REFERENCES, enabled: true, image: true, maxCount: 1, formats: ["image/png", "image/jpeg", "image/webp"] as ReferenceSettings["formats"] } : referenceSettings(model?.referenceSettings);
  const [preview, setPreview] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  useEffect(() => { setParams({}); setPreview({}); setQuote(null); setVideoMode(null); setReferences([]); }, [modelId, organizationId]);
  const disabled = Boolean(state.blocked) || !model;

  async function upload(field: ParamField, file: File | undefined) {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) { toast.error("Use a JPG, PNG or WebP image."); return; }
    if (file.size > 10 * 1024 * 1024) { toast.error("Reference images must be 10 MB or smaller."); return; }
    setUploading(true);
    try { const r = await callAiApi<{ url: string }>("upload-reference", { organizationId, contentType: file.type, dataBase64: await fileToBase64(file) }); setParams((p) => ({ ...p, [field.key]: r.url })); setPreview((p) => ({ ...p, [field.key]: URL.createObjectURL(file) })); setQuote(null); }
    catch (e) { toast.error(errText(e)); } finally { setUploading(false); }
  }
  async function review() {
    if (!model) return;
    if (prompt.trim().length < 3) { toast.error("Write a prompt of at least 3 characters."); return; }
    setBusy(true);
    try { setQuote(await callAiApi<Quote>("quote", { organizationId, modelId: model.id, prompt, params, ...(type === "video" ? { videoMode: mode, referenceIds: references.map((m) => m.id) } : {}) })); } catch (e) { toast.error(errText(e)); } finally { setBusy(false); }
  }
  async function confirm() {
    if (!model || !quote || !quote.priced) return;
    setBusy(true);
    try {
      const r = await callAiApi<{ generation: Generation }>("generate", { organizationId, modelId: model.id, prompt, params, ...(type === "video" ? { videoMode: mode, referenceIds: references.map((m) => m.id) } : {}), idempotencyKey: crypto.randomUUID(), confirmedCredits: quote.credits });
      setActiveId(r.generation.id); setQuote(null); toast.success("Generation started.");
      void qc.invalidateQueries({ queryKey: ["ai-studio", organizationId] });
    } catch (e) { toast.error(errText(e)); } finally { setBusy(false); }
  }

  if (!models.length) return <div className="crm-card mt-4 p-8 text-center text-sm text-muted-foreground">{state.blocked ? state.blockMessage : `No ${type} models are included in your plan yet.`}</div>;
  return <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
    <section className="crm-card space-y-4 p-5">
      <label className="block text-sm font-medium">Model
        <select className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={modelId} onChange={(e) => setModelId(e.target.value)} disabled={Boolean(state.blocked) || uploading || busy}>{models.map((m) => <option key={m.id} value={m.id}>{m.name}{m.fixedFrom ? ` — from ${m.fixedFrom} credits` : ""}</option>)}</select>
      </label>
      {model && <p className="text-xs text-muted-foreground">{model.description} · {type === "video" ? mode : model.generationMode}{model.verified !== "live_verified" ? " · settings from Higgsfield's documentation" : ""}{!model.priced ? " · not priced yet" : ""}</p>}
      {type === "video" && <fieldset disabled={disabled || uploading || busy}><legend className="mb-2 text-sm font-medium">Generation mode</legend><div className="flex flex-wrap gap-2">{VIDEO_MODES.map((v) => <Button key={v} type="button" size="sm" variant={mode === v ? "default" : "outline"} aria-pressed={mode === v} disabled={!modeAvailable(v)} title={modeAvailable(v) ? undefined : "Not supported by this model"} onClick={() => { setVideoMode(v); setParams({}); setReferences([]); setQuote(null); }}>{v === "text-to-video" ? "Text-to-Video" : v === "image-to-video" ? "Image-to-Video" : "Reference-to-Video"}{modeAvailable(v) ? "" : " (unavailable)"}</Button>)}</div>{!modeAvailable("reference-to-video") && <p className="mt-2 text-xs text-muted-foreground">Reference-to-Video is unavailable for this model. Choose a compatible model to add references.</p>}</fieldset>}
      <label className="block text-sm font-medium">Prompt
        <Textarea className="mt-1 min-h-32" value={prompt} maxLength={4000} onChange={(e) => { setPrompt(e.target.value); setQuote(null); }} placeholder={type === "image" ? "Describe the image: subject, setting, lighting, style…" : "Describe the scene, motion and camera…"} disabled={disabled} />
        <span className="mt-1 block text-right text-xs text-muted-foreground">{prompt.length}/4000 · clear, specific prompts work best</span>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">{(model ? (type === "video" ? videoParamFields(model.endpointPath, mode, model.paramsSchema) : model.paramsSchema) : []).filter((f) => !referenceMode || f.type !== "image_url").map((f) => <ParamInput key={f.key} field={f} value={params[f.key]} preview={preview[f.key]} disabled={disabled || uploading} onChange={(v) => { setParams((p) => ({ ...p, [f.key]: v })); setQuote(null); }} onUpload={(file) => void upload(f, file)} />)}</div>
      {referenceMode && model && <AiReferenceUpload key={`${model.id}:${mode}`} organizationId={organizationId} modelId={model.id} endpoint={model.endpointPath} settings={refSettings} mode={mode} value={references} onChange={(v) => { setReferences(v); setQuote(null); }} onBusy={setUploading} disabled={disabled || busy} />}
      {uploading && <p className="flex items-center gap-2 text-xs text-muted-foreground"><LoaderCircle className="size-3 animate-spin" />Uploading reference</p>}
      {!quote ? <Button onClick={() => void review()} disabled={disabled || busy || uploading}>{busy ? <LoaderCircle className="size-4 animate-spin" /> : <Sparkles className="size-4" />}Review cost</Button> :
        <div className="rounded-md border border-border p-4 text-sm">
          {quote.priced ? <>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4"><div><dt className="text-xs text-muted-foreground">Model</dt><dd>{model?.name}</dd></div><div><dt className="text-xs text-muted-foreground">Credits required</dt><dd className="font-semibold">{n(quote.credits)}</dd></div><div><dt className="text-xs text-muted-foreground">Current balance</dt><dd>{n(quote.balance)}</dd></div><div><dt className="text-xs text-muted-foreground">After generation</dt><dd>{quote.sufficient ? n(quote.remainingAfter) : "—"}</dd></div></dl>
            <p className="mt-2 text-xs text-muted-foreground">Settings: {Object.entries(params).filter(([k]) => !k.endsWith("_url")).map(([k, v]) => `${k.replace(/_/g, " ")} ${String(v)}`).join(" · ") || "defaults"}</p>
            {!quote.sufficient && <p className="mt-2 text-destructive">Insufficient AI Credits. Your balance is {n(quote.balance)} credits, but this generation requires {n(quote.credits)} credits. Please upgrade your plan or contact Bedifly.</p>}
            <div className="mt-3 flex gap-2"><Button onClick={() => void confirm()} disabled={busy || !quote.sufficient}>{busy && <LoaderCircle className="size-4 animate-spin" />}Confirm and generate</Button><Button variant="outline" onClick={() => setQuote(null)}>Change settings</Button></div>
          </> : <p className="text-destructive">{quote.reason}</p>}
        </div>}
    </section>
    <aside className="space-y-3">{activeId ? <GenerationCard organizationId={organizationId} generationId={activeId} onRegenerate={() => { setActiveId(null); void review(); }} /> : <div className="crm-card p-6 text-center text-sm text-muted-foreground">{type === "image" ? <ImageIcon className="mx-auto mb-2 size-6" /> : <Film className="mx-auto mb-2 size-6" />}Your result will appear here.</div>}</aside>
  </div>;
}

function ParamInput({ field, value, preview, disabled, onChange, onUpload }: { field: ParamField; value: unknown; preview?: string | undefined; disabled: boolean; onChange: (v: unknown) => void; onUpload: (f: File | undefined) => void }) {
  const current = value ?? field.default;
  const label = <span className="text-sm font-medium">{field.label}{field.required ? " *" : ""}</span>;
  if (field.type === "select") return <label className="block">{label}<select className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm" disabled={disabled} value={String(current ?? "")} onChange={(e) => onChange(e.target.value)}>{field.options?.map((o) => <option key={String(o)} value={String(o)}>{String(o)}</option>)}</select></label>;
  if (field.type === "boolean") return <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2">{label}<Switch checked={Boolean(current)} disabled={disabled} onCheckedChange={onChange} /></label>;
  if (field.type === "number") return <label className="block">{label}<Input className="mt-1" type="number" min={field.min} max={field.max} step={field.step} disabled={disabled} value={String(current ?? "")} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} /></label>;
  if (field.type === "image_url") return <div className="sm:col-span-2">{label}<label className="mt-1 flex cursor-pointer items-center gap-3 rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground">{preview ? <img src={preview} alt="Reference preview" className="size-16 rounded object-cover" /> : <Upload className="size-5" />}<span>{value ? "Reference uploaded — click to replace" : "Upload JPG, PNG or WebP (max 10 MB)"}</span><input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={disabled} onChange={(e) => onUpload(e.target.files?.[0])} /></label></div>;
  return <label className="block sm:col-span-2">{label}<Textarea className="mt-1" disabled={disabled} maxLength={2000} value={String(current ?? "")} onChange={(e) => onChange(e.target.value)} /></label>;
}

function MediaPreview({ organizationId, media }: { organizationId: string; media: MediaRef }) {
  const link = useQuery({ queryKey: ["ai-media-url", media.id], queryFn: () => callAiApi<{ url: string; downloadUrl: string; mediaType: string }>("media-url", { organizationId, mediaId: media.id }), staleTime: 50 * 60_000 });
  if (!link.data) return <div className="grid aspect-square place-items-center rounded bg-muted"><LoaderCircle className="size-4 animate-spin" /></div>;
  return <div className="space-y-2">{link.data.mediaType === "video" ? <video src={link.data.url} controls className="w-full rounded" /> : <img src={link.data.url} alt={media.file_name} className="w-full rounded object-cover" />}<a href={link.data.downloadUrl} className="inline-flex items-center gap-1 text-xs font-medium text-primary"><Download className="size-3" />Download</a></div>;
}

function GenerationCard({ organizationId, generationId, onRegenerate }: { organizationId: string; generationId: string; onRegenerate: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["ai-generation", generationId],
    queryFn: () => callAiApi<{ generation: Generation; media: MediaRef[] }>("generation-status", { organizationId, generationId }),
    refetchInterval: (query) => { const st = query.state.data?.generation.status; return st && ["completed", "failed", "nsfw", "canceled"].includes(st) ? false : 5000; },
  });
  const g = q.data?.generation;
  useEffect(() => { if (g && ["completed", "failed", "nsfw", "canceled"].includes(g.status)) void qc.invalidateQueries({ queryKey: ["ai-studio", organizationId] }); }, [g?.status, qc, organizationId, g]);
  if (!g) return <div className="crm-card p-6"><LoaderCircle className="size-4 animate-spin" /></div>;
  const running = !["completed", "failed", "nsfw", "canceled"].includes(g.status);
  async function cancel() { try { const r = await callAiApi<{ message: string }>("cancel-generation", { organizationId, generationId }); toast.message(r.message); void q.refetch(); } catch (e) { toast.error(errText(e)); } }
  async function save(media: MediaRef) { try { await callAiApi("media-update", { organizationId, mediaId: media.id, savedToLibrary: !media.saved_to_library }); toast.success(media.saved_to_library ? "Removed from Media Library." : "Saved to Media Library."); void q.refetch(); void qc.invalidateQueries({ queryKey: ["ai-media", organizationId] }); } catch (e) { toast.error(errText(e)); } }
  return <div className="crm-card space-y-3 p-4 text-sm">
    <div className="flex items-center justify-between"><span className="font-medium">{g.modelName}</span><span className="rounded-md border border-border px-2 py-0.5 text-xs">{STATUS_LABEL[g.status] ?? g.status}</span></div>
    {running && <><Progress value={g.status === "in_progress" ? 60 : 25} /><p className="text-xs text-muted-foreground">This can take from a few seconds to several minutes.</p></>}
    {g.errorMessage && <p className="text-xs text-destructive">{g.errorMessage}</p>}
    {q.data?.media.map((m) => <div key={m.id} className="space-y-2"><MediaPreview organizationId={organizationId} media={m} /><Button size="sm" variant="outline" onClick={() => void save(m)}>{m.saved_to_library ? "Saved to library" : "Save to Media Library"}</Button></div>)}
    {g.status === "completed" && !g.mediaSaved && <p className="text-xs text-muted-foreground">Copying the result to your storage…</p>}
    <p className="text-xs text-muted-foreground">Credits: {n(g.creditsReserved)} reserved{g.creditsRefunded ? ` · ${n(g.creditsRefunded)} refunded` : ""}</p>
    <div className="flex gap-2">{g.cancelable && <Button size="sm" variant="outline" onClick={() => void cancel()}><X className="size-3" />Cancel</Button>}{!running && <Button size="sm" variant="outline" onClick={onRegenerate}><RefreshCw className="size-3" />Regenerate</Button>}</div>
  </div>;
}

function History({ organizationId, models }: { organizationId: string; models: StudioModel[] }) {
  const [type, setType] = useState("all"); const [status, setStatus] = useState("all"); const [modelId, setModelId] = useState("all"); const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["ai-history", organizationId, type, status, modelId, from, to], queryFn: () => callAiApi<{ generations: Generation[] }>("list-generations", { organizationId, type, status, modelId, from: from ? new Date(from).toISOString() : undefined, to: to ? new Date(`${to}T23:59:59`).toISOString() : undefined }) });
  const sel = "h-9 rounded-md border border-input bg-background px-2 text-sm";
  return <div className="mt-4 space-y-3">
    <div className="flex flex-wrap gap-2"><select aria-label="Type" className={sel} value={type} onChange={(e) => setType(e.target.value)}><option value="all">All types</option><option value="image">Image</option><option value="video">Video</option></select><select aria-label="Status" className={sel} value={status} onChange={(e) => setStatus(e.target.value)}><option value="all">All statuses</option>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select><select aria-label="Model" className={sel} value={modelId} onChange={(e) => setModelId(e.target.value)}><option value="all">All models</option>{models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select><Input aria-label="From date" type="date" className="h-9 w-auto" value={from} onChange={(e) => setFrom(e.target.value)} /><Input aria-label="To date" type="date" className="h-9 w-auto" value={to} onChange={(e) => setTo(e.target.value)} /></div>
    {q.isPending ? <LoaderCircle className="size-4 animate-spin" /> : !q.data?.generations.length ? <div className="crm-card p-8 text-center text-sm text-muted-foreground">No generations yet.</div> :
      <div className="crm-card overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-border text-left text-xs text-muted-foreground"><th className="p-3">Prompt</th><th className="p-3">Model</th><th className="p-3">Type</th><th className="p-3">Status</th><th className="p-3">Credits</th><th className="p-3">Date</th><th className="p-3">Actions</th></tr></thead><tbody>
        {q.data.generations.map((g) => <tr key={g.id} className="border-b border-border align-top"><td className="max-w-xs p-3"><p className="line-clamp-2">{g.prompt}</p>{open === g.id && <div className="mt-2 grid gap-2 sm:grid-cols-2">{g.media?.map((m) => <MediaPreview key={m.id} organizationId={organizationId} media={m} />)}</div>}</td><td className="p-3">{g.modelName}</td><td className="p-3 capitalize">{g.generationType}</td><td className="p-3">{STATUS_LABEL[g.status] ?? g.status}</td><td className="p-3">{n(g.creditsReserved - g.creditsRefunded)}</td><td className="p-3">{date(g.createdAt)}</td><td className="p-3">{g.media?.length ? <Button size="sm" variant="outline" onClick={() => setOpen(open === g.id ? null : g.id)}>{open === g.id ? "Hide" : "Preview"}</Button> : "—"}</td></tr>)}
      </tbody></table></div>}
  </div>;
}

function Library({ organizationId }: { organizationId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["ai-media", organizationId], queryFn: () => callAiApi<{ media: (MediaRef & { created_at: string })[] }>("list-media", { organizationId }) });
  async function rename(m: MediaRef) { const name = window.prompt("New file name", m.file_name)?.trim(); if (!name) return; try { await callAiApi("media-update", { organizationId, mediaId: m.id, fileName: name }); void qc.invalidateQueries({ queryKey: ["ai-media", organizationId] }); } catch (e) { toast.error(errText(e)); } }
  async function remove(m: MediaRef) { if (!window.confirm(`Delete “${m.file_name}”? Credit history is kept.`)) return; try { await callAiApi("media-delete", { organizationId, mediaId: m.id }); toast.success("File deleted."); void qc.invalidateQueries({ queryKey: ["ai-media", organizationId] }); } catch (e) { toast.error(errText(e)); } }
  if (q.isPending) return <LoaderCircle className="mt-4 size-4 animate-spin" />;
  if (!q.data?.media.length) return <div className="crm-card mt-4 p-8 text-center text-sm text-muted-foreground">Save results to your Media Library to keep them here.</div>;
  return <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{q.data.media.map((m) => <div key={m.id} className="crm-card space-y-2 p-3"><MediaPreview organizationId={organizationId} media={{ ...m, saved_to_library: true }} /><p className="truncate text-sm font-medium">{m.file_name}</p><div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => void rename(m)}>Rename</Button><Button size="sm" variant="outline" onClick={() => void remove(m)}><Trash2 className="size-3" />Delete</Button></div></div>)}</div>;
}

type UsageData = { subscription: Subscription; wallet: Wallet; stats: { images: number; videos: number; total: number; creditsUsed: number; failed: number; refunds: number }; transactions: { id: string; created_at: string; generation_id: string | null; transaction_type: string; credit_kind: string | null; amount: number; balance_after: number; reason: string | null; model: string | null }[] };

function WalletBars({ wallet }: { wallet: Wallet }) {
  const rows = [["Subscription credits", wallet.subscription, wallet.subscriptionAllocated], ["Bonus credits", wallet.bonus, wallet.bonusAllocated], ["Purchased credits", wallet.purchased, wallet.purchasedAllocated]] as const;
  const usedPct = wallet.allocated ? Math.round(((wallet.allocated - wallet.total) / wallet.allocated) * 100) : 0;
  return <div className="crm-card space-y-4 p-5"><div className="grid grid-cols-2 gap-3 sm:grid-cols-4"><Stat label="Total allocated" value={n(wallet.allocated)} /><Stat label="Used" value={n(wallet.allocated - wallet.total)} /><Stat label="Remaining" value={n(wallet.total)} /><Stat label="Used this month" value={n(wallet.usedThisMonth)} /></div><div><div className="mb-1 flex justify-between text-xs text-muted-foreground"><span>Overall usage</span><span>{usedPct}%</span></div><Progress value={usedPct} /></div>{rows.map(([label, rem, alloc]) => <div key={label}><div className="mb-1 flex justify-between text-xs"><span>{label}</span><span>{n(rem)} of {n(alloc)}</span></div><Progress value={alloc ? (rem / alloc) * 100 : 0} /></div>)}<p className="text-xs text-muted-foreground">Next credit expiry: {date(wallet.nextExpiry)}</p></div>;
}
function Stat({ label, value }: { label: string; value: string }) { return <div><p className="text-xs text-muted-foreground">{label}</p><p className="text-lg font-semibold">{value}</p></div>; }

function Usage({ organizationId }: { organizationId: string }) {
  const q = useQuery({ queryKey: ["ai-usage", organizationId], queryFn: () => callAiApi<UsageData>("usage", { organizationId }) });
  if (q.isPending) return <LoaderCircle className="mt-4 size-4 animate-spin" />;
  if (q.error) return <p className="mt-4 text-sm text-destructive">{q.error.message}</p>;
  const d = q.data;
  return <div className="mt-4 space-y-4"><WalletBars wallet={d.wallet} />
    <div className="crm-card grid grid-cols-2 gap-3 p-5 sm:grid-cols-6"><Stat label="Images" value={n(d.stats.images)} /><Stat label="Videos" value={n(d.stats.videos)} /><Stat label="Total generations" value={n(d.stats.total)} /><Stat label="Credits consumed" value={n(d.stats.creditsUsed)} /><Stat label="Failed" value={n(d.stats.failed)} /><Stat label="Credits refunded" value={n(d.stats.refunds)} /></div>
    <div className="crm-card overflow-x-auto"><h3 className="p-4 font-semibold">Credit transactions</h3>{!d.transactions.length ? <p className="px-4 pb-4 text-sm text-muted-foreground">No transactions yet.</p> : <table className="w-full text-sm"><thead><tr className="border-b border-border text-left text-xs text-muted-foreground"><th className="p-3">Date</th><th className="p-3">Generation</th><th className="p-3">Type</th><th className="p-3">Model</th><th className="p-3">Deducted</th><th className="p-3">Added/refunded</th><th className="p-3">Balance after</th></tr></thead><tbody>{d.transactions.map((t) => <tr key={t.id} className="border-b border-border"><td className="p-3">{new Date(t.created_at).toLocaleString()}</td><td className="p-3 font-mono text-xs">{t.generation_id?.slice(0, 8) ?? "—"}</td><td className="p-3 capitalize">{t.transaction_type.replace("_", " ")}{t.credit_kind ? ` · ${t.credit_kind}` : ""}</td><td className="p-3">{t.model ?? "—"}</td><td className="p-3">{t.amount < 0 ? n(-t.amount) : "—"}</td><td className="p-3">{t.amount > 0 ? n(t.amount) : "—"}</td><td className="p-3">{n(t.balance_after)}</td></tr>)}</tbody></table>}</div>
  </div>;
}

function SubscriptionPanel({ organizationId, state }: { organizationId: string; state: StudioState }) {
  const qc = useQueryClient();
  const s = state.subscription;
  const price = useMemo(() => (s.price != null && s.currency ? `${s.price.toLocaleString("en-US")} ${s.currency} / ${s.billingCycle === "yearly" ? "year" : "month"}` : "—"), [s]);
  async function toggle(v: boolean) { try { await callAiApi("set-member-generation", { organizationId, allowed: v }); toast.success("Team access updated."); void qc.invalidateQueries({ queryKey: ["ai-studio", organizationId] }); } catch (e) { toast.error(errText(e)); } }
  return <div className="mt-4 space-y-4"><div className="crm-card grid grid-cols-2 gap-4 p-5 sm:grid-cols-3"><Stat label="Current plan" value={s.planName ?? "No plan"} /><Stat label="Price" value={price} /><Stat label="Status" value={s.status === "none" ? "Not active" : s.status[0]!.toUpperCase() + s.status.slice(1)} /><Stat label="Monthly credits" value={n(s.monthlyCredits)} /><Stat label="Started" value={date(s.start)} /><Stat label="Renews / expires" value={date(s.end)} /></div>
    <WalletBars wallet={state.wallet} />
    {state.isWorkspaceAdmin && <div className="crm-card flex items-center justify-between gap-3 p-5"><div><p className="font-medium">Let sales team members generate</p><p className="text-sm text-muted-foreground">Workspace administrators can always generate when AI access is active.</p></div><Switch checked={state.membersCanGenerate} onCheckedChange={(v) => void toggle(v)} aria-label="Let sales team members generate" /></div>}
    <p className="text-sm text-muted-foreground">To upgrade, renew or add credits, contact your Bedifly account manager.</p></div>;
}

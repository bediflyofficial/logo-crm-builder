import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { callAiApi, uploadAiReference } from "@/lib/ai-studio-client";
import { validateReferences, referenceSizeLimit, type ReferenceMedia, type ReferenceSettings } from "@/lib/ai-video-capabilities";

export function AiReferenceUpload({ organizationId, modelId, endpoint, settings, mode, value, onChange, onBusy, disabled }: {
  organizationId: string; modelId: string; endpoint: string; settings: ReferenceSettings; mode: string;
  value: ReferenceMedia[]; onChange: (media: ReferenceMedia[]) => void; onBusy: (busy: boolean) => void; disabled: boolean;
}) {
  const [progress, setProgress] = useState<number | null>(null);
  const [showLibrary, setShowLibrary] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const library = useQuery({ queryKey: ["ai-reference-library", organizationId], queryFn: () => callAiApi<{ media: ReferenceMedia[] }>("list-media", { organizationId }), enabled: showLibrary });
  async function upload(files: FileList | null) {
    if (!files) return;
    let next = [...value];
    onBusy(true);
    try {
      for (const file of Array.from(files)) {
        const candidate = { id: crypto.randomUUID(), file_name: file.name, media_type: file.type.split("/")[0] ?? "", mime_type: file.type, size_bytes: file.size };
        const problem = validateReferences(endpoint, settings, [...next, candidate], false);
        if (problem || file.size > referenceSizeLimit(file.type)) throw new Error(problem ?? "Reference file exceeds the upload size limit.");
        setProgress(0);
        const media = await uploadAiReference(file, organizationId, modelId, mode, setProgress);
        next = [...next, media]; onChange(next);
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : "Reference upload failed."); }
    finally { setProgress(null); onBusy(false); }
  }
  function add(media: ReferenceMedia) {
    const problem = validateReferences(endpoint, settings, [...value, media], false);
    if (problem) toast.error(problem); else onChange([...value, media]);
  }
  const formats = settings.formats.filter((f) => (settings.image && f.startsWith("image/")) || (settings.video && f.startsWith("video/")) || (settings.audio && f.startsWith("audio/")));
  return <section className="space-y-3 rounded-md border border-border p-4" aria-label="Video references">
    <h3 className="text-sm font-medium">{mode === "image-to-video" ? "Reference image" : "Reference files"}</h3>
    <p className="text-xs text-muted-foreground">Up to {settings.maxCount} files. Images: 10 MB each; video/audio: 20 MB each. References are shared with Higgsfield only when you confirm generation. Seedance may trim video/audio to 15 seconds.</p>
    <Button type="button" disabled={disabled || progress !== null || value.length >= settings.maxCount} onClick={() => fileInput.current?.click()}><Plus className="size-4" />Add Reference</Button>
    <p className="text-xs text-muted-foreground">Accepted: {[settings.image && "images", settings.video && "videos", settings.audio && "audio"].filter(Boolean).join(", ")}.</p>
    <label className="sr-only">Upload references<input ref={fileInput} aria-label="Upload references" tabIndex={-1} type="file" accept={formats.join(",")} multiple={settings.maxCount > 1} disabled={disabled || progress !== null} onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} /></label>
    {progress !== null && <div role="status" className="space-y-1"><Progress value={progress} /><p className="text-xs">{progress === 100 ? "Saving private reference…" : `Uploading reference: ${progress}%`}</p></div>}
    <Button size="sm" variant="outline" disabled={disabled || progress !== null} onClick={() => setShowLibrary(!showLibrary)}>{showLibrary ? "Close media library" : "Choose from media library"}</Button>
    {showLibrary && <div className="max-h-56 space-y-2 overflow-y-auto">{library.error ? <p role="alert" className="text-xs text-destructive">{library.error.message}</p> : library.isPending ? <p className="text-xs">Loading media library…</p> : !library.data?.media.length ? <p className="text-xs text-muted-foreground">No saved media in this workspace.</p> : library.data.media.filter((m) => formats.includes(m.mime_type as ReferenceSettings["formats"][number])).map((m) => <Button key={m.id} size="sm" variant="outline" disabled={disabled || value.some((v) => v.id === m.id)} onClick={() => add(m)}>{m.file_name}</Button>)}</div>}
    <ul className="space-y-2">{value.map((m) => <li key={m.id} className="flex items-center gap-3 rounded-md border border-border p-2"><ReferencePreview organizationId={organizationId} media={m} /><span className="min-w-0 flex-1 truncate text-xs">{m.file_name}</span><Button size="sm" variant="ghost" aria-label={`Remove ${m.file_name}`} disabled={disabled || progress !== null} onClick={() => onChange(value.filter((v) => v.id !== m.id))}>Remove</Button></li>)}</ul>
  </section>;
}

function ReferencePreview({ organizationId, media }: { organizationId: string; media: ReferenceMedia }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { let active = true; void callAiApi<{ url: string }>("media-url", { organizationId, mediaId: media.id }).then((r) => { if (active) setUrl(r.url); }).catch(() => undefined); return () => { active = false; }; }, [organizationId, media.id]);
  if (!url) return <span className="text-xs text-muted-foreground">{media.media_type}</span>;
  if (media.media_type === "video") return <video src={url} controls preload="none" className="h-20 w-32 rounded" />;
  if (media.media_type === "audio") return <audio src={url} controls preload="none" className="w-40" />;
  return <img src={url} alt={media.file_name} loading="lazy" width={80} height={80} className="size-20 rounded object-cover" />;
}
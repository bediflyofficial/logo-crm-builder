import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { callAiApi } from "@/lib/ai-studio-client";
import { REFERENCE_FORMATS, referenceSettings, videoCapabilities } from "@/lib/ai-video-capabilities";

export function AiReferenceSettings({ modelId, endpoint, initial, onSaved }: { modelId: string; endpoint: string; initial: unknown; onSaved: () => void }) {
  const [settings, setSettings] = useState(() => referenceSettings(initial));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  if (!videoCapabilities(endpoint).referenceEndpoint) return <p className="text-xs text-muted-foreground">This model does not document Reference-to-Video support. Its existing generation mode is unchanged.</p>;
  async function save() {
    setBusy(true);
    try { await callAiApi("admin-save-references", { modelId, settings, reason }); toast.success("Reference settings saved."); onSaved(); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Reference settings could not be saved."); }
    finally { setBusy(false); }
  }
  return <section aria-label="Reference-to-Video controls" className="space-y-3 rounded-md border border-border p-4">
    <h3 className="text-sm font-semibold">Reference-to-Video controls</h3>
    <p className="text-xs text-muted-foreground">Documented Seedance 2.0 capabilities: up to 9 images, 3 videos and 3 audio files. Existing plan and workspace access still apply. Not live-tested until a generation succeeds.</p>
    {(["enabled", "image", "video", "audio"] as const).map((key) => <label key={key} className="flex items-center justify-between text-sm"><span>{key === "enabled" ? "Available to clients" : `Allow ${key} references`}</span><Switch disabled={busy} checked={settings[key]} onCheckedChange={(v) => setSettings({ ...settings, [key]: v })} /></label>)}
    <label className="block text-sm">Maximum reference count<Input type="number" min={1} max={15} value={settings.maxCount} onChange={(e) => setSettings({ ...settings, maxCount: Number(e.target.value) })} /></label>
    <fieldset><legend className="text-sm">Accepted formats</legend><div className="grid gap-1 sm:grid-cols-3">{REFERENCE_FORMATS.map((f) => <label key={f} className="flex items-center gap-2 text-xs"><input type="checkbox" checked={settings.formats.includes(f)} disabled={busy} onChange={(e) => setSettings({ ...settings, formats: e.target.checked ? [...settings.formats, f] : settings.formats.filter((v) => v !== f) })} />{f}</label>)}</div></fieldset>
    <label className="block text-sm">Reason for reference settings change<Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></label>
    <Button disabled={busy || reason.trim().length < 3} onClick={() => void save()}>Save reference settings</Button>
  </section>;
}
import { supabase } from "@/integrations/supabase/client";
import type { AiAction } from "./ai-studio-rules";

function apiBase() {
  return ((import.meta.env["VITE_CRM_ADMIN_API_URL"] as string | undefined) ?? "").replace(/\/+$/, "");
}

export async function callAiApi<T>(action: AiAction, data: unknown = {}): Promise<T> {
  const { data: session } = await supabase.auth.getSession();
  const token = session.session?.access_token;
  if (!token) throw new Error("Sign in again to continue.");
  const response = await fetch(`${apiBase()}/api/public/ai/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(data),
  });
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error ?? "The AI request could not be completed.");
  return payload;
}

/** Multipart upload with real byte progress; credentials stay in the existing authenticated API. */
export async function uploadAiReference(file: File, organizationId: string, modelId: string, videoMode: string, progress: (percent: number) => void): Promise<import("./ai-video-capabilities").ReferenceMedia> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error("Sign in again to continue.");
  const form = new FormData();
  form.set("organizationId", organizationId); form.set("modelId", modelId); form.set("videoMode", videoMode); form.set("file", file);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${apiBase()}/api/public/ai/upload-reference-file`);
    xhr.setRequestHeader("authorization", `Bearer ${data.session!.access_token}`);
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) progress(Math.round(event.loaded / event.total * 100)); };
    xhr.onload = () => {
      try { const result = JSON.parse(xhr.responseText) as { media: import("./ai-video-capabilities").ReferenceMedia; error?: string }; if (xhr.status >= 200 && xhr.status < 300) resolve(result.media); else reject(new Error(result.error ?? "Reference upload failed.")); }
      catch { reject(new Error("Reference upload failed.")); }
    };
    xhr.onerror = () => reject(new Error("Reference upload failed."));
    xhr.timeout = 120000; xhr.ontimeout = () => reject(new Error("Reference upload timed out."));
    xhr.send(form);
  });
}

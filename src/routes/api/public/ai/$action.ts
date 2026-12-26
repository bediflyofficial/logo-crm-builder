import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { isAllowedCrmOrigin } from "@/lib/crm-admin-rules";
import { AI_ACTIONS, type AiAction } from "@/lib/ai-studio-rules";

function corsHeaders(origin: string | null): Record<string, string> {
  const base: Record<string, string> = { "Cache-Control": "no-store", Vary: "Origin" };
  if (!isAllowedCrmOrigin(origin)) return base;
  return { ...base, "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Max-Age": "600" };
}

export const Route = createFileRoute("/api/public/ai/$action")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => {
        const origin = request.headers.get("origin");
        if (!isAllowedCrmOrigin(origin)) return new Response(null, { status: 403 });
        return new Response(null, { status: 204, headers: corsHeaders(origin) });
      },
      POST: async ({ request, params }) => {
        const origin = request.headers.get("origin");
        const headers = corsHeaders(origin);
        if (origin && !isAllowedCrmOrigin(origin)) return Response.json({ error: "Origin not allowed." }, { status: 403, headers });
        if (!(AI_ACTIONS as readonly string[]).includes(params.action)) return Response.json({ error: "Unknown AI action." }, { status: 404, headers });
        const { AdminError, authenticateCaller } = await import("@/lib/crm-admin.server");
        const { runAiAction } = await import("@/lib/ai-studio.server");
        try {
          const caller = await authenticateCaller(request);
          let body: unknown;
          if (params.action === "upload-reference-file") {
            if (Number(request.headers.get("content-length") ?? 0) > 21 * 1024 * 1024) throw new AdminError("Reference file exceeds the upload size limit.", 413);
            const reader = request.body?.getReader();
            if (!reader) throw new AdminError("Choose a reference file.", 400);
            const parts: Uint8Array[] = [];
            let total = 0;
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              total += value.byteLength;
              if (total > 21 * 1024 * 1024) { await reader.cancel(); throw new AdminError("Reference file exceeds the upload size limit.", 413); }
              parts.push(value);
            }
            const form = await new Response(new Blob(parts as BlobPart[]), { headers: { "content-type": request.headers.get("content-type") ?? "" } }).formData();
            body = { organizationId: form.get("organizationId"), modelId: form.get("modelId"), videoMode: form.get("videoMode"), file: form.get("file") };
          } else body = await request.json().catch(() => ({}));
          return Response.json(await runAiAction(params.action as AiAction, caller, body), { headers });
        } catch (error) {
          if (error instanceof AdminError) return Response.json({ error: error.message }, { status: error.status, headers });
          if (error instanceof z.ZodError) return Response.json({ error: error.issues[0]?.message ?? "Invalid input." }, { status: 400, headers });
          console.error("[ai api]", error instanceof Error ? error.message : "unknown");
          return Response.json({ error: "The AI request could not be completed." }, { status: 500, headers });
        }
      },
    },
  },
});

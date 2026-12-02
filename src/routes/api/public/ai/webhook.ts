import { createFileRoute } from "@tanstack/react-router";

/** Higgsfield completion webhook. Verified with the Standard Webhooks signature; status is re-read from the provider before settling. */
export const Route = createFileRoute("/api/public/ai/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = process.env["HIGGSFIELD_WEBHOOK_SECRET"];
        if (!secret) return new Response("Webhook not configured", { status: 503 });
        const raw = await request.text();
        const { verifyWebhookSignature, parseWebhookBody } = await import("@/lib/higgsfield.server");
        const valid = await verifyWebhookSignature(secret, { id: request.headers.get("webhook-id"), timestamp: request.headers.get("webhook-timestamp"), signature: request.headers.get("webhook-signature") }, raw);
        if (!valid) return new Response("Invalid signature", { status: 401 });
        let requestId = "";
        try {
          requestId = parseWebhookBody(JSON.parse(raw)).requestId;
        } catch {
          return new Response("Invalid body", { status: 400 });
        }
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { refreshGeneration } = await import("@/lib/ai-studio.server");
        const { data: gen } = await supabaseAdmin.from("ai_generations").select("*").eq("provider_request_id", requestId).maybeSingle();
        if (!gen) return new Response("ok");
        try {
          await refreshGeneration(gen, 0);
        } catch {
          return new Response("Retry later", { status: 500 });
        }
        return new Response("ok");
      },
    },
  },
});

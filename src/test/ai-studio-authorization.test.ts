import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAiAction } from "@/lib/ai-studio.server";

const { adminRpc, adminFrom } = vi.hoisted(() => ({ adminRpc: vi.fn(), adminFrom: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: adminRpc, from: adminFrom, storage: { from: vi.fn() } } }));

const orgA = "7f0f87ad-39b4-46f1-a476-83641f53818a";
function caller(opts: { platformAdmin?: boolean; member?: boolean; aal?: "aal1" | "aal2" }) {
  return {
    userId: "e4941d5d-5536-41f0-a4c5-df9e6ecff590", email: "u@example.com", emailConfirmed: true, assuranceLevel: opts.aal ?? "aal1",
    supabase: { rpc: vi.fn(async (name: string) => ({ data: name === "is_platform_admin" ? Boolean(opts.platformAdmin) : name === "is_org_member" ? Boolean(opts.member) : false, error: null })) },
  } as never;
}

describe("AI endpoint authorization and workspace isolation", () => {
  beforeEach(() => vi.clearAllMocks());
  it("normal clients cannot call Master Admin actions", async () => {
    for (const action of ["admin-adjust-credits", "admin-update-access", "admin-update-global", "admin-save-model", "admin-financials", "admin-save-references"] as const) {
      await expect(runAiAction(action, caller({ member: true }), { organizationId: orgA })).rejects.toMatchObject({ status: 403 });
    }
    expect(adminRpc).not.toHaveBeenCalled();
    expect(adminFrom).not.toHaveBeenCalled();
  });
  it("a Super Admin without authenticator verification cannot manage credits", async () => {
    await expect(runAiAction("admin-adjust-credits", caller({ platformAdmin: true, aal: "aal1" }), {})).rejects.toMatchObject({ status: 403 });
    expect(adminRpc).not.toHaveBeenCalled();
  });
  it("a user from another workspace cannot read this workspace's wallet, generations or media", async () => {
    for (const action of ["studio-state", "usage", "list-generations", "list-media"] as const) {
      await expect(runAiAction(action, caller({ member: false }), { organizationId: orgA })).rejects.toMatchObject({ status: 403 });
    }
    expect(adminFrom).not.toHaveBeenCalled();
  });
  it("a non-member cannot start a paid generation", async () => {
    await expect(runAiAction("generate", caller({ member: false }), { organizationId: orgA, modelId: orgA, prompt: "hello there", params: {}, idempotencyKey: orgA, confirmedCredits: 10 })).rejects.toMatchObject({ status: 403 });
    expect(adminRpc).not.toHaveBeenCalled();
  });
  it("a non-member cannot upload private video references", async () => {
    await expect(runAiAction("upload-reference-file", caller({ member: false }), { organizationId: orgA, modelId: orgA, videoMode: "reference-to-video", file: new File(["x"], "test.png", { type: "image/png" }) })).rejects.toMatchObject({ status: 403 });
    expect(adminFrom).not.toHaveBeenCalled();
  });
});

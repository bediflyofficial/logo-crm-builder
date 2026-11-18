import { beforeEach, describe, expect, it, vi } from "vitest";
import { runSecurityAction } from "@/lib/crm-security.server";
import type { RetentionRunResult } from "@/lib/crm-security-rules";

const { adminRpc } = vi.hoisted(() => ({ adminRpc: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: adminRpc, from: vi.fn() },
}));

const organizationA = "7f0f87ad-39b4-46f1-a476-83641f53818a";
const organizationB = "ce46e2e8-99db-48f5-b0fd-c2f1ca05345f";
const result: RetentionRunResult = {
  organizationId: organizationB,
  dryRun: true,
  legalHold: false,
  cutoffs: {
    deliveryHistory: "2025-11-18T00:00:00Z",
    conversionEvents: "2024-11-18T00:00:00Z",
    incomingMetaData: "2026-08-20T00:00:00Z",
  },
  candidates: { deliveryHistory: [], conversionEvents: [], incomingMetaData: [] },
  candidateCounts: { deliveryHistory: 0, conversionEvents: 0, incomingMetaData: 0 },
  deletedCounts: { deliveryHistory: 0, conversionEvents: 0, incomingMetaData: 0 },
  protected: ["consent_evidence", "audit_logs"],
};

function caller(
  platformAdmin: boolean,
  assuranceLevel: "aal1" | "aal2" = platformAdmin ? "aal2" : "aal1",
) {
  return {
    userId: "e4941d5d-5536-41f0-a4c5-df9e6ecff590",
    email: "admin@example.com",
    emailConfirmed: true,
    assuranceLevel,
    supabase: { rpc: vi.fn().mockResolvedValue({ data: platformAdmin, error: null }) },
  } as never;
}

describe("security endpoint authorization and tenant scope", () => {
  beforeEach(() => vi.clearAllMocks());

  it("blocks retention dry runs for an unauthorized administrator session", async () => {
    await expect(
      runSecurityAction("retention-dry-run", caller(false), { organizationId: organizationA }),
    ).rejects.toMatchObject({ status: 403 });
    expect(adminRpc).not.toHaveBeenCalled();
  });

  it("blocks recovery-code generation without the required verified session", async () => {
    await expect(
      runSecurityAction("generate-recovery-codes", caller(false), {}),
    ).rejects.toMatchObject({ status: 403 });
    expect(adminRpc).not.toHaveBeenCalled();
  });

  it("does not extend the initial-enrollment database grace path to new security APIs", async () => {
    const unenrolledAdmin = caller(true, "aal1");
    await expect(
      runSecurityAction("generate-recovery-codes", unenrolledAdmin, {}),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      runSecurityAction("retention-overview", unenrolledAdmin, {}),
    ).rejects.toMatchObject({ status: 403 });
    expect(adminRpc).not.toHaveBeenCalled();
  });

  it("passes only the requested workspace to the transactional retention function", async () => {
    adminRpc.mockResolvedValue({ data: result, error: null });
    const response = await runSecurityAction("retention-dry-run", caller(true), {
      organizationId: organizationB,
    });
    expect(response).toEqual(result);
    expect(adminRpc).toHaveBeenCalledWith("run_workspace_retention", {
      _organization_id: organizationB,
      _execute: false,
      _actor_id: "e4941d5d-5536-41f0-a4c5-df9e6ecff590",
    });
    expect(adminRpc).not.toHaveBeenCalledWith(
      "run_workspace_retention",
      expect.objectContaining({ _organization_id: organizationA }),
    );
  });

  it("returns only IDs, timestamps, counts, and protected-category names in a dry run", async () => {
    adminRpc.mockResolvedValue({ data: result, error: null });
    const response = (await runSecurityAction("retention-dry-run", caller(true), {
      organizationId: organizationB,
    })) as RetentionRunResult;
    expect(response.protected).toEqual(expect.arrayContaining(["consent_evidence", "audit_logs"]));
    expect(response.deletedCounts).toEqual({
      deliveryHistory: 0,
      conversionEvents: 0,
      incomingMetaData: 0,
    });
    expect(response.candidates).toEqual({
      deliveryHistory: [],
      conversionEvents: [],
      incomingMetaData: [],
    });
  });
});

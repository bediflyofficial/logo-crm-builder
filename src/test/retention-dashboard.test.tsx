import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RetentionDashboard } from "@/components/retention-dashboard";
import { callSecurityApi } from "@/lib/crm-security-client";
import type { RetentionRunResult } from "@/lib/crm-security-rules";

vi.mock("@/lib/crm-security-client", () => ({ callSecurityApi: vi.fn() }));
const securityMock = vi.mocked(callSecurityApi);
const organizationId = "4adcfdc8-2bc1-415a-99b5-03e88b4396b4";
const candidateId = "88888888-8888-4888-8888-888888888888";
const overview = {
  organizations: [{ id: organizationId, name: "Workspace A", status: "active" }],
  settings: [],
  runs: [],
};
const dryRun: RetentionRunResult = {
  organizationId,
  dryRun: true,
  legalHold: false,
  cutoffs: {
    deliveryHistory: "2025-10-18T00:00:00Z",
    conversionEvents: "2024-10-18T00:00:00Z",
    incomingMetaData: "2026-08-20T00:00:00Z",
  },
  candidates: {
    deliveryHistory: [],
    conversionEvents: [],
    incomingMetaData: [{ id: candidateId, timestamp: "2026-08-01T00:00:00Z" }],
  },
  candidateCounts: { deliveryHistory: 0, conversionEvents: 0, incomingMetaData: 1 },
  deletedCounts: { deliveryHistory: 0, conversionEvents: 0, incomingMetaData: 0 },
  protected: [
    "consent_evidence",
    "audit_logs",
    "active_conversion_events",
    "unprocessed_webhook_events",
  ],
};

describe("retention monitoring dashboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    securityMock.mockImplementation(async (action) => {
      if (action === "retention-overview") return overview;
      if (action === "retention-dry-run") return dryRun;
      return { saved: true };
    });
  });

  it("runs an exact workspace-scoped preview and displays only the qualifying record ID", async () => {
    render(<RetentionDashboard />);
    const preview = await screen.findByRole("button", { name: "Preview deletion" });
    await waitFor(() => expect(preview).toBeEnabled());
    fireEvent.click(preview);

    expect(await screen.findByText(candidateId)).toBeInTheDocument();
    expect(securityMock).toHaveBeenCalledWith("retention-dry-run", { organizationId });
    expect(securityMock).not.toHaveBeenCalledWith("retention-execute", expect.anything());
    expect(dryRun.deletedCounts).toEqual({
      deliveryHistory: 0,
      conversionEvents: 0,
      incomingMetaData: 0,
    });
  });

  it("requires the exact approval phrase before enabling automatic deletion", async () => {
    render(<RetentionDashboard />);
    const approve = await screen.findByRole("button", { name: "Approve automatic deletion" });
    await waitFor(() => expect(screen.getByLabelText("Retention approval phrase")).toBeEnabled());
    expect(approve).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Retention approval phrase"), {
      target: { value: "approve" },
    });
    expect(approve).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Retention approval phrase"), {
      target: { value: "DELETE EXPIRED RECORDS" },
    });
    expect(approve).toBeEnabled();
    fireEvent.click(approve);

    await waitFor(() =>
      expect(securityMock).toHaveBeenCalledWith("set-retention-automatic", {
        organizationId,
        enabled: true,
        approvalPhrase: "DELETE EXPIRED RECORDS",
      }),
    );
  });
});

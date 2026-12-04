import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SuperAdminMfaGate } from "@/components/super-admin-mfa";
import { callSecurityApi } from "@/lib/crm-security-client";

const { enroll, challengeAndVerify, listFactors } = vi.hoisted(() => ({
  enroll: vi.fn(),
  challengeAndVerify: vi.fn(),
  listFactors: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { mfa: { enroll, challengeAndVerify, listFactors } } },
}));
vi.mock("@/lib/crm-security-client", () => ({ callSecurityApi: vi.fn() }));
const securityMock = vi.mocked(callSecurityApi);

const recoveryCode = "BDY-AAAAA-AAAAA-AAAAA-AAAAA";

describe("Super Admin authenticator flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    enroll.mockResolvedValue({
      data: {
        id: "factor-new",
        totp: { qr_code: "<svg xmlns='http://www.w3.org/2000/svg'></svg>", secret: "TESTSECRET" },
      },
      error: null,
    });
    challengeAndVerify.mockResolvedValue({ data: {}, error: null });
    listFactors.mockResolvedValue({
      data: { totp: [{ id: "factor-existing", factor_type: "totp", status: "verified" }] },
      error: null,
    });
  });

  it("enrolls an authenticator, verifies it, and requires recovery-code confirmation", async () => {
    listFactors.mockResolvedValue({ data: { all: [], totp: [] }, error: null });
    securityMock.mockResolvedValue({ codes: [recoveryCode, "BDY-BBBBB-BBBBB-BBBBB-BBBBB"] });
    const onComplete = vi.fn();
    render(
      <SuperAdminMfaGate
        mode="enroll"
        email="admin@example.com"
        onComplete={onComplete}
        onSignOut={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Start authenticator setup" }));
    expect(await screen.findByAltText("Authenticator QR code for Bedifly CRM")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("6-digit authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify authenticator" }));

    expect(await screen.findByText(recoveryCode)).toBeInTheDocument();
    expect(enroll).toHaveBeenCalledWith({
      factorType: "totp",
      friendlyName: "Bedifly Super Admin",
    });
    expect(challengeAndVerify).toHaveBeenCalledWith({ factorId: "factor-new", code: "123456" });
    expect(securityMock).toHaveBeenCalledWith("generate-recovery-codes");
    expect(screen.getByRole("button", { name: "Finish security setup" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("I have stored these recovery codes securely."));
    fireEvent.click(screen.getByRole("button", { name: "Finish security setup" }));
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it("challenges a subsequent Super Admin sign-in without starting enrollment again", async () => {
    const onComplete = vi.fn();
    render(
      <SuperAdminMfaGate
        mode="challenge"
        email="admin@example.com"
        onComplete={onComplete}
        onSignOut={vi.fn()}
      />,
    );
    await waitFor(() => expect(listFactors).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText("6-digit authenticator code"), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify authenticator" }));

    await waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
    expect(challengeAndVerify).toHaveBeenCalledWith({
      factorId: "factor-existing",
      code: "654321",
    });
    expect(enroll).not.toHaveBeenCalled();
    expect(securityMock).not.toHaveBeenCalledWith("generate-recovery-codes");
  });

  it("uses a one-time recovery code to begin authenticator replacement", async () => {
    securityMock.mockResolvedValue({ recovered: true });
    const onComplete = vi.fn();
    render(
      <SuperAdminMfaGate
        mode="challenge"
        email="admin@example.com"
        onComplete={onComplete}
        onSignOut={vi.fn()}
      />,
    );
    await screen.findByLabelText("6-digit authenticator code");
    fireEvent.click(screen.getByRole("button", { name: "Use a recovery code" }));
    fireEvent.change(screen.getByLabelText("One-time recovery code"), {
      target: { value: recoveryCode.toLowerCase() },
    });
    fireEvent.click(screen.getByRole("button", { name: "Use recovery code" }));

    expect(
      await screen.findByRole("button", { name: "Set up a new authenticator" }),
    ).toBeInTheDocument();
    expect(securityMock).toHaveBeenCalledWith("recover-mfa", { code: recoveryCode.toLowerCase() });
    fireEvent.click(screen.getByRole("button", { name: "Set up a new authenticator" }));
    expect(onComplete).toHaveBeenCalledOnce();
    expect(challengeAndVerify).not.toHaveBeenCalled();
  });

  it("does not complete verification when the authenticator rejects the code", async () => {
    challengeAndVerify.mockResolvedValue({ data: null, error: new Error("Invalid TOTP") });
    const onComplete = vi.fn();
    render(
      <SuperAdminMfaGate
        mode="challenge"
        email="admin@example.com"
        onComplete={onComplete}
        onSignOut={vi.fn()}
      />,
    );
    await waitFor(() => expect(listFactors).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText("6-digit authenticator code"), {
      target: { value: "000000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify authenticator" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid TOTP");
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("resumes an unverified factor from all rather than creating a duplicate", async () => {
    listFactors.mockResolvedValue({ data: { all: [{ id: "unfinished", factor_type: "totp", status: "unverified", friendly_name: "Bedifly Super Admin" }], totp: [] }, error: null });
    securityMock.mockResolvedValue({ codes: [recoveryCode] });
    const onComplete = vi.fn();
    render(<SuperAdminMfaGate mode="enroll" email="admin@example.com" onComplete={onComplete} onSignOut={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText("6-digit authenticator code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify authenticator" }));
    expect(await screen.findByText(recoveryCode)).toBeInTheDocument();
    expect(challengeAndVerify).toHaveBeenCalledWith({ factorId: "unfinished", code: "123456" });
    expect(enroll).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("I have stored these recovery codes securely."));
    fireEvent.click(screen.getByRole("button", { name: "Finish security setup" }));
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it("uses a verified factor even when the parent requested enrollment", async () => {
    const onComplete = vi.fn();
    render(<SuperAdminMfaGate mode="enroll" email="admin@example.com" onComplete={onComplete} onSignOut={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText("6-digit authenticator code"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify authenticator" }));
    await waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
    expect(challengeAndVerify).toHaveBeenCalledWith({ factorId: "factor-existing", code: "654321" });
    expect(enroll).not.toHaveBeenCalled();
    expect(securityMock).not.toHaveBeenCalled();
  });

  it("rechecks factors before enrollment to avoid a concurrently created factor", async () => {
    listFactors.mockResolvedValueOnce({ data: { all: [], totp: [] }, error: null });
    render(<SuperAdminMfaGate mode="enroll" email="admin@example.com" onComplete={vi.fn()} onSignOut={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Start authenticator setup" }));
    expect(await screen.findByLabelText("6-digit authenticator code")).toBeInTheDocument();
    expect(enroll).not.toHaveBeenCalled();
  });
});

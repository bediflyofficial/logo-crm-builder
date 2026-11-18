import { describe, expect, it } from "vitest";
import {
  canPlatformAdminAccess,
  formatRecoveryCode,
  isValidRecoveryCode,
  normalizeRecoveryCode,
  resolveSuperAdminMfa,
  RETENTION_PERIODS,
  retentionExecuteInput,
} from "@/lib/crm-security-rules";

describe("Super Admin MFA session rules", () => {
  it("allows initial enrollment without locking out an administrator who has no verified factor", () => {
    const input = { isPlatformAdmin: true, currentLevel: "aal1" as const, verifiedFactorCount: 0 };
    expect(resolveSuperAdminMfa(input)).toBe("enroll");
    expect(
      canPlatformAdminAccess({
        hasPlatformRole: true,
        currentLevel: input.currentLevel,
        verifiedFactorCount: 0,
      }),
    ).toBe(true);
  });

  it("requires an authenticator challenge on every later AAL1 session after enrollment", () => {
    const input = { isPlatformAdmin: true, currentLevel: "aal1" as const, verifiedFactorCount: 1 };
    expect(resolveSuperAdminMfa(input)).toBe("challenge");
    expect(
      canPlatformAdminAccess({
        hasPlatformRole: true,
        currentLevel: input.currentLevel,
        verifiedFactorCount: 1,
      }),
    ).toBe(false);
  });

  it("allows an enrolled administrator only after the session reaches AAL2", () => {
    expect(
      resolveSuperAdminMfa({ isPlatformAdmin: true, currentLevel: "aal2", verifiedFactorCount: 1 }),
    ).toBe("ready");
    expect(
      canPlatformAdminAccess({
        hasPlatformRole: true,
        currentLevel: "aal2",
        verifiedFactorCount: 1,
      }),
    ).toBe(true);
  });

  it("requires enrollment when a recovered session no longer has a verified factor", () => {
    expect(
      resolveSuperAdminMfa({ isPlatformAdmin: true, currentLevel: "aal2", verifiedFactorCount: 0 }),
    ).toBe("enroll");
  });

  it("does not apply the Super Admin MFA gate to other workspace roles", () => {
    expect(
      resolveSuperAdminMfa({
        isPlatformAdmin: false,
        currentLevel: "aal1",
        verifiedFactorCount: 0,
      }),
    ).toBe("not_required");
  });

  it("rejects an AAL2 session that has no platform-administrator role", () => {
    expect(
      canPlatformAdminAccess({
        hasPlatformRole: false,
        currentLevel: "aal2",
        verifiedFactorCount: 1,
      }),
    ).toBe(false);
  });
});

describe("one-time recovery codes", () => {
  const code = "BDY-AAAAA-AAAAA-AAAAA-AAAAA";
  it("normalizes user input without changing the code contents", () => {
    expect(normalizeRecoveryCode(` ${code.toLowerCase()} `)).toBe("BDYAAAAAAAAAAAAAAAAAAAA");
    expect(formatRecoveryCode(code)).toBe(code);
    expect(isValidRecoveryCode(code)).toBe(true);
  });

  it("rejects missing, short, and malformed recovery codes", () => {
    expect(isValidRecoveryCode("")).toBe(false);
    expect(isValidRecoveryCode("BDY-AAAA")).toBe(false);
    expect(isValidRecoveryCode("ADMIN-AAAAA-AAAAA-AAAAA-AAAAA")).toBe(false);
  });
});

describe("retention approval and periods", () => {
  it("uses exactly 13 months, 25 months, and 90 days", () => {
    expect(RETENTION_PERIODS.deliveryHistory.months).toBe(13);
    expect(RETENTION_PERIODS.conversionEvents.months).toBe(25);
    expect(RETENTION_PERIODS.incomingMetaData.days).toBe(90);
  });

  it("requires the explicit deletion phrase for execution", () => {
    const input = { organizationId: "7f0f87ad-39b4-46f1-a476-83641f53818a", approvalPhrase: "yes" };
    expect(retentionExecuteInput.safeParse(input).success).toBe(false);
    expect(
      retentionExecuteInput.safeParse({ ...input, approvalPhrase: "DELETE EXPIRED RECORDS" })
        .success,
    ).toBe(true);
  });
});

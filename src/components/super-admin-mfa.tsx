import { useEffect, useState, type FormEvent } from "react";
import {
  Check,
  Copy,
  Download,
  KeyRound,
  LoaderCircle,
  LogOut,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { callSecurityApi } from "@/lib/crm-security-client";
import { formatRecoveryCode } from "@/lib/crm-security-rules";
import bediflyLogo from "@/assets/bedifly-logo-trim.png.asset.json";

type EnrollmentFactor = { id: string; qrCode: string; secret: string };

export function RecoveryCodePanel({
  codes,
  onConfirm,
}: {
  codes: string[];
  onConfirm?: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  async function copyCodes() {
    await navigator.clipboard.writeText(codes.map(formatRecoveryCode).join("\n"));
    toast.success("Recovery codes copied.");
  }
  function downloadCodes() {
    const text = `Bedifly CRM Super Admin recovery codes\n\nEach code works once. Store them securely.\n\n${codes.map(formatRecoveryCode).join("\n")}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "bedifly-recovery-codes.txt";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="space-y-4">
      <div className="rounded-md border border-accent bg-accent/40 p-3 text-xs leading-relaxed text-accent-foreground">
        Each code works once. Store them offline in a password manager or another secure place. They
        will not be shown again.
      </div>
      <ol
        className="grid gap-2 rounded-md border border-border bg-muted/40 p-4 font-mono text-xs sm:grid-cols-2"
        aria-label="Backup recovery codes"
      >
        {codes.map((code) => (
          <li key={code} className="select-all tracking-wide text-foreground">
            {formatRecoveryCode(code)}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => void copyCodes()}>
          <Copy className="size-4" /> Copy codes
        </Button>
        <Button type="button" variant="outline" onClick={downloadCodes}>
          <Download className="size-4" /> Download
        </Button>
      </div>
      {onConfirm && (
        <>
          <label className="flex items-start gap-2 text-xs leading-relaxed text-foreground">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />{" "}
            I have stored these recovery codes securely.
          </label>
          <Button className="w-full" disabled={!confirmed} onClick={onConfirm}>
            <Check className="size-4" /> Finish security setup
          </Button>
        </>
      )}
    </div>
  );
}

export function SuperAdminMfaGate({
  mode,
  email,
  onComplete,
  onSignOut,
}: {
  mode: "enroll" | "challenge";
  email: string;
  onComplete: () => void;
  onSignOut: () => void;
}) {
  const [screen, setScreen] = useState<"enroll" | "challenge" | "recover">(mode);
  const [factor, setFactor] = useState<EnrollmentFactor | null>(null);
  const [code, setCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recovered, setRecovered] = useState(false);
  const [verified, setVerified] = useState(false);
  const [checkingFactors, setCheckingFactors] = useState(true);
  const [authenticatorMode, setAuthenticatorMode] = useState(mode);

  async function findExistingFactor() {
    const { data, error: factorError } = await supabase.auth.mfa.listFactors();
    if (factorError) throw factorError;
    const factors = data.all ?? data.totp;
    return factors.find((item) => item.factor_type === "totp" && item.status === "verified")
      ?? factors.find((item) => item.factor_type === "totp" && item.status === "unverified" && item.friendly_name === "Bedifly Super Admin");
  }

  useEffect(() => {
    let alive = true;
    setCheckingFactors(true);
    void findExistingFactor().then((existing) => {
      if (!alive) return;
      setScreen(existing?.status === "verified" ? "challenge" : "enroll");
      setAuthenticatorMode(existing?.status === "verified" ? "challenge" : "enroll");
      setFactor(existing ? { id: existing.id, qrCode: "", secret: "" } : null);
    }).catch((cause) => {
      if (alive) setError(cause instanceof Error ? cause.message : "Authenticator status could not be checked. Sign in again.");
    }).finally(() => { if (alive) setCheckingFactors(false); });
    return () => {
      alive = false;
    };
  }, [mode]);

  async function startEnrollment() {
    setBusy(true);
    setError("");
    try {
      const existing = await findExistingFactor();
      if (existing) {
        setScreen(existing.status === "verified" ? "challenge" : "enroll");
        setAuthenticatorMode(existing.status === "verified" ? "challenge" : "enroll");
        setFactor({ id: existing.id, qrCode: "", secret: "" });
        return;
      }
      const { data, error: enrollError } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "Bedifly Super Admin",
      });
      if (enrollError) throw enrollError;
      setFactor({ id: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret });
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Authenticator setup could not be started.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function generateCodes() {
    const result = await callSecurityApi<{ codes: string[] }>("generate-recovery-codes");
    setRecoveryCodes(result.codes);
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (!factor || !/^\d{6}$/.test(code)) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({
        factorId: factor.id,
        code,
      });
      if (verifyError) throw verifyError;
      if (screen === "enroll") {
        setVerified(true);
        await generateCodes();
      } else onComplete();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "The authenticator code could not be verified.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function recover(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await callSecurityApi("recover-mfa", { code: recoveryCode });
      setRecovered(true);
      setRecoveryCode("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Recovery could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-10">
      <section className="crm-card w-full max-w-[540px] p-6 sm:p-8">
        <div className="flex items-center justify-between gap-4">
          <img
            src={bediflyLogo.url}
            alt="Bedifly"
            className="h-10 max-w-[140px] object-contain object-left"
          />
          <span className="rounded-sm bg-accent px-2 py-1 text-[10px] font-medium text-accent-foreground">
            SUPER ADMIN
          </span>
        </div>
        <div className="mt-7 grid size-11 place-items-center rounded-md bg-primary/10 text-primary">
          {screen === "recover" ? (
            <KeyRound className="size-5" />
          ) : screen === "enroll" ? (
            <Smartphone className="size-5" />
          ) : (
            <ShieldCheck className="size-5" />
          )}
        </div>
        <h1 className="mt-5 text-2xl font-semibold text-foreground">
          {recoveryCodes.length
            ? "Save your recovery codes"
            : screen === "recover"
              ? "Recover authenticator access"
              : screen === "enroll"
                ? "Secure your administrator account"
                : "Verify it’s you"}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {recoveryCodes.length
            ? "Your authenticator is verified. Save these one-time codes before entering the CRM."
            : screen === "recover"
              ? "A valid recovery code removes the lost authenticator. You will then enroll a new one before workspace access resumes."
              : screen === "enroll"
                ? "Authenticator-app verification is required for Super Admin. Your current sign-in remains open while you complete setup."
                : `Enter the current 6-digit code for ${email}.`}
        </p>

        {checkingFactors ? (
          <p role="status" className="mt-6 text-sm text-muted-foreground">Checking your existing authenticator…</p>
        ) : recoveryCodes.length > 0 ? (
          <div className="mt-6">
            <RecoveryCodePanel codes={recoveryCodes} onConfirm={onComplete} />
          </div>
        ) : screen === "recover" ? (
          recovered ? (
            <div className="mt-6 space-y-4">
              <p className="rounded-md border border-border bg-muted/40 p-3 text-sm text-foreground">
                The old authenticator was removed. Set up a new authenticator and new recovery codes
                now.
              </p>
              <Button className="w-full" onClick={onComplete}>
                Set up a new authenticator
              </Button>
            </div>
          ) : (
            <form onSubmit={recover} className="mt-6 space-y-4">
              <div className="grid gap-1.5">
                <Label htmlFor="recovery-code">One-time recovery code</Label>
                <Input
                  id="recovery-code"
                  autoComplete="one-time-code"
                  value={recoveryCode}
                  onChange={(event) => setRecoveryCode(event.target.value)}
                  placeholder="BDY-XXXXX-XXXXX-XXXXX-XXXXX"
                  required
                />
              </div>
              {error && (
                <p
                  role="alert"
                  className="rounded-md border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive"
                >
                  {error}
                </p>
              )}
              <Button className="w-full" disabled={busy}>
                {busy && <LoaderCircle className="size-4 animate-spin" />}Use recovery code
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                onClick={() => {
                  setScreen(authenticatorMode);
                  setError("");
                }}
              >
                Back to authenticator verification
              </Button>
            </form>
          )
        ) : screen === "enroll" && !factor ? (
          <div className="mt-6 space-y-4">
            <ol className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <li>1. Open your authenticator app, such as Google Authenticator or 1Password.</li>
              <li>2. Scan the Bedifly QR code and verify the 6-digit code.</li>
              <li>3. Save the backup recovery codes shown after verification.</li>
            </ol>
            {error && (
              <p
                role="alert"
                className="rounded-md border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive"
              >
                {error}
              </p>
            )}
            <Button className="w-full" onClick={() => void startEnrollment()} disabled={busy}>
              {busy && <LoaderCircle className="size-4 animate-spin" />}Start authenticator setup
            </Button>
          </div>
        ) : (
          <form onSubmit={verify} className="mt-6 space-y-4">
            {screen === "enroll" && factor && !factor.qrCode && (
              <p className="text-sm text-muted-foreground">Your previous setup is unfinished. Enter the code from your existing Bedifly Super Admin authenticator entry to finish enrollment.</p>
            )}
            {screen === "enroll" && factor?.qrCode && (
              <div className="grid gap-4 rounded-md border border-border p-4 sm:grid-cols-[160px_1fr]">
                <img
                  className="mx-auto size-40 bg-card p-2"
                  src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(factor.qrCode)}`}
                  alt="Authenticator QR code for Bedifly CRM"
                />
                <div className="min-w-0 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">Scan with your authenticator app</p>
                  <p className="mt-2">If scanning is unavailable, enter this setup key manually:</p>
                  <code className="mt-2 block select-all break-all rounded bg-muted p-2 text-foreground">
                    {factor.secret}
                  </code>
                </div>
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="mfa-code">6-digit authenticator code</Label>
              <Input
                id="mfa-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
                placeholder="123456"
                required
              />
            </div>
            {error && (
              <p
                role="alert"
                className="rounded-md border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive"
              >
                {error}
              </p>
            )}
            {!verified && (
              <Button className="w-full" disabled={busy || !factor}>
                {busy && <LoaderCircle className="size-4 animate-spin" />}Verify authenticator
              </Button>
            )}
            {screen === "enroll" && verified && recoveryCodes.length === 0 && (
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  setError("");
                  void generateCodes()
                    .catch((cause) =>
                      setError(
                        cause instanceof Error
                          ? cause.message
                          : "Recovery codes could not be generated.",
                      ),
                    )
                    .finally(() => setBusy(false));
                }}
              >
                Generate recovery codes
              </Button>
            )}
          </form>
        )}

        {!recoveryCodes.length && !recovered && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <Button
              type="button"
              variant="link"
              disabled={checkingFactors || busy}
              className="text-xs font-medium text-primary hover:underline"
              onClick={() => {
                setScreen(screen === "recover" ? authenticatorMode : "recover");
                setError("");
              }}
            >
              Use a recovery code
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onSignOut}>
              <LogOut className="size-4" /> Sign out
            </Button>
          </div>
        )}
      </section>
    </main>
  );
}

export function SuperAdminSecurityPanel() {
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  async function regenerate() {
    setBusy(true);
    try {
      const result = await callSecurityApi<{ codes: string[] }>("generate-recovery-codes");
      setCodes(result.codes);
      toast.success("New recovery codes generated. Previous unused codes no longer work.");
    } catch (cause) {
      toast.error(
        cause instanceof Error ? cause.message : "Recovery codes could not be generated.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="crm-card p-5 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <ShieldCheck className="size-4 text-primary" /> Super Admin authentication
          </h2>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
            Your authenticator is verified for this session. New Super Admin sessions require a
            fresh 6-digit code.
          </p>
        </div>
        <Button variant="outline" disabled={busy} onClick={() => void regenerate()}>
          {busy && <LoaderCircle className="size-4 animate-spin" />}Generate new recovery codes
        </Button>
      </div>
      {codes.length > 0 && (
        <div className="mt-5 border-t border-border pt-5">
          <RecoveryCodePanel codes={codes} />
        </div>
      )}
    </section>
  );
}

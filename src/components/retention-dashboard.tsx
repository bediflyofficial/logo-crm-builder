import { useEffect, useMemo, useState } from "react";
import {
  Archive,
  CalendarClock,
  Eye,
  FileCheck2,
  LoaderCircle,
  LockKeyhole,
  Play,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { callSecurityApi } from "@/lib/crm-security-client";
import {
  RETENTION_APPROVAL_PHRASE,
  RETENTION_PERIODS,
  type RetentionCategory,
  type RetentionRunResult,
} from "@/lib/crm-security-rules";

type Workspace = { id: string; name: string; status: string };
type RetentionSetting = {
  organization_id: string;
  automatic_deletion_enabled: boolean;
  approved_by: string | null;
  approved_at: string | null;
  legal_hold: boolean;
  legal_hold_reason: string | null;
  updated_by: string | null;
  updated_at: string;
};
type RetentionRun = {
  id: string;
  organization_id: string;
  actor_id: string | null;
  mode: "dry_run" | "execute";
  candidate_counts: Record<string, number>;
  deleted_counts: Record<string, number>;
  created_at: string;
};
type Overview = { organizations: Workspace[]; settings: RetentionSetting[]; runs: RetentionRun[] };

const categories = Object.keys(RETENTION_PERIODS) as RetentionCategory[];

export function RetentionDashboard() {
  const [overview, setOverview] = useState<Overview>({ organizations: [], settings: [], runs: [] });
  const [organizationId, setOrganizationId] = useState("");
  const [report, setReport] = useState<RetentionRunResult | null>(null);
  const [approvalPhrase, setApprovalPhrase] = useState("");
  const [holdReason, setHoldReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");

  async function load() {
    setLoading(true);
    try {
      const result = await callSecurityApi<Overview>("retention-overview");
      setOverview(result);
      setOrganizationId((current) => current || result.organizations[0]?.id || "");
    } catch (cause) {
      toast.error(
        cause instanceof Error ? cause.message : "Retention monitoring could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  const setting = overview.settings.find((item) => item.organization_id === organizationId);
  const workspace = overview.organizations.find((item) => item.id === organizationId);
  const runs = useMemo(
    () => overview.runs.filter((run) => run.organization_id === organizationId).slice(0, 10),
    [overview.runs, organizationId],
  );

  async function saveAutomatic(enabled: boolean) {
    setBusy("automatic");
    try {
      await callSecurityApi("set-retention-automatic", { organizationId, enabled, approvalPhrase });
      toast.success(
        enabled
          ? "Automatic deletion approved for this workspace."
          : "Automatic deletion disabled.",
      );
      setApprovalPhrase("");
      setReport(null);
      await load();
    } catch (cause) {
      toast.error(
        cause instanceof Error ? cause.message : "Retention approval could not be saved.",
      );
    } finally {
      setBusy("");
    }
  }

  async function saveHold(hold: boolean) {
    setBusy("hold");
    try {
      await callSecurityApi("set-retention-hold", { organizationId, hold, reason: holdReason });
      toast.success(
        hold
          ? "Legal hold enabled. Automatic deletion approval was cleared."
          : "Legal hold removed. Deletion remains disabled until re-approved.",
      );
      setHoldReason("");
      setReport(null);
      await load();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "The legal hold could not be saved.");
    } finally {
      setBusy("");
    }
  }

  async function dryRun() {
    setBusy("dry-run");
    try {
      const result = await callSecurityApi<RetentionRunResult>("retention-dry-run", {
        organizationId,
      });
      setReport(result);
      await load();
      toast.success("Dry run complete. No records were deleted.");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "The dry run could not be completed.");
    } finally {
      setBusy("");
    }
  }

  async function execute() {
    setBusy("execute");
    try {
      const result = await callSecurityApi<RetentionRunResult>("retention-execute", {
        organizationId,
        approvalPhrase,
      });
      setReport(result);
      setApprovalPhrase("");
      await load();
      toast.success("Approved retention deletion completed and logged.");
    } catch (cause) {
      toast.error(
        cause instanceof Error ? cause.message : "Retention deletion could not be completed.",
      );
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="crm-card p-5 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Archive className="size-4 text-primary" /> Data retention
          </h2>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted-foreground">
            Preview exact record IDs, preserve legal evidence, and explicitly approve
            workspace-scoped automatic deletion.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          {loading && <LoaderCircle className="size-4 animate-spin" />}Refresh status
        </Button>
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {[
          { label: "Delivery history", value: "13 months", icon: CalendarClock },
          { label: "Conversion events", value: "25 months", icon: CalendarClock },
          { label: "Incoming Meta data", value: "90 days", icon: CalendarClock },
          { label: "Consent evidence", value: "Legal evidence", icon: FileCheck2 },
          { label: "Audit logs", value: "Never auto-delete", icon: LockKeyhole },
        ].map(({ label, value, icon: Icon }) => (
          <div key={label} className="rounded-md border border-border bg-muted/25 p-3">
            <Icon className="size-4 text-primary" />
            <p className="mt-3 text-[11px] text-muted-foreground">{label}</p>
            <p className="mt-1 text-xs font-semibold text-foreground">{value}</p>
          </div>
        ))}
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(280px,0.8fr)]">
        <div className="space-y-5 rounded-md border border-border p-4">
          <div className="grid gap-1.5">
            <Label htmlFor="retention-workspace">Client workspace</Label>
            <select
              id="retention-workspace"
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
              value={organizationId}
              onChange={(event) => {
                setOrganizationId(event.target.value);
                setReport(null);
                setApprovalPhrase("");
              }}
            >
              <option value="" disabled>
                Select a workspace
              </option>
              {overview.organizations.map((organization) => (
                <option key={organization.id} value={organization.id}>
                  {organization.name} · {organization.status}
                </option>
              ))}
            </select>
          </div>
          {workspace && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-md bg-muted/35 p-3">
                <p className="text-[11px] text-muted-foreground">Automatic deletion</p>
                <p className="mt-1 text-sm font-medium text-foreground">
                  {setting?.automatic_deletion_enabled ? "Approved" : "Disabled"}
                </p>
              </div>
              <div className="rounded-md bg-muted/35 p-3">
                <p className="text-[11px] text-muted-foreground">Legal hold</p>
                <p className="mt-1 text-sm font-medium text-foreground">
                  {setting?.legal_hold ? "Active — all deletion paused" : "None"}
                </p>
              </div>
            </div>
          )}

          <div className="space-y-3 border-t border-border pt-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="automatic-retention">Automatic deletion approval</Label>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  Only approved, non-held workspaces enter scheduled deletion. Approval is off by
                  default.
                </p>
              </div>
              <Switch
                id="automatic-retention"
                aria-label="Automatic deletion approval"
                checked={setting?.automatic_deletion_enabled ?? false}
                disabled={!organizationId || Boolean(setting?.legal_hold) || busy === "automatic"}
                onCheckedChange={(checked) => {
                  if (checked && approvalPhrase !== RETENTION_APPROVAL_PHRASE) {
                    toast.error(`Type ${RETENTION_APPROVAL_PHRASE} first.`);
                    return;
                  }
                  void saveAutomatic(checked);
                }}
              />
            </div>
            {!setting?.automatic_deletion_enabled && (
              <>
                <Input
                  aria-label="Retention approval phrase"
                  value={approvalPhrase}
                  onChange={(event) => setApprovalPhrase(event.target.value)}
                  placeholder={RETENTION_APPROVAL_PHRASE}
                  disabled={!organizationId || Boolean(setting?.legal_hold)}
                />
                <Button
                  variant="outline"
                  disabled={
                    !organizationId ||
                    approvalPhrase !== RETENTION_APPROVAL_PHRASE ||
                    Boolean(setting?.legal_hold) ||
                    busy === "automatic"
                  }
                  onClick={() => void saveAutomatic(true)}
                >
                  {busy === "automatic" && <LoaderCircle className="size-4 animate-spin" />}Approve
                  automatic deletion
                </Button>
              </>
            )}
          </div>

          <div className="space-y-3 border-t border-border pt-4">
            <div>
              <Label htmlFor="legal-hold-reason">Legal hold reason</Label>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Enabling a hold clears deletion approval and protects every retention category in
                this workspace.
              </p>
            </div>
            <Input
              id="legal-hold-reason"
              value={holdReason}
              onChange={(event) => setHoldReason(event.target.value)}
              maxLength={500}
              placeholder={setting?.legal_hold_reason || "Reason for record preservation"}
              disabled={!organizationId || Boolean(setting?.legal_hold)}
            />
            {setting?.legal_hold ? (
              <Button
                variant="outline"
                disabled={busy === "hold"}
                onClick={() => void saveHold(false)}
              >
                Remove legal hold
              </Button>
            ) : (
              <Button
                variant="outline"
                disabled={!organizationId || holdReason.trim().length < 3 || busy === "hold"}
                onClick={() => void saveHold(true)}
              >
                <ShieldAlert className="size-4" />
                Enable legal hold
              </Button>
            )}
          </div>

          <div className="space-y-3 border-t border-border pt-4">
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!organizationId || busy === "dry-run"}
                onClick={() => void dryRun()}
              >
                {busy === "dry-run" ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <Eye className="size-4" />
                )}
                Preview deletion
              </Button>
              <Button
                variant="destructive"
                disabled={
                  !setting?.automatic_deletion_enabled ||
                  !report?.dryRun ||
                  approvalPhrase !== RETENTION_APPROVAL_PHRASE ||
                  busy === "execute"
                }
                onClick={() => void execute()}
              >
                {busy === "execute" ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <Trash2 className="size-4" />
                )}
                Delete qualifying records
              </Button>
            </div>
            {setting?.automatic_deletion_enabled && (
              <Input
                aria-label="Deletion confirmation phrase"
                value={approvalPhrase}
                onChange={(event) => setApprovalPhrase(event.target.value)}
                placeholder={`Type ${RETENTION_APPROVAL_PHRASE} after preview`}
              />
            )}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Run a preview first. Active conversion work, unprocessed incoming data, consent
              evidence, audit logs, and legal-hold workspaces are excluded.
            </p>
          </div>
        </div>

        <div className="rounded-md border border-border p-4">
          <h3 className="text-xs font-semibold text-foreground">Recent workspace runs</h3>
          <div className="mt-3 space-y-3">
            {runs.length ? (
              runs.map((run) => (
                <div key={run.id} className="border-b border-border pb-3 text-[11px] last:border-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium capitalize text-foreground">
                      {run.mode.replace("_", " ")}
                    </span>
                    <time className="text-muted-foreground">
                      {new Date(run.created_at).toLocaleString()}
                    </time>
                  </div>
                  <p className="mt-1 text-muted-foreground">
                    Candidates{" "}
                    {Object.values(run.candidate_counts).reduce((sum, count) => sum + count, 0)} ·
                    Deleted{" "}
                    {Object.values(run.deleted_counts).reduce((sum, count) => sum + count, 0)}
                  </p>
                </div>
              ))
            ) : (
              <p className="text-xs leading-relaxed text-muted-foreground">
                No retention runs for this workspace yet.
              </p>
            )}
          </div>
        </div>
      </div>

      {report && (
        <div className="mt-6 rounded-md border border-border">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/25 p-4">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                {report.dryRun ? (
                  <Eye className="size-4 text-primary" />
                ) : (
                  <Play className="size-4 text-primary" />
                )}
                {report.dryRun ? "Dry-run result — nothing deleted" : "Deletion result"}
              </h3>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Only opaque record IDs and timestamps are shown; customer data is never included.
              </p>
            </div>
            <span className="text-xs text-muted-foreground">
              {Object.values(report.candidateCounts).reduce((sum, count) => sum + count, 0)}{" "}
              qualifying records
            </span>
          </div>
          <div className="grid gap-4 p-4 xl:grid-cols-3">
            {categories.map((category) => {
              const records = report.candidates[category];
              const count = report.candidateCounts[category];
              return (
                <section key={category}>
                  <h4 className="text-xs font-semibold text-foreground">
                    {RETENTION_PERIODS[category].label}
                  </h4>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {count} qualifying · {report.deletedCounts[category]} deleted
                  </p>
                  <div className="mt-3 max-h-64 overflow-y-auto rounded-md border border-border">
                    {records.length ? (
                      records.map((record) => (
                        <div
                          key={record.id}
                          className="border-b border-border px-3 py-2 font-mono text-[10px] last:border-0"
                        >
                          <p className="break-all text-foreground">{record.id}</p>
                          <time className="mt-1 block text-muted-foreground">
                            {new Date(record.timestamp).toLocaleString()}
                          </time>
                        </div>
                      ))
                    ) : (
                      <p className="p-4 text-center text-[11px] text-muted-foreground">
                        No qualifying records.
                      </p>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
          {report.legalHold && (
            <p className="border-t border-border p-4 text-xs text-muted-foreground">
              A legal hold is active, so no records qualify for deletion.
            </p>
          )}
        </div>
      )}
      {!loading && !overview.organizations.length && (
        <p className="mt-5 rounded-md bg-muted/35 p-4 text-xs text-muted-foreground">
          No client workspaces are available for retention monitoring.
        </p>
      )}
      <div className="sr-only" aria-live="polite">
        {busy ? `${busy} in progress` : ""}
      </div>
    </section>
  );
}

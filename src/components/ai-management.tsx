import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, LoaderCircle, Plus, RefreshCw, ShieldAlert, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { callAiApi } from "@/lib/ai-studio-client";
import type { Database } from "@/integrations/supabase/types";
import { AiReferenceSettings } from "@/components/ai-reference-settings";

type T = Database["public"]["Tables"];
type Settings = T["ai_global_settings"]["Row"];
type Plan = T["ai_plans"]["Row"];
type Model = T["ai_models"]["Row"];
type Client = { id: string; name: string; owner: string; planId: string | null; planName: string | null; subscriptionStatus: string; subscriptionStart: string | null; subscriptionEnd: string | null; accessStatus: string; walletStatus: string; membersCanGenerate: boolean; dailyCreditLimit: number | null; monthlyCreditLimit: number | null; creditExpiryDays: number | null; rolloverPolicy: string | null; consumptionPriority: string[]; totalCredits: number; remainingCredits: number; usedCredits: number; providerCostUsd: number };
type Overview = { provider: string; configured: boolean; webhookConfigured: boolean; settings: Settings; totals: { requests: number; completed: number; failed: number; inFlight: number; estimatedCostUsd: number; actualCostUsd: number | null }; openAlerts: number };

const n = (v: number | null | undefined) => (v ?? 0).toLocaleString("en-US");
const usd = (v: number | null | undefined) => `$${(v ?? 0).toFixed(2)}`;
const date = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString() : "—");
const errText = (e: unknown) => (e instanceof Error ? e.message : "Action failed.");
const sel = "h-9 rounded-md border border-input bg-background px-2 text-sm";
const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));
function askReason(label: string): string | null { const r = window.prompt(`Reason for: ${label}`)?.trim(); if (!r || r.length < 3) { if (r !== undefined) toast.error("A reason of at least 3 characters is required."); return null; } return r; }
function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) { return <div className="crm-card p-4"><p className="text-xs text-muted-foreground">{label}</p><p className="text-lg font-semibold">{value}</p>{hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}</div>; }
function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="block text-sm"><span className="text-xs font-medium text-muted-foreground">{label}</span><div className="mt-1">{children}</div></label>; }

export function AiManagement() {
  return <div className="space-y-5">
    <header><p className="text-xs font-semibold tracking-[0.14em] text-primary">MASTER ADMIN</p><h1 className="text-2xl font-semibold">AI Management</h1><p className="text-sm text-muted-foreground">Central Higgsfield AI connection, client access, plans, credits, pricing and spending.</p></header>
    <Tabs defaultValue="overview">
      <TabsList className="flex h-auto flex-wrap justify-start">
        {[["overview", "Overview"], ["provider", "Provider settings"], ["clients", "Client AI access"], ["plans", "Subscription plans"], ["credits", "Credit management"], ["models", "Model management"], ["pricing", "Credit pricing"], ["generations", "Generation history"], ["financials", "Financial overview"], ["limits", "Spending limits"], ["audit", "Audit logs"]].map(([v, l]) => <TabsTrigger key={v} value={v!}>{l}</TabsTrigger>)}
      </TabsList>
      <TabsContent value="overview"><OverviewTab /></TabsContent>
      <TabsContent value="provider"><ProviderTab /></TabsContent>
      <TabsContent value="clients"><ClientsTab /></TabsContent>
      <TabsContent value="plans"><PlansTab /></TabsContent>
      <TabsContent value="credits"><CreditsTab /></TabsContent>
      <TabsContent value="models"><ModelsTab mode="catalogue" /></TabsContent>
      <TabsContent value="pricing"><ModelsTab mode="pricing" /></TabsContent>
      <TabsContent value="generations"><GenerationsTab /></TabsContent>
      <TabsContent value="financials"><FinancialsTab /></TabsContent>
      <TabsContent value="limits"><LimitsTab /></TabsContent>
      <TabsContent value="audit"><AuditTab /></TabsContent>
    </Tabs>
  </div>;
}

function useOverview() { return useQuery({ queryKey: ["ai-admin-overview"], queryFn: () => callAiApi<Overview>("admin-overview"), retry: false }); }
function useClients() { return useQuery({ queryKey: ["ai-admin-clients"], queryFn: () => callAiApi<{ clients: Client[] }>("admin-clients"), retry: false }); }
function usePlans() { return useQuery({ queryKey: ["ai-admin-plans"], queryFn: () => callAiApi<{ plans: Plan[] }>("admin-plans"), retry: false }); }
function useModels() { return useQuery({ queryKey: ["ai-admin-models"], queryFn: () => callAiApi<{ models: Model[] }>("admin-models"), retry: false }); }
function Loading({ q }: { q: { isPending: boolean; error: Error | null } }) { if (q.error) return <p role="alert" className="mt-4 text-sm text-destructive">{q.error.message}</p>; return q.isPending ? <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />Loading</p> : null; }

function OverviewTab() {
  const qc = useQueryClient();
  const q = useOverview();
  const alerts = useQuery({ queryKey: ["ai-admin-alerts"], queryFn: () => callAiApi<{ alerts: T["ai_alerts"]["Row"][] }>("admin-alerts"), retry: false });
  if (!q.data) return <Loading q={q} />;
  const d = q.data;
  async function ack(id: string) { await callAiApi("admin-ack-alert", { alertId: id }).catch((e) => toast.error(errText(e))); void qc.invalidateQueries({ queryKey: ["ai-admin-alerts"] }); void qc.invalidateQueries({ queryKey: ["ai-admin-overview"] }); }
  async function sync() { try { const r = await callAiApi<{ checked: number }>("admin-sync-pending"); toast.success(`${r.checked} pending generations re-checked.`); void qc.invalidateQueries(); } catch (e) { toast.error(errText(e)); } }
  return <div className="mt-4 space-y-4">
    <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6"><Stat label="Integration" value={d.settings.emergency_stop ? "Emergency stop" : d.settings.integration_enabled ? "Enabled" : "Disabled"} /><Stat label="API key" value={d.configured ? "Configured" : "Missing"} /><Stat label="Total requests" value={n(d.totals.requests)} /><Stat label="Completed" value={n(d.totals.completed)} /><Stat label="Failed" value={n(d.totals.failed)} /><Stat label="Estimated provider cost" value={usd(d.totals.estimatedCostUsd)} hint="Estimate from Higgsfield's cost API" /></div>
    <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => void sync()}><RefreshCw className="size-4" />Re-check running generations ({n(d.totals.inFlight)})</Button></div>
    <section className="crm-card p-4"><h3 className="mb-2 font-semibold">Alerts</h3>{!alerts.data?.alerts.length ? <p className="text-sm text-muted-foreground">No alerts.</p> : <ul className="divide-y divide-border">{alerts.data.alerts.map((a) => <li key={a.id} className="flex items-start justify-between gap-3 py-2 text-sm"><span className="flex gap-2">{a.severity === "critical" ? <ShieldAlert className="size-4 shrink-0 text-destructive" /> : <AlertTriangle className="size-4 shrink-0" />}<span>{a.message}<span className="block text-xs text-muted-foreground">{new Date(a.created_at).toLocaleString()}</span></span></span>{a.acknowledged_at ? <span className="text-xs text-muted-foreground">Acknowledged</span> : <Button size="sm" variant="outline" onClick={() => void ack(a.id)}>Acknowledge</Button>}</li>)}</ul>}</section>
  </div>;
}

function GlobalForm({ keys }: { keys: "provider" | "limits" }) {
  const qc = useQueryClient();
  const q = useOverview();
  const [draft, setDraft] = useState<Partial<Settings>>({});
  const [busy, setBusy] = useState(false);
  if (!q.data) return <Loading q={q} />;
  const s = { ...q.data.settings, ...draft };
  const set = (k: keyof Settings, v: unknown) => setDraft((d) => ({ ...d, [k]: v }));
  async function save(overrides: Partial<Settings> = {}, label = "Update AI settings") {
    const reason = askReason(label); if (!reason) return;
    const v = { ...s, ...overrides };
    setBusy(true);
    try {
      await callAiApi("admin-update-global", { integrationEnabled: v.integration_enabled, emergencyStop: v.emergency_stop, maintenanceMessage: v.maintenance_message, monthlyBudgetUsd: v.monthly_budget_usd == null ? null : Number(v.monthly_budget_usd), dailyBudgetUsd: v.daily_budget_usd == null ? null : Number(v.daily_budget_usd), maxConcurrentJobs: Number(v.max_concurrent_jobs), maxRequestsPerUserHour: Number(v.max_requests_per_user_hour), maxRequestsPerWorkspaceHour: Number(v.max_requests_per_workspace_hour), maxImageGenerationsDaily: v.max_image_generations_daily == null ? null : Number(v.max_image_generations_daily), maxVideoGenerationsDaily: v.max_video_generations_daily == null ? null : Number(v.max_video_generations_daily), creditsPerUsd: v.credits_per_usd == null ? null : Number(v.credits_per_usd), refundFailedGenerations: v.refund_failed_generations, reason });
      toast.success("Settings saved."); setDraft({}); void qc.invalidateQueries({ queryKey: ["ai-admin-overview"] });
    } catch (e) { toast.error(errText(e)); } finally { setBusy(false); }
  }
  async function verify() { setBusy(true); try { const r = await callAiApi<{ ok: boolean; message: string }>("admin-verify-provider"); (r.ok ? toast.success : toast.error)(r.message); void qc.invalidateQueries({ queryKey: ["ai-admin-overview"] }); } catch (e) { toast.error(errText(e)); } finally { setBusy(false); } }
  const numInput = (k: keyof Settings, label: string) => <Field label={label}><Input type="number" min={0} value={s[k] == null ? "" : String(s[k])} onChange={(e) => set(k, numOrNull(e.target.value))} /></Field>;
  if (keys === "provider") return <div className="mt-4 space-y-4">
    <section className="crm-card space-y-3 p-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><Stat label="Provider" value="Higgsfield AI" /><Stat label="API key (HIGGSFIELD_API_KEY)" value={q.data.configured ? "Configured" : "Missing"} hint="Value is never shown" /><Stat label="Last verification" value={s.last_verification_status === "ok" ? "Passed" : s.last_verification_status === "failed" ? "Failed" : "Not run"} hint={date(s.last_verified_at)} /><Stat label="Completion webhook" value={q.data.webhookConfigured ? "Configured" : "Polling only"} hint="Optional HIGGSFIELD_WEBHOOK_SECRET" /></div>
      {s.last_verification_error && <p role="alert" className="text-sm text-destructive">Last error: {s.last_verification_error}</p>}
      <p className="text-sm text-muted-foreground">To add or rotate the key, update the <code>HIGGSFIELD_API_KEY</code> secret (format <code>KEY_ID:KEY_SECRET</code>) in Project Settings → Secrets, then verify here.</p>
      <div className="flex flex-wrap gap-2"><Button onClick={() => void verify()} disabled={busy}><CheckCircle2 className="size-4" />Verify API connection</Button></div>
    </section>
    <section className="crm-card space-y-3 p-5">
      <label className="flex items-center justify-between gap-3"><span><span className="font-medium">Higgsfield integration enabled</span><span className="block text-sm text-muted-foreground">New generations are only accepted while enabled and a valid key is configured.</span></span><Switch checked={s.integration_enabled} disabled={busy} onCheckedChange={(v) => void save({ integration_enabled: v }, v ? "Enable integration" : "Disable integration")} /></label>
      <label className="flex items-center justify-between gap-3 border-t border-border pt-3"><span><span className="font-medium text-destructive">Disable Higgsfield AI for all clients</span><span className="block text-sm text-muted-foreground">Emergency stop: blocks every new generation; history and media stay available.</span></span><Switch checked={s.emergency_stop} disabled={busy} onCheckedChange={(v) => void save({ emergency_stop: v }, v ? "Emergency stop" : "Restore service")} /></label>
      <Field label="Maintenance message shown to clients"><Textarea value={s.maintenance_message} maxLength={300} onChange={(e) => set("maintenance_message", e.target.value)} /></Field>
      <label className="flex items-center justify-between gap-3"><span className="text-sm">Refund credits when a generation fails or is rejected (Higgsfield does not charge these)</span><Switch checked={s.refund_failed_generations} onCheckedChange={(v) => set("refund_failed_generations", v)} /></label>
      {numInput("credits_per_usd", "Credits per USD (for cost-based pricing)")}
      <Button onClick={() => void save()} disabled={busy || !Object.keys(draft).length}>Save settings</Button>
    </section>
  </div>;
  return <section className="crm-card mt-4 space-y-4 p-5">
    <p className="text-sm text-muted-foreground">Budgets use Higgsfield's cost estimates for each request. When a hard budget is reached, new paid generations are blocked and you get an alert (also at 75% and 90% of the monthly budget).</p>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{numInput("monthly_budget_usd", "Monthly provider budget (USD)")}{numInput("daily_budget_usd", "Daily provider budget (USD)")}{numInput("max_concurrent_jobs", "Maximum concurrent jobs")}{numInput("max_requests_per_user_hour", "Max requests per user / hour")}{numInput("max_requests_per_workspace_hour", "Max requests per workspace / hour")}{numInput("max_image_generations_daily", "Max image generations / day (all clients)")}{numInput("max_video_generations_daily", "Max video generations / day (all clients)")}</div>
    <p className="text-xs text-muted-foreground">Per-client credit limits are set in Client AI access; model restrictions are set per plan.</p>
    <Button onClick={() => void save({}, "Change spending limits")} disabled={busy || !Object.keys(draft).length}>Save limits</Button>
  </section>;
}
function ProviderTab() { return <GlobalForm keys="provider" />; }
function LimitsTab() { return <GlobalForm keys="limits" />; }

function ClientsTab() {
  const q = useClients();
  const plans = usePlans();
  const [search, setSearch] = useState(""); const [filter, setFilter] = useState("all"); const [sort, setSort] = useState<"name" | "used" | "remaining">("name");
  const [editing, setEditing] = useState<Client | null>(null);
  const rows = useMemo(() => (q.data?.clients ?? []).filter((c) => c.name.toLowerCase().includes(search.toLowerCase()) && (filter === "all" || c.accessStatus === filter || c.subscriptionStatus === filter)).sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name) : sort === "used" ? b.usedCredits - a.usedCredits : b.remainingCredits - a.remainingCredits)), [q.data, search, filter, sort]);
  if (!q.data) return <Loading q={q} />;
  return <div className="mt-4 space-y-3">
    <div className="flex flex-wrap gap-2"><Input className="h-9 w-56" placeholder="Search clients" value={search} onChange={(e) => setSearch(e.target.value)} /><select aria-label="Filter" className={sel} value={filter} onChange={(e) => setFilter(e.target.value)}><option value="all">All</option><option value="enabled">AI enabled</option><option value="disabled">AI disabled</option><option value="suspended">Suspended</option><option value="active">Subscription active</option><option value="expired">Subscription expired</option></select><select aria-label="Sort" className={sel} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}><option value="name">Sort by name</option><option value="used">Most credits used</option><option value="remaining">Most credits remaining</option></select></div>
    <div className="crm-card overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-border text-left text-xs text-muted-foreground">{["Client", "Owner", "Subscription", "Status", "AI access", "Total", "Used", "Remaining", "Usage", "Provider cost", "Renewal", ""].map((h) => <th key={h} className="p-3">{h}</th>)}</tr></thead><tbody>
      {rows.map((c) => <tr key={c.id} className="border-b border-border"><td className="p-3 font-medium">{c.name}</td><td className="p-3">{c.owner}</td><td className="p-3">{c.planName ?? "—"}</td><td className="p-3 capitalize">{c.subscriptionStatus}</td><td className="p-3 capitalize">{c.accessStatus}</td><td className="p-3">{n(c.totalCredits)}</td><td className="p-3">{n(c.usedCredits)}</td><td className="p-3">{n(c.remainingCredits)}</td><td className="p-3">{c.totalCredits ? Math.round(((c.totalCredits - c.remainingCredits) / c.totalCredits) * 100) : 0}%</td><td className="p-3">{usd(c.providerCostUsd)}</td><td className="p-3">{date(c.subscriptionEnd)}</td><td className="p-3"><Button size="sm" variant="outline" onClick={() => setEditing(c)}>Manage</Button></td></tr>)}
    </tbody></table></div>
    {editing && <ClientEditor client={editing} plans={plans.data?.plans ?? []} onClose={() => setEditing(null)} />}
  </div>;
}

function ClientEditor({ client, plans, onClose }: { client: Client; plans: Plan[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [access, setAccess] = useState({ accessStatus: client.accessStatus, walletStatus: client.walletStatus, membersCanGenerate: client.membersCanGenerate });
  const toLocal = (v: string | null) => (v ? v.slice(0, 10) : "");
  const [sub, setSub] = useState({ planId: client.planId ?? "", subscriptionStatus: client.subscriptionStatus, start: toLocal(client.subscriptionStart), end: toLocal(client.subscriptionEnd), daily: client.dailyCreditLimit?.toString() ?? "", monthly: client.monthlyCreditLimit?.toString() ?? "", expiry: client.creditExpiryDays?.toString() ?? "", rollover: client.rolloverPolicy ?? "", priority: client.consumptionPriority.join(",") });
  const [busy, setBusy] = useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["ai-admin-clients"] }); void qc.invalidateQueries({ queryKey: ["ai-admin-wallet", client.id] }); };
  async function run(label: string, action: Parameters<typeof callAiApi>[0], data: Record<string, unknown>) {
    const reason = askReason(label); if (!reason) return;
    setBusy(true);
    try { await callAiApi(action, { organizationId: client.id, ...data, reason }); toast.success(`${label} saved.`); refresh(); } catch (e) { toast.error(errText(e)); } finally { setBusy(false); }
  }
  const iso = (d: string) => (d ? new Date(`${d}T00:00:00Z`).toISOString() : null);
  return <div className="fixed inset-0 z-50 flex justify-end bg-foreground/30" onClick={onClose}><aside className="h-full w-full max-w-xl space-y-5 overflow-y-auto bg-background p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
    <div className="flex items-center justify-between"><h2 className="text-lg font-semibold">{client.name}</h2><Button size="icon" variant="ghost" aria-label="Close" onClick={onClose}><X className="size-4" /></Button></div>
    <section className="space-y-3"><h3 className="font-semibold">AI access</h3>
      <div className="flex flex-wrap gap-2">{(["enabled", "disabled", "suspended"] as const).map((s) => <Button key={s} size="sm" variant={access.accessStatus === s ? "default" : "outline"} onClick={() => setAccess({ ...access, accessStatus: s })}>{s === "enabled" ? (client.accessStatus === "suspended" ? "Reactivate" : "Enable") : s === "disabled" ? "Disable" : "Suspend"}</Button>)}</div>
      <label className="flex items-center justify-between text-sm">Wallet active<Switch checked={access.walletStatus === "active"} onCheckedChange={(v) => setAccess({ ...access, walletStatus: v ? "active" : "suspended" })} /></label>
      <label className="flex items-center justify-between text-sm">Sales team members can generate<Switch checked={access.membersCanGenerate} onCheckedChange={(v) => setAccess({ ...access, membersCanGenerate: v })} /></label>
      <Button size="sm" disabled={busy} onClick={() => void run("AI access change", "admin-update-access", access)}>Save access</Button>
    </section>
    <section className="space-y-3 border-t border-border pt-4"><h3 className="font-semibold">Subscription</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Plan"><select className={`${sel} w-full`} value={sub.planId} onChange={(e) => setSub({ ...sub, planId: e.target.value })}><option value="">No plan</option>{plans.filter((p) => p.status !== "archived" || p.id === sub.planId).map((p) => <option key={p.id} value={p.id}>{p.name}{p.status !== "active" ? ` (${p.status})` : ""}</option>)}</select></Field>
        <Field label="Status"><select className={`${sel} w-full`} value={sub.subscriptionStatus} onChange={(e) => setSub({ ...sub, subscriptionStatus: e.target.value })}>{["none", "active", "expired", "suspended"].map((s) => <option key={s}>{s}</option>)}</select></Field>
        <Field label="Start date"><Input type="date" value={sub.start} onChange={(e) => setSub({ ...sub, start: e.target.value })} /></Field>
        <Field label="End / renewal date"><Input type="date" value={sub.end} onChange={(e) => setSub({ ...sub, end: e.target.value })} /></Field>
        <Field label="Daily credit limit (blank = plan)"><Input type="number" min={1} value={sub.daily} onChange={(e) => setSub({ ...sub, daily: e.target.value })} /></Field>
        <Field label="Monthly credit limit (blank = plan)"><Input type="number" min={1} value={sub.monthly} onChange={(e) => setSub({ ...sub, monthly: e.target.value })} /></Field>
        <Field label="Subscription credit expiry (days, blank = 1 month)"><Input type="number" min={1} value={sub.expiry} onChange={(e) => setSub({ ...sub, expiry: e.target.value })} /></Field>
        <Field label="Rollover (blank = plan)"><select className={`${sel} w-full`} value={sub.rollover} onChange={(e) => setSub({ ...sub, rollover: e.target.value })}><option value="">Use plan</option><option value="none">No rollover</option><option value="full">Full rollover</option><option value="capped">Capped (plan cap)</option></select></Field>
        <Field label="Credit use order"><select className={`${sel} w-full`} value={sub.priority} onChange={(e) => setSub({ ...sub, priority: e.target.value })}>{["subscription,bonus,purchased", "bonus,subscription,purchased", "purchased,subscription,bonus", "subscription,purchased,bonus", "bonus,purchased,subscription", "purchased,bonus,subscription"].map((p) => <option key={p} value={p}>{p.replace(/,/g, " → ")}</option>)}</select></Field>
      </div>
      <div className="flex flex-wrap gap-2"><Button size="sm" disabled={busy} onClick={() => void run("Subscription change", "admin-update-subscription", { planId: sub.planId || null, subscriptionStatus: sub.subscriptionStatus, subscriptionStart: iso(sub.start), subscriptionEnd: iso(sub.end), dailyCreditLimit: numOrNull(sub.daily), monthlyCreditLimit: numOrNull(sub.monthly), creditExpiryDays: numOrNull(sub.expiry), rolloverPolicy: sub.rollover || null, consumptionPriority: sub.priority.split(",") })}>Save subscription</Button>
        <Button size="sm" variant="outline" disabled={busy || !client.planId} onClick={() => void run("Start new billing period", "admin-renew", { paymentId: null })}>Renew / start period</Button></div>
      <p className="text-xs text-muted-foreground">Renewing grants the plan's credits for a new period and applies the rollover rule. Record the confirmed payment first in Credit management.</p>
    </section>
  </aside></div>;
}

function CreditsTab() {
  const clients = useClients();
  const plans = usePlans();
  const qc = useQueryClient();
  const [orgId, setOrgId] = useState("");
  const wallet = useQuery({ queryKey: ["ai-admin-wallet", orgId], queryFn: () => callAiApi<{ wallet: { subscription: number; bonus: number; purchased: number; total: number }; transactions: T["ai_credit_transactions"]["Row"][]; buckets: T["ai_credit_buckets"]["Row"][]; payments: T["ai_payments"]["Row"][] }>("admin-wallet", { organizationId: orgId }), enabled: Boolean(orgId), retry: false });
  const [adj, setAdj] = useState({ kind: "bonus", amount: "", expires: "", mode: "add" });
  const [pay, setPay] = useState({ kind: "subscription", amount: "", currency: "INR", paidAt: new Date().toISOString().slice(0, 10), reference: "", planId: "" });
  const [busy, setBusy] = useState(false);
  const client = clients.data?.clients.find((c) => c.id === orgId);
  async function adjust() {
    const amount = Number(adj.amount); if (!Number.isInteger(amount) || amount <= 0) { toast.error("Enter a whole number of credits."); return; }
    const reason = askReason(adj.mode === "add" ? "Add credits" : "Deduct credits"); if (!reason) return;
    setBusy(true);
    try { await callAiApi("admin-adjust-credits", { organizationId: orgId, kind: adj.kind, amount: adj.mode === "add" ? amount : -amount, expiresAt: adj.expires ? new Date(`${adj.expires}T23:59:59Z`).toISOString() : null, reason }); toast.success("Credits updated."); setAdj({ ...adj, amount: "" }); void qc.invalidateQueries({ queryKey: ["ai-admin-wallet", orgId] }); void qc.invalidateQueries({ queryKey: ["ai-admin-clients"] }); } catch (e) { toast.error(errText(e)); } finally { setBusy(false); }
  }
  async function recordPayment() {
    setBusy(true);
    try { await callAiApi("admin-record-payment", { organizationId: orgId, planId: pay.planId || null, paymentKind: pay.kind, amount: Number(pay.amount), currency: pay.currency.toUpperCase(), paidAt: new Date(`${pay.paidAt}T12:00:00Z`).toISOString(), reference: pay.reference, note: "" }); toast.success("Confirmed payment recorded."); setPay({ ...pay, amount: "", reference: "" }); void qc.invalidateQueries({ queryKey: ["ai-admin-wallet", orgId] }); } catch (e) { toast.error(errText(e)); } finally { setBusy(false); }
  }
  async function renewWith(paymentId: string) {
    const reason = askReason("Renew with this payment"); if (!reason) return;
    try { await callAiApi("admin-renew", { organizationId: orgId, paymentId, reason }); toast.success("Subscription renewed."); void qc.invalidateQueries({ queryKey: ["ai-admin-wallet", orgId] }); void qc.invalidateQueries({ queryKey: ["ai-admin-clients"] }); } catch (e) { toast.error(errText(e)); }
  }
  return <div className="mt-4 space-y-4">
    <select aria-label="Workspace" className={`${sel} w-72`} value={orgId} onChange={(e) => setOrgId(e.target.value)}><option value="">Choose a workspace</option>{clients.data?.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
    {orgId && wallet.data && <>
      <div className="grid gap-3 sm:grid-cols-4"><Stat label="Total usable" value={n(wallet.data.wallet.total)} /><Stat label="Subscription" value={n(wallet.data.wallet.subscription)} /><Stat label="Bonus" value={n(wallet.data.wallet.bonus)} /><Stat label="Purchased" value={n(wallet.data.wallet.purchased)} /></div>
      <section className="crm-card space-y-3 p-5"><h3 className="font-semibold">Adjust credits</h3><div className="grid gap-3 sm:grid-cols-4">
        <Field label="Action"><select className={`${sel} w-full`} value={adj.mode} onChange={(e) => setAdj({ ...adj, mode: e.target.value })}><option value="add">Add credits</option><option value="deduct">Deduct credits</option></select></Field>
        <Field label="Credit type"><select className={`${sel} w-full`} value={adj.kind} onChange={(e) => setAdj({ ...adj, kind: e.target.value })}><option value="subscription">Subscription (monthly allowance)</option><option value="bonus">Bonus</option><option value="purchased">Purchased pack</option></select></Field>
        <Field label="Credits"><Input type="number" min={1} value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} /></Field>
        {adj.mode === "add" && <Field label="Expires on (optional)"><Input type="date" value={adj.expires} onChange={(e) => setAdj({ ...adj, expires: e.target.value })} /></Field>}
      </div><Button size="sm" disabled={busy} onClick={() => void adjust()}>Apply</Button><p className="text-xs text-muted-foreground">Balances can never go below zero. Every change needs a reason and is audited.</p></section>
      <section className="crm-card space-y-3 p-5"><h3 className="font-semibold">Confirmed payments</h3><p className="text-xs text-muted-foreground">Bedifly has no online payment connection yet, so record payments you have confirmed manually. Only recorded payments count as revenue.</p><div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Field label="Kind"><select className={`${sel} w-full`} value={pay.kind} onChange={(e) => setPay({ ...pay, kind: e.target.value })}><option value="subscription">Subscription</option><option value="credit_pack">Credit pack</option></select></Field>
        <Field label="Plan"><select className={`${sel} w-full`} value={pay.planId} onChange={(e) => setPay({ ...pay, planId: e.target.value })}><option value="">—</option>{plans.data?.plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Amount"><Input type="number" min={0} value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></Field>
        <Field label="Currency"><Input maxLength={3} value={pay.currency} onChange={(e) => setPay({ ...pay, currency: e.target.value.toUpperCase() })} /></Field>
        <Field label="Paid on"><Input type="date" value={pay.paidAt} onChange={(e) => setPay({ ...pay, paidAt: e.target.value })} /></Field>
        <Field label="Reference"><Input value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} placeholder="Invoice / UTR" /></Field>
      </div><Button size="sm" disabled={busy || !pay.amount || pay.reference.length < 2} onClick={() => void recordPayment()}>Record payment</Button>
        {wallet.data.payments.length > 0 && <ul className="divide-y divide-border text-sm">{wallet.data.payments.map((p) => <li key={p.id} className="flex items-center justify-between py-2"><span>{date(p.paid_at)} · {p.payment_kind.replace("_", " ")} · {Number(p.amount).toLocaleString("en-US")} {p.currency} · {p.reference}</span>{p.used_for_renewal_at ? <span className="text-xs text-muted-foreground">Used for renewal</span> : p.payment_kind === "subscription" && client?.planId ? <Button size="sm" variant="outline" onClick={() => void renewWith(p.id)}>Renew with this payment</Button> : null}</li>)}</ul>}
      </section>
      <section className="crm-card overflow-x-auto"><h3 className="p-4 font-semibold">Transaction ledger</h3><table className="w-full text-sm"><thead><tr className="border-b border-border text-left text-xs text-muted-foreground"><th className="p-3">Date</th><th className="p-3">Type</th><th className="p-3">Credit type</th><th className="p-3">Amount</th><th className="p-3">Balance after</th><th className="p-3">Generation</th><th className="p-3">Reason</th></tr></thead><tbody>{wallet.data.transactions.map((t) => <tr key={t.id} className="border-b border-border"><td className="p-3">{new Date(t.created_at).toLocaleString()}</td><td className="p-3">{t.transaction_type.replace("_", " ")}</td><td className="p-3">{t.credit_kind ?? "—"}</td><td className={`p-3 ${t.amount < 0 ? "text-destructive" : ""}`}>{t.amount > 0 ? "+" : ""}{n(t.amount)}</td><td className="p-3">{n(t.balance_after)}</td><td className="p-3 font-mono text-xs">{t.generation_id?.slice(0, 8) ?? "—"}</td><td className="p-3">{t.reason ?? "—"}</td></tr>)}</tbody></table></section>
    </>}
    {orgId && <Loading q={wallet} />}
  </div>;
}

const emptyPlan = { id: null as string | null, name: "", description: "", priceAmount: 0, currency: "INR", billingCycle: "monthly", monthlyCredits: 0, allowedModelIds: [] as string[], allowImage: true, allowVideo: true, maxVideoDuration: null as number | null, allowedResolutions: [] as string[], dailyCreditLimit: null as number | null, monthlyCreditLimit: null as number | null, rolloverPolicy: "none", rolloverCap: null as number | null, overageAllowed: false, status: "active" };
function PlansTab() {
  const qc = useQueryClient();
  const plans = usePlans(); const models = useModels();
  const [form, setForm] = useState<typeof emptyPlan | null>(null);
  async function save() {
    if (!form) return; const reason = askReason(form.id ? "Edit plan" : "Create plan"); if (!reason) return;
    try { await callAiApi("admin-save-plan", { ...form, reason }); toast.success("Plan saved."); setForm(null); void qc.invalidateQueries({ queryKey: ["ai-admin-plans"] }); } catch (e) { toast.error(errText(e)); }
  }
  const edit = (p: Plan) => setForm({ id: p.id, name: p.name, description: p.description, priceAmount: Number(p.price_amount), currency: p.currency, billingCycle: p.billing_cycle, monthlyCredits: p.monthly_credits, allowedModelIds: p.allowed_model_ids, allowImage: p.allow_image, allowVideo: p.allow_video, maxVideoDuration: p.max_video_duration, allowedResolutions: p.allowed_resolutions, dailyCreditLimit: p.daily_credit_limit, monthlyCreditLimit: p.monthly_credit_limit, rolloverPolicy: p.rollover_policy, rolloverCap: p.rollover_cap, overageAllowed: false, status: p.status });
  if (!plans.data) return <Loading q={plans} />;
  return <div className="mt-4 space-y-4">
    <Button onClick={() => setForm({ ...emptyPlan })}><Plus className="size-4" />New plan</Button>
    {!plans.data.plans.length && <div className="crm-card p-8 text-center text-sm text-muted-foreground">No plans yet. Create plans such as Starter, Growth and Pro with your own prices and credits.</div>}
    <div className="grid gap-3 md:grid-cols-3">{plans.data.plans.map((p) => <div key={p.id} className="crm-card space-y-1 p-4 text-sm"><div className="flex items-center justify-between"><h3 className="font-semibold">{p.name}</h3><span className="text-xs capitalize text-muted-foreground">{p.status}</span></div><p>{Number(p.price_amount).toLocaleString("en-US")} {p.currency} / {p.billing_cycle === "yearly" ? "year" : "month"}</p><p>{n(p.monthly_credits)} credits per period</p><p className="text-xs text-muted-foreground">{p.allowed_model_ids.length} models · {p.allow_image ? "images" : ""}{p.allow_image && p.allow_video ? " + " : ""}{p.allow_video ? "videos" : ""}{p.max_video_duration ? ` · max ${p.max_video_duration}s` : ""} · rollover {p.rollover_policy}</p><Button size="sm" variant="outline" onClick={() => edit(p)}>Edit</Button></div>)}</div>
    {form && <section className="crm-card space-y-3 p-5"><h3 className="font-semibold">{form.id ? "Edit plan" : "New plan"}</h3>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Price"><Input type="number" min={0} value={form.priceAmount} onChange={(e) => setForm({ ...form, priceAmount: Number(e.target.value) })} /></Field>
        <Field label="Currency"><Input maxLength={3} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} /></Field>
        <Field label="Billing cycle"><select className={`${sel} w-full`} value={form.billingCycle} onChange={(e) => setForm({ ...form, billingCycle: e.target.value })}><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></Field>
        <Field label="Credits per period"><Input type="number" min={0} value={form.monthlyCredits} onChange={(e) => setForm({ ...form, monthlyCredits: Number(e.target.value) })} /></Field>
        <Field label="Status"><select className={`${sel} w-full`} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}><option value="active">Active</option><option value="suspended">Suspended</option><option value="archived">Archived (keeps history)</option></select></Field>
        <Field label="Max video duration (s)"><Input type="number" min={1} value={form.maxVideoDuration ?? ""} onChange={(e) => setForm({ ...form, maxVideoDuration: numOrNull(e.target.value) })} /></Field>
        <Field label="Allowed resolutions (comma separated, blank = all)"><Input value={form.allowedResolutions.join(",")} onChange={(e) => setForm({ ...form, allowedResolutions: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} /></Field>
        <Field label="Daily credit limit"><Input type="number" min={1} value={form.dailyCreditLimit ?? ""} onChange={(e) => setForm({ ...form, dailyCreditLimit: numOrNull(e.target.value) })} /></Field>
        <Field label="Monthly credit limit"><Input type="number" min={1} value={form.monthlyCreditLimit ?? ""} onChange={(e) => setForm({ ...form, monthlyCreditLimit: numOrNull(e.target.value) })} /></Field>
        <Field label="Rollover"><select className={`${sel} w-full`} value={form.rolloverPolicy} onChange={(e) => setForm({ ...form, rolloverPolicy: e.target.value })}><option value="none">None</option><option value="full">Full</option><option value="capped">Capped</option></select></Field>
        {form.rolloverPolicy === "capped" && <Field label="Rollover cap"><Input type="number" min={0} value={form.rolloverCap ?? ""} onChange={(e) => setForm({ ...form, rolloverCap: numOrNull(e.target.value) })} /></Field>}
      </div>
      <Field label="Description"><Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
      <div className="flex gap-6 text-sm"><label className="flex items-center gap-2"><Switch checked={form.allowImage} onCheckedChange={(v) => setForm({ ...form, allowImage: v })} />Image generation</label><label className="flex items-center gap-2"><Switch checked={form.allowVideo} onCheckedChange={(v) => setForm({ ...form, allowVideo: v })} />Video generation</label></div>
      <div><p className="text-xs font-medium text-muted-foreground">Models included</p><div className="mt-1 grid gap-1 sm:grid-cols-2">{models.data?.models.map((m) => <label key={m.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.allowedModelIds.includes(m.id)} onChange={(e) => setForm({ ...form, allowedModelIds: e.target.checked ? [...form.allowedModelIds, m.id] : form.allowedModelIds.filter((x) => x !== m.id) })} />{m.name}{!m.enabled ? " (disabled)" : ""}</label>)}</div></div>
      <div className="flex gap-2"><Button onClick={() => void save()}>Save plan</Button><Button variant="outline" onClick={() => setForm(null)}>Cancel</Button></div>
    </section>}
  </div>;
}

function ModelsTab({ mode }: { mode: "catalogue" | "pricing" }) {
  const qc = useQueryClient();
  const models = useModels();
  const [form, setForm] = useState<Record<string, string | boolean> | null>(null);
  function open(m: Model | null) {
    setForm({ id: m?.id ?? "", name: m?.name ?? "", description: m?.description ?? "", endpointPath: m?.endpoint_path ?? "", generationType: m?.generation_type ?? "image", generationMode: m?.generation_mode ?? "text-to-image", paramsSchema: JSON.stringify(m?.params_schema ?? [], null, 2), docsUrl: m?.docs_url ?? "", verificationStatus: m?.verification_status ?? "unverified", pricingMethod: m?.pricing_method ?? "fixed", baseCredits: m?.base_credits?.toString() ?? "", minCredits: String(m?.min_credits ?? 1), durationMultipliers: JSON.stringify(m?.duration_multipliers ?? {}), resolutionMultipliers: JSON.stringify(m?.resolution_multipliers ?? {}), audioMultiplier: String(m?.audio_multiplier ?? 1), referenceAdjustment: String(m?.reference_adjustment ?? 0), chargePerOutput: m?.charge_per_output ?? false, markupPercent: String(m?.markup_percent ?? 0), providerCostEstimateUsd: m?.provider_cost_estimate_usd?.toString() ?? "", pricingVerified: m?.pricing_verified ?? false, enabled: m?.enabled ?? false });
  }
  async function save() {
    if (!form) return;
    let paramsSchema: unknown, durationMultipliers: unknown, resolutionMultipliers: unknown;
    try { paramsSchema = JSON.parse(String(form["paramsSchema"])); durationMultipliers = JSON.parse(String(form["durationMultipliers"]) || "{}"); resolutionMultipliers = JSON.parse(String(form["resolutionMultipliers"]) || "{}"); } catch { toast.error("Settings and multipliers must be valid JSON."); return; }
    const reason = askReason(mode === "pricing" ? "Change model pricing" : "Change model"); if (!reason) return;
    try {
      await callAiApi("admin-save-model", { id: form["id"] || null, name: form["name"], description: form["description"], endpointPath: form["endpointPath"], generationType: form["generationType"], generationMode: form["generationMode"], paramsSchema, docsUrl: form["docsUrl"] || null, verificationStatus: form["verificationStatus"], pricingMethod: form["pricingMethod"], baseCredits: numOrNull(String(form["baseCredits"])), minCredits: Number(form["minCredits"]), durationMultipliers, resolutionMultipliers, audioMultiplier: Number(form["audioMultiplier"]), referenceAdjustment: Number(form["referenceAdjustment"]), chargePerOutput: form["chargePerOutput"], markupPercent: Number(form["markupPercent"]), providerCostEstimateUsd: numOrNull(String(form["providerCostEstimateUsd"])), pricingVerified: form["pricingVerified"], enabled: form["enabled"], reason });
      toast.success("Model saved."); setForm(null); void qc.invalidateQueries({ queryKey: ["ai-admin-models"] });
    } catch (e) { toast.error(errText(e)); }
  }
  if (!models.data) return <Loading q={models} />;
  const text = (k: string, label: string, type = "text") => <Field label={label}><Input type={type} value={String(form?.[k] ?? "")} onChange={(e) => setForm((f) => ({ ...f!, [k]: e.target.value }))} /></Field>;
  const toggle = (k: string, label: string) => <label className="flex items-center gap-2 text-sm"><Switch checked={Boolean(form?.[k])} onCheckedChange={(v) => setForm((f) => ({ ...f!, [k]: v }))} />{label}</label>;
  return <div className="mt-4 space-y-4">
    {mode === "catalogue" ? <p className="text-sm text-muted-foreground">Models come from Higgsfield's official API reference. Add a model by copying its endpoint path and documented settings from <a className="text-primary underline" href="https://docs.higgsfield.ai/docs/models.md" target="_blank" rel="noreferrer">the model catalogue</a>. Unverified models stay listed and clearly marked.</p> : <p className="text-sm text-muted-foreground">Set Bedifly credits per model. Fixed pricing uses your credit amount; cost-based pricing converts Higgsfield's live cost estimate using the credits-per-USD rate in Provider settings. Unpriced models cannot be used.</p>}
    {mode === "catalogue" && <Button onClick={() => open(null)}><Plus className="size-4" />Add model</Button>}
    <div className="crm-card overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-border text-left text-xs text-muted-foreground">{(mode === "catalogue" ? ["Model", "Type", "Mode", "Endpoint", "Verification", "Enabled", ""] : ["Model", "Method", "Base credits", "Min", "Duration ×", "Resolution ×", "Provider estimate", "Pricing verified", ""]).map((h) => <th key={h} className="p-3">{h}</th>)}</tr></thead><tbody>
      {models.data.models.map((m) => <tr key={m.id} className="border-b border-border">{mode === "catalogue" ? <><td className="p-3 font-medium">{m.name}</td><td className="p-3 capitalize">{m.generation_type}</td><td className="p-3">{m.generation_mode}</td><td className="p-3 font-mono text-xs">{m.endpoint_path}</td><td className="p-3">{m.verification_status === "live_verified" ? "Live verified" : m.verification_status === "documented" ? "Documented, not live-tested" : "Unverified"}</td><td className="p-3">{m.enabled ? "Yes" : "No"}</td></> : <><td className="p-3 font-medium">{m.name}</td><td className="p-3">{m.pricing_method === "fixed" ? "Fixed" : "Cost-based"}</td><td className="p-3">{m.base_credits ?? "Not set"}</td><td className="p-3">{m.min_credits}</td><td className="p-3 font-mono text-xs">{JSON.stringify(m.duration_multipliers)}</td><td className="p-3 font-mono text-xs">{JSON.stringify(m.resolution_multipliers)}</td><td className="p-3">{m.provider_cost_estimate_usd != null ? `$${m.provider_cost_estimate_usd}` : "—"}</td><td className="p-3">{m.pricing_verified ? "Yes" : "No"}</td></>}<td className="p-3"><Button size="sm" variant="outline" onClick={() => open(m)}>Edit</Button></td></tr>)}
    </tbody></table></div>
    {form && <section className="crm-card space-y-3 p-5"><div className="flex items-center justify-between"><h3 className="font-semibold">{form["id"] ? `Edit ${String(form["name"])}` : "Add model"}</h3><Button size="icon" variant="ghost" aria-label="Close" onClick={() => setForm(null)}><X className="size-4" /></Button></div>
      {mode === "catalogue" ? <>
        <div className="grid gap-3 sm:grid-cols-2">{text("name", "Name")}{text("endpointPath", "Endpoint path (e.g. kling-video/v2.5-turbo/pro/text-to-video)")}
          <Field label="Type"><select className={`${sel} w-full`} value={String(form["generationType"])} onChange={(e) => setForm({ ...form, generationType: e.target.value })}><option value="image">Image</option><option value="video">Video</option></select></Field>{text("generationMode", "Generation mode (text-to-video, image-to-video…)")}
          <Field label="Verification"><select className={`${sel} w-full`} value={String(form["verificationStatus"])} onChange={(e) => setForm({ ...form, verificationStatus: e.target.value })}><option value="documented">Documented, not live-tested</option><option value="unverified">Unverified</option><option value="live_verified">Live verified</option></select></Field>{text("docsUrl", "API reference URL")}</div>
        {text("description", "Description")}
        <Field label="Documented settings (JSON list: key, label, type select/number/boolean/text/textarea/image_url, options, default, min, max, required)"><Textarea className="min-h-48 font-mono text-xs" value={String(form["paramsSchema"])} onChange={(e) => setForm({ ...form, paramsSchema: e.target.value })} /></Field>
        {toggle("enabled", "Available to clients (requires a price)")}
        {form["id"] && form["generationType"] === "video" && <AiReferenceSettings key={String(form["id"])} modelId={String(form["id"])} endpoint={String(form["endpointPath"])} initial={models.data.models.find((m) => m.id === form["id"])?.reference_settings} onSaved={() => { void qc.invalidateQueries({ queryKey: ["ai-admin-models"] }); }} />}
      </> : <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Pricing method"><select className={`${sel} w-full`} value={String(form["pricingMethod"])} onChange={(e) => setForm({ ...form, pricingMethod: e.target.value })}><option value="fixed">Fixed credit price</option><option value="cost_based">Cost-based (live estimate)</option></select></Field>
        {text("baseCredits", "Base credits (fixed)", "number")}{text("minCredits", "Minimum charge", "number")}{text("markupPercent", "Markup % (cost-based)", "number")}{text("durationMultipliers", 'Duration multipliers JSON, e.g. {"10":2}')}{text("resolutionMultipliers", 'Resolution multipliers JSON, e.g. {"4K":1.5}')}{text("audioMultiplier", "Audio multiplier", "number")}{text("referenceAdjustment", "Reference input adjustment (credits)", "number")}{text("providerCostEstimateUsd", "Provider cost estimate (USD, reference)", "number")}
        {toggle("chargePerOutput", "Charge per output image")}{toggle("pricingVerified", "Provider pricing verified")}{toggle("enabled", "Available to clients")}
      </div>}
      <Button onClick={() => void save()}>Save</Button>
    </section>}
  </div>;
}

function GenerationsTab() {
  const clients = useClients();
  const [org, setOrg] = useState("all"); const [status, setStatus] = useState("all"); const [type, setType] = useState("all");
  const q = useQuery({ queryKey: ["ai-admin-gens", org, status, type], queryFn: () => callAiApi<{ generations: { id: string; organizationName: string; modelName: string; generationType: string; status: string; creditsReserved: number; creditsRefunded: number; costUsd: number | null; createdAt: string; errorMessage: string | null; prompt: string }[] }>("admin-generations", { organizationId: org, status, type }), retry: false });
  return <div className="mt-4 space-y-3">
    <div className="flex flex-wrap gap-2"><select aria-label="Workspace" className={sel} value={org} onChange={(e) => setOrg(e.target.value)}><option value="all">All workspaces</option>{clients.data?.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><select aria-label="Status" className={sel} value={status} onChange={(e) => setStatus(e.target.value)}><option value="all">All statuses</option>{["reserved", "submit_uncertain", "queued", "in_progress", "completed", "failed", "nsfw", "canceled"].map((s) => <option key={s}>{s}</option>)}</select><select aria-label="Type" className={sel} value={type} onChange={(e) => setType(e.target.value)}><option value="all">All types</option><option value="image">Image</option><option value="video">Video</option></select></div>
    {!q.data ? <Loading q={q} /> : !q.data.generations.length ? <div className="crm-card p-8 text-center text-sm text-muted-foreground">No generations yet.</div> : <div className="crm-card overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-border text-left text-xs text-muted-foreground">{["Date", "Workspace", "Model", "Type", "Status", "Credits", "Est. cost", "Prompt / error"].map((h) => <th key={h} className="p-3">{h}</th>)}</tr></thead><tbody>{q.data.generations.map((g) => <tr key={g.id} className="border-b border-border"><td className="p-3">{new Date(g.createdAt).toLocaleString()}</td><td className="p-3">{g.organizationName}</td><td className="p-3">{g.modelName}</td><td className="p-3 capitalize">{g.generationType}</td><td className="p-3">{g.status}</td><td className="p-3">{n(g.creditsReserved - g.creditsRefunded)}</td><td className="p-3">{g.costUsd != null ? usd(Number(g.costUsd)) : "—"}</td><td className="max-w-xs p-3"><p className="line-clamp-2">{g.errorMessage ?? g.prompt}</p></td></tr>)}</tbody></table></div>}
  </div>;
}

function rangeFor(preset: string, from: string, to: string) {
  const now = new Date(); const d = (x: Date) => x.toISOString();
  const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (preset === "today") return [d(startOfDay), d(now)];
  if (preset === "7") return [d(new Date(Date.now() - 7 * 86400_000)), d(now)];
  if (preset === "30") return [d(new Date(Date.now() - 30 * 86400_000)), d(now)];
  if (preset === "month") return [d(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))), d(now)];
  if (preset === "prev") return [d(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))), d(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 1))];
  return [from ? new Date(`${from}T00:00:00Z`).toISOString() : d(new Date(Date.now() - 30 * 86400_000)), to ? new Date(`${to}T23:59:59Z`).toISOString() : d(now)];
}
const money = (m: Record<string, number>) => Object.entries(m).map(([c, v]) => `${v.toLocaleString("en-US")} ${c}`).join(" + ") || "0";

function FinancialsTab() {
  const clients = useClients(); const models = useModels();
  const [preset, setPreset] = useState("30"); const [from, setFrom] = useState(""); const [to, setTo] = useState(""); const [org, setOrg] = useState("all"); const [model, setModel] = useState("all"); const [type, setType] = useState("all");
  const [rf, rt] = rangeFor(preset, from, to);
  type Fin = { summary: { total: number; images: number; videos: number; completed: number; failed: number; creditsUsed: number; estimatedCostUsd: number; imageCostUsd: number; videoCostUsd: number; lostCostUsd: number }; failureRate: number; averageImageCostUsd: number; averageVideoCostUsd: number; revenue: { subscriptions: Record<string, number>; creditPacks: Record<string, number>; lastYear: Record<string, number> }; activeSubscribers: number; overdueSubscriptions: number; daily: { date: string; images: number; videos: number; costUsd: number }[]; topModels: { name: string; count: number; costUsd: number }[]; expensiveModels: { name: string; count: number; costUsd: number }[]; workspaces: { id: string; name: string; planName: string | null; allocated: number; used: number; remaining: number; costUsd: number; revenue: Record<string, number> }[] };
  const q = useQuery({ queryKey: ["ai-admin-fin", rf, rt, org, model, type], queryFn: () => callAiApi<Fin>("admin-financials", { from: rf, to: rt, organizationId: org, modelId: model, type }), retry: false });
  const d = q.data;
  const maxDay = Math.max(1, ...(d?.daily.map((x) => x.images + x.videos) ?? [1]));
  return <div className="mt-4 space-y-4">
    <div className="flex flex-wrap gap-2"><select aria-label="Period" className={sel} value={preset} onChange={(e) => setPreset(e.target.value)}><option value="today">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="month">This month</option><option value="prev">Previous month</option><option value="custom">Custom range</option></select>{preset === "custom" && <><Input type="date" aria-label="From" className="h-9 w-auto" value={from} onChange={(e) => setFrom(e.target.value)} /><Input type="date" aria-label="To" className="h-9 w-auto" value={to} onChange={(e) => setTo(e.target.value)} /></>}<select aria-label="Workspace" className={sel} value={org} onChange={(e) => setOrg(e.target.value)}><option value="all">All workspaces</option>{clients.data?.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><select aria-label="Model" className={sel} value={model} onChange={(e) => setModel(e.target.value)}><option value="all">All models</option>{models.data?.models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select><select aria-label="Type" className={sel} value={type} onChange={(e) => setType(e.target.value)}><option value="all">Images and videos</option><option value="image">Images</option><option value="video">Videos</option></select></div>
    {!d ? <Loading q={q} /> : <>
      <h3 className="font-semibold">Provider expenditure <span className="text-xs font-normal text-muted-foreground">(estimates from Higgsfield's cost API — actual billing is only in your Higgsfield invoice)</span></h3>
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5"><Stat label="Estimated total" value={usd(d.summary.estimatedCostUsd)} /><Stat label="Images" value={usd(d.summary.imageCostUsd)} /><Stat label="Videos" value={usd(d.summary.videoCostUsd)} /><Stat label="Failed/canceled billed" value={usd(d.summary.lostCostUsd)} /><Stat label="Actual expenditure" value="Not verifiable" hint="No documented billing API" /></div>
      <h3 className="font-semibold">Confirmed revenue <span className="text-xs font-normal text-muted-foreground">(recorded payments only)</span></h3>
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5"><Stat label="Active AI subscribers" value={n(d.activeSubscribers)} /><Stat label="Subscription revenue (period)" value={money(d.revenue.subscriptions)} /><Stat label="Credit pack revenue (period)" value={money(d.revenue.creditPacks)} /><Stat label="Last 12 months" value={money(d.revenue.lastYear)} /><Stat label="Past renewal date" value={n(d.overdueSubscriptions)} /></div>
      <p className="text-sm text-muted-foreground">Gross AI contribution = confirmed revenue ({money(d.revenue.subscriptions)} + {money(d.revenue.creditPacks)}) − estimated provider cost ({usd(d.summary.estimatedCostUsd)}). Revenue and cost may be in different currencies; allocated credits are not revenue.</p>
      <div className="grid gap-3 sm:grid-cols-4"><Stat label="Generations" value={n(d.summary.total)} /><Stat label="Failure rate" value={`${(d.failureRate * 100).toFixed(1)}%`} /><Stat label="Avg cost per image" value={usd(d.averageImageCostUsd)} /><Stat label="Avg cost per video" value={usd(d.averageVideoCostUsd)} /></div>
      <section className="crm-card p-4"><h3 className="mb-3 font-semibold">Daily generations</h3>{!d.daily.length ? <p className="text-sm text-muted-foreground">No generations in this period.</p> : <div className="flex h-36 items-end gap-1">{d.daily.map((x) => <div key={x.date} title={`${x.date}: ${x.images} images, ${x.videos} videos, ${usd(x.costUsd)}`} className="flex flex-1 flex-col justify-end"><div className="bg-primary/70" style={{ height: `${(x.videos / maxDay) * 128}px` }} /><div className="bg-primary/30" style={{ height: `${(x.images / maxDay) * 128}px` }} /></div>)}</div>}</section>
      <div className="grid gap-4 md:grid-cols-2"><section className="crm-card p-4"><h3 className="mb-2 font-semibold">Most-used models</h3>{d.topModels.map((m) => <p key={m.name} className="flex justify-between text-sm"><span>{m.name}</span><span>{n(m.count)}</span></p>)}</section><section className="crm-card p-4"><h3 className="mb-2 font-semibold">Most expensive models</h3>{d.expensiveModels.map((m) => <p key={m.name} className="flex justify-between text-sm"><span>{m.name}</span><span>{usd(m.costUsd)}</span></p>)}</section></div>
      <section className="crm-card overflow-x-auto"><h3 className="p-4 font-semibold">Workspace usage</h3><table className="w-full text-sm"><thead><tr className="border-b border-border text-left text-xs text-muted-foreground">{["Client", "Plan", "Allocated", "Used (period)", "Remaining", "Est. provider cost", "Confirmed revenue", "Contribution"].map((h) => <th key={h} className="p-3">{h}</th>)}</tr></thead><tbody>{d.workspaces.map((w) => <tr key={w.id} className="border-b border-border"><td className="p-3">{w.name}</td><td className="p-3">{w.planName ?? "—"}</td><td className="p-3">{n(w.allocated)}</td><td className="p-3">{n(w.used)}</td><td className="p-3">{n(w.remaining)}</td><td className="p-3">{usd(w.costUsd)}</td><td className="p-3">{money(w.revenue)}</td><td className="p-3">{Object.keys(w.revenue).length === 1 && w.revenue["USD"] != null ? usd(w.revenue["USD"] - w.costUsd) : `${money(w.revenue)} − ${usd(w.costUsd)}`}</td></tr>)}</tbody></table></section>
    </>}
  </div>;
}

function AuditTab() {
  const q = useQuery({ queryKey: ["ai-admin-audit"], queryFn: () => callAiApi<{ entries: { id: string; action: string; actor: string; organizationName: string | null; details: unknown; created_at: string }[] }>("admin-audit"), retry: false });
  if (!q.data) return <Loading q={q} />;
  if (!q.data.entries.length) return <div className="crm-card mt-4 p-8 text-center text-sm text-muted-foreground">No AI management changes recorded yet.</div>;
  return <div className="crm-card mt-4 overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-border text-left text-xs text-muted-foreground"><th className="p-3">When</th><th className="p-3">Who</th><th className="p-3">Action</th><th className="p-3">Workspace</th><th className="p-3">Old / new values and reason</th></tr></thead><tbody>{q.data.entries.map((e) => <tr key={e.id} className="border-b border-border align-top"><td className="p-3 whitespace-nowrap">{new Date(e.created_at).toLocaleString()}</td><td className="p-3">{e.actor}</td><td className="p-3">{e.action.replace("ai.", "").replace(/_/g, " ")}</td><td className="p-3">{e.organizationName ?? "Platform"}</td><td className="p-3"><pre className="max-w-lg whitespace-pre-wrap break-all font-mono text-[11px]">{JSON.stringify(e.details, null, 1)}</pre></td></tr>)}</tbody></table></div>;
}

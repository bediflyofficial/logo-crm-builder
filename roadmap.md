# Bedifly CRM Phase 1

- [x] Set up tenant-isolated CRM tables, roles, and row-level access rules.
- [x] Build branded sign-in and password recovery with protected workspace access.
- [x] Build live dashboards, client management, lead workflows, team, and follow-ups.
- [x] Add CSV/Excel import and export, lead-source fields, and custom date filters.
- [x] Verify type safety and focused project tests; document setup boundaries.
- [x] Add configurable lead scoring and automatic score recalculation when rules change.
- [ ] Run live multi-client acceptance checks after the verified platform administrator and test client accounts are available.

## Phase 2 — Meta lead synchronization
- [x] Add tenant-isolated Meta connections, selected assets, sync settings and durable webhook inbox.
- [x] Add Meta integration setup and health screens without simulated connection states.
- [x] Implement verified webhook reception and deduplicated job storage.
- [x] Implement client-owned OAuth, encrypted Page credentials, Page/ad-account/Instagram/form/dataset discovery and asset selection.
- [x] Implement selected-form lead retrieval, atomic workspace assignment, notifications and retry processing.
- [ ] Configure Meta Developer App settings and verify the scheduled processor with real Meta leads; blocked on credentials and publishing.
- [ ] Finish Business Portfolio discovery, manual historical synchronization, campaign attribution enrichment and detailed Meta lead reports.
- [ ] Verify real Meta connection, selected-form synchronization and two-client isolation.

## Phase 3 — Conversion reporting
- [x] Add dataset settings, consent evidence and a deduplicated conversion outbox for QualifiedLead and Purchase.
- [x] Implement dataset discovery through accessible ad accounts.
- [x] Add per-workspace Dataset/CAPI configuration with real connection tests, test events, enable/disconnect and Super Admin delivery monitoring.
- [ ] Implement consent-checked event transmission; requires verified dataset eligibility, customer consent workflow and Meta configuration.
- [ ] Verify Meta receipt, event deduplication and withdrawal behavior with test events.
- [ ] Confirm Meta leadgen webhook is live at the published address (needs META_WEBHOOK_VERIFY_TOKEN)

## Oracle-hosted Meta backend migration
- [x] Move all 17 browser-facing Meta actions to authenticated Lovable Cloud endpoints with tenant authorization.
- [x] Return Facebook OAuth callbacks securely to the Oracle or Lovable window that started them.
- [x] Add automated authorization and cross-workspace isolation tests.
- [x] Verify the secured endpoints, existing admin actions, tests, and production build.

## Approved automatic CAPI implementation
- [x] Phase 1: preserve lifecycle stages, add Unqualified and Lost, add workspace conversion rules, and make Facebook health permission-aware.
- [x] Phase 2: add consent collection/withdrawal and transactional, deduplicated conversion event creation.
- [x] Phase 3 implementation: organization-scoped CAPI payloads, atomic single-event dispatch, final pre-send eligibility/consent checks, and test-only dispatch of real outbox events with a Meta Test Event Code; 142 automated tests pass, production remains disabled, no schedule added.
- [ ] Phase 3 live acceptance: authorized test Dataset/token and Test Event Code are not configured; no Meta events transmitted or receipt verified. Master overview and workspace Dataset configuration screens return HTTP 200 and render successfully; credentialed save/send acceptance remains blocked.
- [x] Phase 4 implementation: existing-outbox worker leases, bounded exponential retries, safe failure history, invalid-token pause and authorized manual retry; 158 tests plus two-workspace rollback checks pass, combined one-minute schedule configured, production remains disabled and unpublished.
- [x] Phase 5 implementation: authorized workspace/Super Admin CAPI analytics, UTC date/type/mode filters, delivery rates, trend charts, daily and workspace breakdowns, empty states, and delivery-monitoring links; 168 tests plus rollback calculations pass, production remains disabled and unpublished.
- [x] Phase 6 audit: review Meta/CAPI security, run automated and endpoint checks, tighten conversion-table grants, and document deployment readiness without deploying.
- [ ] Resolve 12 high and 8 moderate dependency findings, obtain the pending deep-scan result, and rerun security scans before release.
- [ ] Complete live two-workspace/two-Dataset acceptance, real Meta Test Event receipts, OAuth/lead sync verification, and scheduler-run confirmation; no credentials or receipts are currently available.

## Security hardening (Phase A/B only)
- [x] Resume existing unverified TOTP enrollment and challenge verified factors without duplicate enrollment; signed-in code form verified, no factors deleted.
- [ ] Complete real Super Admin code submission and subsequent login; requires the account owner to enter their authenticator code in the preview (never in chat).
- [x] Apply additive Super Admin recovery-code and workspace-retention schema with MFA enrollment grace.
- [x] Build authenticator enrollment, subsequent-session verification, recovery codes and recovery flow.
- [x] Build retention monitoring, exact dry runs, legal holds, explicit approval and audited workspace deletion.
- [x] Add the authenticated daily retention worker route and 03:17 UTC schedule; automatic approval remains disabled for every workspace.
- [x] Add and run focused security tests plus the full existing suite; do not publish or enable production CAPI.
- [ ] After the next authorized publish, verify the daily retention worker and complete a user-led authenticator enrollment/recovery acceptance check.

## Higgsfield AI Studio (centralized credits)
- [x] Database: global settings, model catalogue, plans, workspace access, credit buckets, append-only ledger, generations, media, payments, alerts; atomic reserve/settle/adjust/renew functions (rollback-tested).
- [x] Secure `/api/public/ai` backend, Higgsfield client (verify, estimate, submit, status, cancel, uploads), signed webhook receiver.
- [x] Master Admin AI Management (11 sections) and client AI Studio (image, video, history, library, usage, subscription).
- [ ] Live acceptance: verify the Higgsfield key, price and enable models, create a plan, assign two test workspaces and run real image/video generations (needs Super Admin sign-in and Higgsfield balance).
- [ ] Optional: add HIGGSFIELD_WEBHOOK_SECRET for instant completion updates (polling works without it).
- [ ] Online payments are not connected; subscriptions renew from manually recorded confirmed payments.

## Shared Reference-to-Video
- [x] Add documented capability registry, reusable uploads/library selection and Super Admin controls.
- [x] Integrate workspace-scoped private references with existing generation, pricing and refund pipeline; test authorization and payloads.
- [ ] Run live paid acceptance with an approved non-customer reference and funded provider account; signed-in browser acceptance also requires the owner's MFA verification. No model marked live-tested.

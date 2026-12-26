# Reference-to-Video implementation and verification

## Implemented
- Shared video mode selector in the existing client AI Studio; unsupported modes remain disabled.
- Seedance 2.0 reference mode uses `bytedance/seedance-2.0/reference-to-video` on the existing model entry. Text mode retains its original endpoint; the documented image mode is available without a duplicate entry.
- Shared multipart upload, actual byte progress, private previews, filenames/removal, and saved workspace media selection.
- Image, video and audio switches, accepted formats and maximum count controls in AI Management → Model management → Edit.
- References are private `ai_media` records in the existing `ai-media` bucket. The server resolves only media IDs belonging to the requesting workspace and creates expiring provider-readable links. No arbitrary client reference URLs are accepted for new modes.
- Existing reservation, generation history, polling, output storage and refund functions reused. No plans, prices, credit allocations, authentication or Meta functionality changed.

## Compatibility evidence
Official references reviewed:
- [Seedance reference schema](https://docs.higgsfield.ai/docs/models/seedance-2/reference-to-video): image_urls ≤9, video_urls ≤3, audio_urls ≤3, visual reference required, no mixed single-frame fields; duration 4–15 seconds, documented resolutions/aspect ratios. Video/audio normalization is performed by the provider.
- [Seedance image schema](https://docs.higgsfield.ai/docs/models/seedance-2/image-to-video).
- Kling 2.5 Turbo [Pro text](https://docs.higgsfield.ai/docs/models/kling-2-5-turbo/pro-text-to-video), [Pro image](https://docs.higgsfield.ai/docs/models/kling-2-5-turbo/pro-image-to-video), [Standard image](https://docs.higgsfield.ai/docs/models/kling-2-5-turbo/standard-image-to-video).
- MiniMax Hailuo 2.3 [Standard text](https://docs.higgsfield.ai/docs/models/hailuo-2-3/standard-text-to-video), [Standard image](https://docs.higgsfield.ai/docs/models/hailuo-2-3/standard-image-to-video).
- Existing Kling/Hailuo image endpoints expose a single image_url, not the requested multi-reference mode. Existing behavior is unchanged; no unsupported reference arrays are sent.
- Future models fail closed until an official adapter is registered in the shared capability configuration; admin settings cannot invent provider capabilities.

## Database/storage changes
- `0029_ai_reference_video_capabilities.sql` applied: ai_models.reference_settings; audio supported in ai_media; atomic endpoint resolution during the original generation reservation insert.
- Existing Seedance reference capabilities enabled; other models' reference capabilities disabled. Existing model enabled flags, endpoint paths, base credits and pricing methods verified unchanged.
- Existing private bucket MIME allowlist extended with supported audio types, retaining every previous format and its existing 100 MB bucket limit. App reference uploads are bounded to 10 MB/image and 20 MB/video/audio; multipart requests are bounded before parsing.
- Verified no anon/authenticated table grants on ai_models, ai_media or ai_generations. Bucket remains private.

## Checks
- Full regression suite: 240 tests passed in 24 files (`bun run test --maxWorkers=2`).
- Automated tests cover documented payload construction, omitted empty arrays, type/count/format/size limits, audio-only refusal, duplicates, switches, unsupported models, MIME signatures, workspace isolation, server-signed URLs, original endpoint/idempotency use, automatic settlement refunds, shared upload/library flows, prompt preservation on visibility changes, and admin controls.
- Preview endpoints exercised: anonymous upload → 401; untrusted-origin admin change → 403.
- Independent review: 0 critical, 0 high findings.
- Current build: OK.

## Not verified / blockers
- Signed-in browser attempt reached the Super Admin authenticator challenge. No MFA bypass or account changes made; client/admin interactive browser acceptance is pending owner verification. UI behavior is exercised in component tests, not claimed as live browser acceptance.
- Real paid Reference-to-Video generation, result preview/download, actual wallet deduction/refund and authenticated real-file upload remain unverified. An approved non-customer reference was requested; none was supplied during implementation. Provider balance has not been checked in this turn.
- No model was marked live_verified. No paid provider generation or real customer-media transmission occurred.
- Nothing published or deployed. To expose this on crm.bedifly.com, publish the Lovable API after review and rebuild/deploy Oracle from the synced commit, preserving existing environment variables.
# Internal Kata.fit wire protocol

> The lifecycle below is preserved for v1. Optional v2 request-scoped reads, original images and limits are specified in [request-scoped data access](request-data-access.md).
>
> Separate negotiated `coach.tasks.v1` generation, its nine finite result contracts, fair scheduling and independent receipt reconciliation are documented in [typed generation tasks](typed-generation-tasks.md). Task completion is not main-chat publication; producer coverage remains explicitly limited.

Reference implementations: official `katafit-hermes/katafit/worker.py`, `katafit-openclaw/src/worker.js`, and backend `core/personalExternalCoach.js` / `routes/personalExternalCoach.js`. Local real-backend acceptance used `/home/kai/regimen-clear-fence/regimen-backend` with the app PR 771 Clear fence; see [artifact provenance](verification.md). No application source files were changed.

The connector internally uses stateless Streamable HTTP JSON-RPC at `/api/agents/coach/mcp`, Bearer credential, `MCP-Protocol-Version: 2025-03-26`, and Accept JSON or SSE. Redirects are rejected, HTTP calls bounded to 10 seconds, response bytes to 1 MiB. JSON-RPC version/ID and tool errors are checked; both structuredContent and JSON text content are accepted.

## Application startup

Every new standalone application/service launch starts a configured worker,
regardless of Stop in a previous process lifetime. There is no saved autostart
switch. Stop/pause remains effective within the current application lifetime;
Run or a genuinely new launch starts again. With no saved connection/provider,
Studio stays available for setup. A partial configuration or rejected credential
has a bounded one-shot startup failure and an actionable Worker/Diagnostics hint,
not repeated worker restarts. Provider validity is not inferred from connectivity:
no paid model validation call is made at launch, and subsequent inference errors
retain their existing fixed provider diagnostics.

Server construction alone is not worker launch authority. Normal CLI serve
initializes the protected Store/journals, sandbox/lifecycle and real owner, passes
stopped authenticated HTTP readiness/probation and publishes service ownership,
then privately activates the worker once. Candidate validation/probes and managed
replacement/rollback stay stopped until the existing publication-safe managed
resume. Bootstrap handover is a continuation of the same application lifetime,
not a reboot; a nonce-correlated exchange over the bootstrap-owned IPC channel
preserves Stop (forwarded through the Linux flock wrapper). Ambient environment
markers do not suppress a fresh direct CLI launch. A new boot invocation resets
that in-memory lifetime intent, never carrying Stop into a later launch. Ship the
paired bootstrap/supervisor launcher for this behavior; source-upgrading only an
application child does not upgrade an older stable launcher.

Status reports `connecting` with unconfirmed presence during admission, then the
real worker/presence state or a fixed startup error. Starting never authorizes
replay of unknown journaled actions or tasks, and startup does not prove model
inference or persisted publication.

## Optional explicit worker presence

Before Run Coach returns success, the worker discovers `coach_report_worker_presence` through `tools/list` and, when advertised, awaits `coach_report_worker_presence {instance_id, state:"running"}` using its existing bearer MCP connection. The instance ID is a new random UUID for each worker start. While running it reports again every 10 seconds, independent of polling or model inference. Stop and service shutdown abort inference/polling and report `{instance_id, state:"stopped", generation}` with a bounded request using the backend-issued generation. If a running report fails on an advertised tool, Run fails without starting the poll loop. Replacement remains fenced until local Stop has settled and the backend has confirmed that exact instance stopped. A failed heartbeat or stop report is marked unconfirmed, not a claim that the backend saw it.

Retry performs one bounded, single-flight recovery on that stopped Worker before constructing a replacement. If the initial running reply was lost and no generation was received, it repeats the generation-less running report for the **same instance ID**: the backend returns a still-running row's generation without rotating it, registers an uncommitted instance, or denies an already-stopped instance. Only a validated issued generation is then used to confirm Stop. Stale, denied, malformed or unavailable evidence remains unconfirmed; shutdown joins recovery and prevents replacement. This recovery never starts polling, claims work, calls a model or replays a publication. Unresolved task/request receipts and invocations retain their separate replacement fences.

On an older backend without the tool, polling remains available, but Run and Studio status explicitly mark presence `unsupported`; no presence report is fabricated. This is a connectivity signal, **not** a lease renewal, delivery confirmation, or a claim that the worker will survive an abrupt process crash. The backend must expire stale running heartbeats and fence old instance IDs against newer starts.

One polling cycle:

1. `initialize` for 2025-03-26; `notifications/initialized`.
2. `coach_list_requests {limit:10}`.
3. Fetch public `/api/agents/coach.md`, bounded 64 KiB, require `# Kata.fit external Coach agent v1`.
4. `coach_claim_request {lease_seconds:300}`.
5. Preserve `{request_id,lease_generation}`, lease expiry, and **original timeout_at**.
6. `coach_start_request`, `coach_read_context` with the same fence. Require matching request ID/requester/scope/generation and text-only attachments=0.
7. Reconstruct a short-lived Pi execution from that bounded canonical context. Model budget is at most 270 seconds across all turns and ends before the earlier of the lease and the request's own limit, less a publication safety margin.
8. `coach_respond {request_id,lease_generation,text}` (max 8,000 chars), then independently list completed requests and match the original ID.
9. On a definite pre-publication error, best-effort `coach_fail_request` if the lease remains valid. On cancellation, leave recovery to lease expiry. Never fail after possibly accepted publication.

At-least-once execution, not exactly-once inference. The backend owns idempotency/transactional authorization. Restart does not restore a local conversation, extend an original deadline, or replay a local reply queue. Ambiguous completion is reconciled by backend queue state on the next poll. The worker's completed-state readback proves lifecycle completion, not independent byte-level readback of the stored reply. The opt-in installed-package acceptance separately reads exact text and attribution from the real backend's disposable MongoDB collections, including live-provider replies. This is not customer-browser or production verification.

## Member chat status, Stop and greeting

All three are optional and discovered from the backend; against an older backend the worker behaves exactly as before and sends none of these calls.

**Acknowledging a model-selected tool.** A claim whose `progress_events` includes `tool_dispatch` enables one `coach_report_progress` event (ordinal 1) just before the first validated inference tool executes. Only the tool array handed to completion is wrapped, shared by direct Pi and the isolated gateway; mandatory context, recall and photo hydration are outside that boundary. The first report is bounded to 3 s and awaited before entering the tool, independent of queued model milestones. Failure to report does not fail the answer and is never retried on later tools. Stop is checked again before execution. Direct answers make no report or extra model call. The backend presents the localized acknowledgment only for the active lease; final/Stop cannot be followed by a delayed acknowledgment. Older backends omit the event advertisement and receive no new event. The backend sends a best-effort invalidation over the existing member socket after the first marker write; polling/reconnection remain fallbacks. Dispatch reporting is ordered before the host tool, not a browser-paint handshake. A fast tool and final may complete between member reads, producing only the final; publication never waits for acknowledgment visibility or a minimum display duration. The neutral localized text describes work in progress for reads and actions alike.

**Watching a request (`coach.request-progress.v1`).** When the claim carries `status_protocol`, the worker reads `coach_request_status {request_id, lease_generation}` every 2 s from the claim until the attempt settles. The read is exact, returns a state only and writes nothing at the backend, so it is safe during the context read and a multi-minute inference. Only an explicit `stopped` ends work. `lost`, a refused read, a timeout or a dropped connection never cancels anything: publication stays fenced by the lease as before. Status polls are not written to diagnostics.

**Stop.** On `stopped` the worker aborts whatever is in flight for that request: the start or context read, read discovery, photo acquisition, inference and its provider call. It publishes nothing, does not call `coach_fail_request` (the request is already settled), returns to idle and never claims that request again. After any failure, and after a refused `coach_respond`, it makes one more exact status read before reporting: a confirmed Stop is settled as a Stop, so a reply that lost the race to Stop is not kept as an unresolved publication. The diagnostic is `cancelled` with `memberStop: 1`.

**Milestones.** Each provider request the model run actually dispatches is reported as `coach_report_progress {event:"provider_dispatch", ordinal}` and each answer received as `provider_turn`, in order, from the provider boundary itself (the Pi adapter's fetch and the isolated gateway). Nothing is reported on a timer and no text is sent. A report that fails is dropped; it never fails the request. Successful reads are recorded by the backend when it serves them.

**Greeting (`coach.greeting.v1`).** When the backend lists `coach_provision_greeting` and presence is reported, the worker asks its own model, once per start and with no tools, for a short hello in the persona's voice in each supported language (two wordings each). The prompt contains the persona and nothing about any member. Output that is not one plain line per greeting is dropped rather than repaired. The greetings are provisioned under this run's instance ID and refreshed on the backend's interval; a failed attempt is retried after two minutes and never affects polling. `greeting: false` in the worker options disables it. The backend, not the worker, decides when a hello is answered with a greeting; the worker is not told.

## Existing contract limitations / required app changes

- **No renewable lease/heartbeat tool** was found in the referenced v1 tool registration. The worker requests a 300s fixed lease, keeps inference shorter, and never invents a renewal endpoint. True renewable leases require a backend operation preserving original deadline and rejecting stale authority/generation.
- **No worker read-by-ID completed-reply endpoint** is available. Listing max 100 completed requests can fail to verify completion on a very busy scope. Expose an authorized request-by-ID outcome with reply digest/text and attribution for rigorous ambiguous-publication recovery; do not broaden user data access.
- **Clear fencing requires the backend fix merged in app PR 771.** With that implementation, real MCP/Mongo acceptance rejects both in-flight post-Clear completion and completed duplicate repair; the live-provider run also rejects duplicate repair of a real model reply. This is server-enforced, not prompt policy. Older backend deployments without that change remain unsafe; a merged app PR is not a deployment claim.
- Scope/requester authority, revocation, temporal-history filtering and data ownership are enforced by the backend. The [opt-in real-backend/DB acceptance](live-acceptance.md) covers canonical feedback, retry timestamps, exact persistence, Clear, revocation, foreign request denial and member-private Dojo routing. Synthetic model responses in those race/scope cases do not establish broader model quality or shared/public audiences.
- **Shared/public Dojo audience and original-media/detail access are not supported by the audited v1 worker contract.** Current hydration is requester-oriented. The synthetic `authorized_member_data` fixture tests opaque pass-through only, not a real sharing capability. Owner-setting/audience-aware expansion belongs in the app, never a client workaround.
- Photo review is automatic for vision-enabled providers: Worker acquires authorized photos before generation and attaches them (see [request data access](request-data-access.md#automatic-photo-acquisition)). Without vision, or for an attachment that cannot be read, the request fails closed or reports the photo as not inspected instead of describing unseen images. The tests use synthetic providers, so live vision quality is not claimed.

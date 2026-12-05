// Worker/publication lifecycle holds source and native eligibility synthetic.
import "./fixtures/legacy-source-check.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Worker } from "../src/worker/runner.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Store } from "../src/config/store.js";
import { admin } from "../src/server/admin.js";
import { photoReviewGuidance } from "../src/worker/photoReviewGuidance.js";
import { Admission } from "../src/runtime/admission.js";
import { complete } from "../src/runtime/piAdapter.js";
import {
  CAPABILITY_GUIDANCE,
  PRINCIPAL_REST_NOTE,
} from "../src/capability/invocation.js";

test("Stop waits for cancelled invocation teardown and retains shared admission", async () => {
  const f = await fixture();
  const admission = new Admission();
  let entered!: () => void;
  const started = new Promise<void>((r) => (entered = r));
  let release!: () => void;
  const cleanup = new Promise<void>((r) => (release = r));
  const worker = new Worker({
    origin: f.origin,
    token: "synthetic-token",
    system: "Coach",
    admission,
    complete: async (_context, signal) => {
      entered();
      await new Promise<void>((r) =>
        signal.addEventListener("abort", () => r(), { once: true }),
      );
      await cleanup;
      throw new Error("CANCELLED");
    },
  });
  let stopped = false;
  let stop: Promise<void> | undefined;
  try {
    f.enqueue("Synthetic lifecycle question");
    const poll = worker.pollOnce();
    await started;
    stop = worker.stop().then(() => {
      stopped = true;
    });
    await assert.rejects(poll, /CANCELLED/);
    await new Promise((r) => setImmediate(r));
    assert.equal(
      stopped,
      false,
      "poll cancellation is not native teardown confirmation",
    );
    assert.equal(worker.safeToReplace, false);
    assert.equal(worker.stopConfirmed, false);
    assert.equal(
      admission.busy,
      true,
      "no second inference before owned cleanup settles",
    );
    release();
    await stop;
    assert.equal(worker.stopConfirmed, true);
    assert.equal(worker.safeToReplace, true);
    assert.equal(admission.busy, false);
    assert.equal(f.publications, 0);
  } finally {
    release();
    await stop;
    await worker.stop();
    await f.close();
  }
});

test("photo requests guide native media reads at the original request anchor", () => {
  const asOf = "2026-09-23T21:05:00.000Z";
  const guidance = photoReviewGuidance("Please judge my last photos", asOf);
  assert.match(guidance, /coach_list_activities/);
  assert.match(guidance, /types.*media/);
  assert.match(guidance, /omit statuses, start_date and end_date/is);
  assert.doesNotMatch(guidance, /statuses:\[/);
  assert.match(guidance, /coach_read_activity.*media_files/s);
  assert.match(guidance, /coach_read_media.*media_ref/s);
  assert.match(guidance, /2026-09-23T21:05:00\.000Z/);
  assert.match(guidance, /No image bytes read.*do not judge/is);
  assert.match(guidance, /only some.*image.*read.*state.*which.*unverified/is);
  assert.equal(photoReviewGuidance("How did my meal go?", asOf), "");
  assert.equal(photoReviewGuidance("Review my photos", "not a timestamp"), "");
});

test("worker gives photo-request guidance only to a claimed media judgment", async () => {
  const f = await fixture();
  const systems: string[] = [];
  try {
    const worker = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      complete: async (_context, _signal, system) => {
        systems.push(system);
        return "Images unavailable in synthetic fixture; no visual judgment.";
      },
    });
    f.enqueue("Judge my last photos");
    f.current.message = f.current.text;
    f.current.created_at = "2026-09-23T21:05:00.000Z";
    await worker.pollOnce();
    assert.equal(f.publications, 1);
    assert.match(systems[0], /types:\["media"\]/);
    assert.match(systems[0], /2026-09-23T21:05:00\.000Z/);
    f.enqueue("How was my meal?");
    f.current.created_at = "2026-09-23T21:06:00.000Z";
    await worker.pollOnce();
    assert.equal(f.publications, 2);
    assert.doesNotMatch(systems[1], /Photo review read path/);
  } finally {
    await f.close();
  }
});

test("preview and running worker receive byte-identical saved effective instructions", async () => {
  const f = await fixture();
  const dir = await mkdtemp(tmpdir() + "/coach-parity-");
  const store = new Store(dir);
  await store.init();
  await store.save({
    ...store.publicConfig(),
    origin: f.origin,
    token: "synthetic-token",
    apiKey: "synthetic-key",
  });
  const systems: string[] = [];
  let entered!: () => void;
  const workerEntered = new Promise<void>((r) => (entered = r));
  const app = await admin(store, 0, async (_provider, system) => {
    systems.push(system);
    if (systems.length === 2) entered();
    return "Synthetic parity reply, not persona evaluation";
  });
  const headers = {
    Authorization: "Bearer " + store.secrets.admin,
    Origin: app.origin,
    "Content-Type": "application/json",
  };
  const post = (path: string, body: unknown) =>
    fetch(app.origin + path, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  try {
    const preview = await (
      await post("/api/preview", {
        text: "Preview",
        persona: { name: "UNSAVED" },
      })
    ).json();
    assert.ok(preview.prompt.includes("Use server-authorized context."));
    assert.equal(preview.instructionsStatus, "fetched");
    assert.equal(preview.configuration, "saved");
    assert.equal(preview.prompt.includes("UNSAVED"), false);
    f.enqueue("Worker question");
    assert.equal((await post("/api/run", {})).status, 200);
    await Promise.race([
      workerEntered,
      new Promise((_, reject) => {
        const t = setTimeout(() => reject(new Error("worker timeout")), 2000);
        t.unref();
      }),
    ]);
    // The worker appends only per-invocation runtime capability guidance
    // (this fixture request is Dojo-scoped, so REST is the principal's).
    assert.deepEqual(systems, [
      preview.prompt,
      preview.prompt + CAPABILITY_GUIDANCE + PRINCIPAL_REST_NOTE,
    ]);
    assert.match(
      systems[1],
      /effective personal targets.*correct member and day.*take precedence.*shared strategy baseline/is,
    );
    assert.match(systems[1], /Numeric disagreement alone is not an ambiguity/);
    assert.match(
      systems[1],
      /workout\/activity due_at.*hard expiry.*not a start time/is,
    );
    assert.ok(
      systems[1].endsWith(PRINCIPAL_REST_NOTE),
      "member precedence never overrides principal/requester attribution",
    );
  } finally {
    await app.close();
    await f.close();
    await rm(dir, { recursive: true, force: true });
  }
});

export async function fixture(
  options: {
    dropReply?: boolean;
    rejectFence?: boolean;
    data?: boolean;
    failureMismatch?: "code" | "generation";
    leaseMs?: number;
    discoveryDelayMs?: number;
    holdClaim?: () => Promise<void>;
    holdReceipt?: () => Promise<void>;
    memoryDenial?: { code: string; after: number };
    /** Backend advertising coach.request-progress.v1 on the claim. */
    progress?: boolean;
    toolProgress?: boolean;
    /** What coach_request_status answers instead of the real state. */
    statusAnswer?: "error" | "lost";
    holdContext?: () => Promise<void>;
    /** A member Stop commits just before the reply would. */
    stopOnRespond?: boolean;
    /** Backend offering presence and coach.greeting.v1. */
    greeting?: boolean;
  } = {},
) {
  let history: any[] = [];
  let current: any = null;
  // Enqueueing another request must not erase the prior canonical receipt.
  const previousRequests = new Map<string, any>();
  let calls: string[] = [];
  let publications = 0;
  let memoryRecalls = 0;
  let contexts: any[] = [];
  const progress: { event: string; ordinal: number }[] = [];
  const provisions: any[] = [];
  const find = (id: string) =>
    current?.id === id ? current : previousRequests.get(id);
  // Mirrors the backend: Stop is terminal, names the interrupted generation
  // and bumps the lease so every later write of that attempt is refused.
  const stop = () => {
    current.member_stop = { lease_generation: current.lease_generation };
    current.status = "cancelled";
    current.lease_generation++;
  };
  const stateOf = (a: any) => {
    const row = find(a.request_id);
    return row?.status === "cancelled" &&
      row.member_stop?.lease_generation === a.lease_generation
      ? "stopped"
      : row &&
          row.lease_generation === a.lease_generation &&
          ["claimed", "working"].includes(row.status)
        ? "active"
        : "lost";
  };
  const server = createServer(async (req, res) => {
    if (req.method === "GET") {
      res.end(
        "# Kata.fit external Coach agent v1\nUse server-authorized context.\n## Chief-manager operator sessions and human Studio\nThe operator manages the Coach.",
      );
      return;
    }
    let raw = "";
    for await (const c of req) raw += c;
    const msg = JSON.parse(raw);
    calls.push(msg.params?.name ?? msg.method);
    if (msg.method === "notifications/initialized") {
      res.writeHead(202).end();
      return;
    }
    let value: any = {};
    const a = msg.params?.arguments;
    if (msg.method === "initialize") value = { protocolVersion: "2025-03-26" };
    else if (msg.method === "tools/list") {
      if (options.discoveryDelayMs)
        await new Promise((resolve) =>
          setTimeout(resolve, options.discoveryDelayMs),
        );
      value = {
        tools: options.data
          ? [
              { name: "coach_get_capabilities" },
              {
                name: "coach_read_media",
                inputSchema: {
                  type: "object",
                  properties: {
                    request_id: { type: "string" },
                    lease_generation: { type: "integer" },
                    media_ref: { type: "string" },
                  },
                  required: ["request_id", "lease_generation"],
                  additionalProperties: false,
                },
              },
            ]
          : [],
      };
      if (options.memoryDenial)
        value.tools.push(
          ...[
            "coach_memory_capabilities",
            "coach_memory_begin",
            "coach_memory_recall",
            "coach_memory_commit",
          ].map((name) => ({ name })),
        );
      value.tools.push({
        name: "coach_list_requests",
        inputSchema: {
          type: "object",
          properties: { request_id: { type: "string" } },
        },
      });
      if (options.greeting)
        value.tools.push(
          { name: "coach_report_worker_presence" },
          { name: "coach_provision_greeting" },
        );
    } else {
      const refused =
        options.progress &&
        a?.request_id &&
        [
          "coach_start_request",
          "coach_read_context",
          "coach_respond",
          "coach_fail_request",
        ].includes(msg.params.name);
      if (msg.params.name === "coach_read_context")
        await options.holdContext?.();
      if (msg.params.name === "coach_respond" && options.stopOnRespond) stop();
      if (
        (refused && find(a.request_id)?.status === "cancelled") ||
        (msg.params.name === "coach_request_status" &&
          options.statusAnswer === "error")
      ) {
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              isError: true,
              content: [
                { type: "text", text: JSON.stringify({ code: "LEASE_LOST" }) },
              ],
            },
          }),
        );
        return;
      }
      switch (msg.params.name) {
        case "coach_request_status":
        case "coach_report_progress":
          if (msg.params.name === "coach_report_progress")
            progress.push({ event: a.event, ordinal: a.ordinal });
          value = {
            protocol: "coach.request-progress.v1",
            request_id: a.request_id,
            lease_generation: a.lease_generation,
            state: options.statusAnswer ?? stateOf(a),
          };
          break;
        case "coach_report_worker_presence":
          value = {
            instance_id: a.instance_id,
            state: a.state,
            ...(a.state === "running" ? { generation: "ab".repeat(16) } : {}),
          };
          break;
        case "coach_provision_greeting":
          provisions.push(a);
          value = {
            protocol: "coach.greeting.v1",
            provisioned: a.greetings.length,
            refresh_after_seconds: 300,
          };
          break;
        case "coach_memory_capabilities":
          value = {
            protocol: "coach.memory.v1",
            storage: "backend",
            kinds: [
              "fact",
              "preference",
              "commitment",
              "goal",
              "lesson",
              "hypothesis",
            ],
            limits: { max_proposals: 8, max_recall_items: 20 },
          };
          break;
        case "coach_memory_begin":
          value = {
            protocol: "coach.memory.v1",
            capture_id: "abcdefabcdefabcdefabcdef",
            audience: "member_private",
            memory_epoch: 0,
            extraction_expires_at: new Date(Date.now() + 600000).toISOString(),
          };
          break;
        case "coach_memory_recall":
          if (++memoryRecalls > options.memoryDenial!.after) {
            if (options.memoryDenial!.code === "CREDENTIAL_REJECTED") {
              res.writeHead(403).end();
              return;
            }
            res.setHeader("Content-Type", "application/json");
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  isError: true,
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({
                        code: options.memoryDenial!.code,
                      }),
                    },
                  ],
                },
              }),
            );
            return;
          }
          value = {
            protocol: "coach.memory.v1",
            capture_id: a.capture_id,
            memory_epoch: 0,
            items: [],
            coverage: {},
          };
          break;
        case "coach_get_capabilities":
          value = {
            contract_version: 2,
            allowed_tools: ["coach_read_media"],
            domains: { media: { available: true } },
            limits: {},
          };
          break;
        case "coach_list_requests": {
          if (a.request_id && a.statuses?.includes("completed"))
            await options.holdReceipt?.();
          const requested = a.request_id
            ? current?.id === a.request_id
              ? current
              : previousRequests.get(a.request_id)
            : current;
          value = {
            requests:
              requested &&
              (!a.statuses || a.statuses.includes(requested.status))
                ? [
                    {
                      ...requested,
                      ...(a.statuses?.includes("failed") &&
                      options.failureMismatch
                        ? options.failureMismatch === "code"
                          ? { failure_code: "OTHER_FAILURE" }
                          : { lease_generation: requested.lease_generation + 1 }
                        : {}),
                    },
                  ]
                : [],
          };
          break;
        }
        case "coach_claim_request":
          if (current && current.status === "queued") {
            current = {
              ...current,
              status: "claimed",
              lease_generation: current.lease_generation + 1,
              lease_expires_at: new Date(
                Date.now() + (options.leaseMs ?? 120000),
              ).toISOString(),
            };
            value = {
              request: options.progress
                ? {
                    ...current,
                    status_protocol: "coach.request-progress.v1",
                    ...(options.toolProgress
                      ? { progress_events: ["tool_dispatch"] }
                      : {}),
                  }
                : current,
            };
          } else value = { request: null };
          break;
        case "coach_start_request":
          current.status = "working";
          value = { request: current };
          break;
        case "coach_read_context":
          value = {
            request: current,
            conversation: history,
            authorized_member_data: [
              {
                owner: "peer",
                shared_with_audience: true,
                summary: "Authorized running goal",
              },
            ],
          };
          contexts.push(value);
          break;
        case "coach_respond":
          if (current.status !== "completed") {
            publications++;
            history.push(
              { role: "user", text: current.text },
              { role: "assistant", text: a.text },
            );
            current.status = "completed";
            current.reply = { text: a.text };
          }
          value = { request: current };
          break;
        case "coach_fail_request":
          current.failure = a;
          current.failure_code = a.code;
          current.status = "failed";
          value = { request: current };
      }
    }
    if (msg.params?.name === "coach_claim_request") await options.holdClaim?.();
    if (options.dropReply && msg.params?.name === "coach_respond") {
      req.socket.destroy();
      return;
    }
    if (options.rejectFence && msg.params?.name === "coach_read_context")
      value.request = {
        ...value.request,
        lease_generation: value.request.lease_generation + 1,
      };
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: ["initialize", "tools/list"].includes(msg.method)
          ? value
          : { structuredContent: value },
      }),
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    origin: `http://127.0.0.1:${(server.address() as any).port}`,
    enqueue(text: string) {
      if (current) previousRequests.set(current.id, current);
      current = {
        id: String(history.length + 1),
        text,
        requester_id: "member",
        scope: "dojo",
        attachment_count: 0,
        lease_generation: 0,
        status: "queued",
        timeout_at: new Date(Date.now() + 180000).toISOString(),
      };
    },
    get current() {
      return current;
    },
    get history() {
      return history;
    },
    get publications() {
      return publications;
    },
    get calls() {
      return calls;
    },
    get progress() {
      return progress;
    },
    get provisions() {
      return provisions;
    },
    stop,
    async close() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}
test("real wire claim/context/persist/followup and restart deduplicate with canonical context", async () => {
  const f = await fixture();
  const seen: string[] = [];
  const diagnostics: import("../src/diagnostics/log.js").LogInput[] = [];
  try {
    const make = () =>
      new Worker({
        origin: f.origin,
        token: "synthetic-token",
        system: "Coach",
        complete: async (c) => {
          seen.push(c);
          return "Rest and reassess.";
        },
        onDiagnostic: (event) => diagnostics.push(event),
      });
    f.enqueue("Review my training");
    await make().pollOnce();
    assert.equal(f.publications, 1);
    await make().pollOnce();
    assert.equal(f.publications, 1);
    f.enqueue("More detail please");
    await make().pollOnce();
    assert.equal(f.publications, 2);
    assert.ok(seen[1].includes("Rest and reassess."));
    assert.ok(seen[1].includes("Authorized running goal"));
    assert.equal(JSON.parse(seen[1]).request.text, "More detail please");
    assert.equal(f.history.length, 4);
    const backend = diagnostics.filter((e) => e.stage === "backend-call");
    assert.deepEqual(
      backend
        .filter((e) => e.backendCall?.route === "mcp")
        .map((e) => e.backendCall?.tool ?? e.backendCall?.operation),
      f.calls,
    );
    assert.ok(backend.some((e) => e.backendCall?.route === "instructions"));
    assert.ok(
      backend.every((e) => Number.isSafeInteger(e.metadata?.elapsedMs)),
    );
  } finally {
    await f.close();
  }
});

const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) =>
    signal.aborted
      ? resolve()
      : signal.addEventListener("abort", () => resolve(), { once: true }),
  );

test("member Stop during inference cancels the model, publishes nothing, reports no failure and is never replayed", async () => {
  const f = await fixture({ progress: true });
  const stages: any[] = [];
  let completions = 0;
  try {
    f.enqueue("Research");
    const worker = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      modelMs: 10000,
      statusMs: 25,
      onDiagnostic: (event) => stages.push(event),
      complete: async (_context, signal) => {
        completions++;
        f.stop();
        await aborted(signal);
        return "Do not publish";
      },
    });
    const started = performance.now();
    await worker.pollOnce();
    assert.ok(performance.now() - started < 2000);
    assert.equal(f.publications, 0);
    assert.equal(f.current.status, "cancelled");
    assert.ok(!f.calls.includes("coach_fail_request"));
    assert.ok(!f.calls.includes("coach_respond"));
    assert.ok(
      stages.some(
        (e) => e.stage === "cancelled" && e.metadata?.memberStop === 1,
      ),
    );
    assert.ok(!stages.some((e) => e.stage === "request-failed"));
    assert.equal(worker.state, "idle");
    // The stopped question is never picked up again.
    await worker.pollOnce();
    await worker.pollOnce();
    assert.equal(completions, 1);
    assert.equal(f.calls.filter((c) => c === "coach_claim_request").length, 1);
    // The worker is free for the member's next question.
    f.enqueue("Follow-up");
    const next = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      complete: async () => "Answer to the follow-up",
    });
    await next.pollOnce();
    assert.equal(f.publications, 1);
  } finally {
    await f.close();
  }
});

test("member Stop during the context read cancels that read before any inference", async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let entered!: () => void;
  const reading = new Promise<void>((r) => (entered = r));
  const f = await fixture({
    progress: true,
    holdContext: async () => {
      entered();
      await held;
    },
  });
  let completions = 0;
  try {
    f.enqueue("Research");
    const worker = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      statusMs: 25,
      complete: async () => {
        completions++;
        return "Do not publish";
      },
    });
    const poll = worker.pollOnce();
    await reading;
    f.stop();
    // The read is still held at the backend: the worker must not wait for it.
    const started = performance.now();
    await poll;
    assert.ok(performance.now() - started < 2000);
    assert.equal(completions, 0);
    assert.equal(f.publications, 0);
    assert.ok(!f.calls.includes("coach_fail_request"));
    assert.equal(worker.state, "idle");
  } finally {
    release();
    await f.close();
  }
});

test("a Stop that wins the race with the reply is settled, never an ambiguous publication", async () => {
  const f = await fixture({ progress: true, stopOnRespond: true });
  try {
    f.enqueue("Research");
    const worker = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      statusMs: 60000,
      complete: async () => "Finished just as the member stopped",
    });
    await worker.pollOnce();
    assert.equal(f.publications, 0);
    assert.equal(f.current.status, "cancelled");
    assert.ok(!f.calls.includes("coach_fail_request"));
    assert.equal(worker.state, "idle");
    assert.equal(worker.safeToReplace, true);
    // Not held back as an unresolved publication: the next question is answered
    // by this same worker.
    f.enqueue("Follow-up");
    await worker.pollOnce();
    assert.equal(f.calls.filter((c) => c === "coach_claim_request").length, 2);
  } finally {
    await f.close();
  }
});

for (const statusAnswer of ["error", "lost"] as const)
  test(`a status read that is ${statusAnswer === "error" ? "refused" : "lost"} never cancels work`, async () => {
    const f = await fixture({ progress: true, statusAnswer });
    try {
      f.enqueue("Research");
      const worker = new Worker({
        origin: f.origin,
        token: "synthetic-token",
        system: "Coach",
        statusMs: 10,
        complete: async (_context, signal) => {
          await new Promise((r) => setTimeout(r, 120));
          assert.equal(signal.aborted, false);
          return "Published answer";
        },
      });
      await worker.pollOnce();
      assert.ok(f.calls.filter((c) => c === "coach_request_status").length > 2);
      assert.equal(f.publications, 1);
      assert.equal(f.current.status, "completed");
    } finally {
      await f.close();
    }
  });

test("a real failure under the progress protocol is still reported as a failure", async () => {
  const f = await fixture({ progress: true });
  try {
    f.enqueue("Research");
    const worker = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      complete: async () => {
        throw new Error("PROVIDER_AUTH_FAILED");
      },
    });
    await assert.rejects(worker.pollOnce());
    assert.equal(f.current.status, "failed");
    assert.ok(f.calls.includes("coach_fail_request"));
  } finally {
    await f.close();
  }
});

test("provider dispatches and completed turns are reported in order as they happen", async () => {
  const f = await fixture({ progress: true });
  try {
    f.enqueue("Research");
    const worker = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      statusMs: 60000,
      complete: async (_c, _s, _p, _t, _r, budget) => {
        for (let turn = 0; turn < 3; turn++) {
          budget!.onProviderDispatch!();
          budget!.onProviderTurn!();
        }
        await new Promise((r) => setTimeout(r, 150));
        return "Answer";
      },
    });
    await worker.pollOnce();
    assert.deepEqual(f.progress, [
      { event: "provider_dispatch", ordinal: 1 },
      { event: "provider_turn", ordinal: 1 },
      { event: "provider_dispatch", ordinal: 2 },
      { event: "provider_turn", ordinal: 2 },
      { event: "provider_dispatch", ordinal: 3 },
      { event: "provider_turn", ordinal: 3 },
    ]);
    assert.equal(f.publications, 1);
  } finally {
    await f.close();
  }
});

test("a backend that does not advertise the protocol is never asked for status or progress", async () => {
  const f = await fixture();
  try {
    f.enqueue("Research");
    let hooks: unknown;
    const worker = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      statusMs: 5,
      complete: async (_c, _s, _p, _t, _r, budget) => {
        hooks = budget?.onProviderDispatch ?? budget?.onProviderTurn;
        await new Promise((r) => setTimeout(r, 80));
        return "Answer";
      },
    });
    await worker.pollOnce();
    assert.equal(hooks, undefined);
    assert.ok(!f.calls.includes("coach_request_status"));
    assert.ok(!f.calls.includes("coach_report_progress"));
    assert.equal(f.publications, 1);
  } finally {
    await f.close();
  }
});

test("a running worker writes its own greeting once from the persona alone and keeps it provisioned", async () => {
  const f = await fixture({ greeting: true });
  const prompts: { message: string; system: string; tools: number }[] = [];
  const worker = new Worker({
    origin: f.origin,
    token: "synthetic-token",
    system: "You are Sensei, a blunt strength coach.",
    pollMs: 60000,
    greetingMs: 40,
    complete: async (message, _signal, system, tools) => {
      prompts.push({ message, system, tools: tools.length });
      return (
        "Here you go:\n" +
        JSON.stringify({
          en: ["Sensei here. What are we fixing?", "Hey. What do you need?"],
          fr: ["Sensei. On travaille quoi ?"],
          xx: ["ignored"],
          de: ["synthetic-token leaks"],
        })
      );
    },
  });
  try {
    await worker.start();
    for (let i = 0; i < 100 && f.provisions.length < 3; i++)
      await new Promise((r) => setTimeout(r, 20));
    assert.ok(f.provisions.length >= 3);
    // Written once; refreshes re-send the same words.
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].tools, 0);
    assert.match(
      prompts[0].system,
      /^You are Sensei, a blunt strength coach\./,
    );
    assert.match(prompts[0].system, /know nothing about that member/);
    assert.doesNotMatch(prompts[0].message, /member_|request_id/);
    for (const provision of f.provisions) {
      assert.match(provision.instance_id, /^[0-9a-f-]{36}$/);
      assert.deepEqual(provision.greetings, [
        { language: "en", text: "Sensei here. What are we fixing?" },
        { language: "en", text: "Hey. What do you need?" },
        { language: "fr", text: "Sensei. On travaille quoi ?" },
      ]);
    }
    // Presence is registered before the first greeting.
    assert.ok(
      f.calls.indexOf("coach_report_worker_presence") <
        f.calls.indexOf("coach_provision_greeting"),
    );
  } finally {
    await worker.stop();
    const settled = f.provisions.length;
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(f.provisions.length, settled);
    await f.close();
  }
});

for (const [name, options, output] of [
  ["an unusable model answer", { greeting: true }, "Hello! How can I help?"],
  ["a backend without the greeting tool", {}, '{"en":["Hi."]}'],
  ["an operator opt-out", { greeting: true }, '{"en":["Hi."]}'],
] as const)
  test(`${name} provisions no greeting`, async () => {
    const f = await fixture(options);
    let completions = 0;
    const worker = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      pollMs: 60000,
      ...(name === "an operator opt-out" ? { greeting: false } : {}),
      complete: async () => {
        completions++;
        return output;
      },
    });
    try {
      await worker.start();
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(f.provisions.length, 0);
      assert.equal(completions, name === "an unusable model answer" ? 1 : 0);
    } finally {
      await worker.stop();
      await f.close();
    }
  });

// Wall time is intentional: exercise the real worker and provider transport,
// not a fake clock or an injected immediate timeout. The model peer is local.
for (const stop of [false, true]) {
  test(
    `research crosses 25s at the worker gateway: ${stop ? "Stop" : "reply"}`,
    { timeout: 65000 },
    async (t) => {
      const { openProfileGateway } = await import("../src/sandbox/gateway.js");
      const { workerGatewayOptions } = await import(
        "../src/runtime/isolatedInvocation.js"
      );
      const f = await fixture({ leaseMs: 300000, progress: true });
      const home = await mkdtemp(tmpdir() + "/research-gateway-");
      const stages: string[] = [];
      let entered = 0,
        held = 0,
        remaining = 0,
        requests = 0;
      const provider = createServer(async (req, res) => {
        for await (const _ of req) {
        }
        requests++;
        entered = performance.now();
        const timer = setTimeout(() => {
          held = performance.now() - entered;
          if (stop) {
            f.stop();
          } else {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      role: "assistant",
                      content: "Synthetic research answer",
                    },
                    finish_reason: "stop",
                  },
                ],
              }),
            );
          }
        }, 26000);
        res.once("close", () => clearTimeout(timer));
      });
      try {
        await new Promise<void>((r) => provider.listen(0, "127.0.0.1", r));
        const store = new Store(home);
        await store.init();
        await store.save({
          ...store.publicConfig(),
          provider: {
            baseUrl: `http://127.0.0.1:${(provider.address() as any).port}/v1`,
            model: "fixture",
          },
          apiKey: "synthetic-provider-key",
        });
        f.enqueue("Synthetic research question");
        f.current.timeout_at = new Date(Date.now() + 300000).toISOString();
        const worker = new Worker({
          origin: f.origin,
          token: "synthetic-token",
          system: "Coach",
          complete: async (message, signal, prompt, tools, ref, budget) => {
            remaining = budget!.deadlineAt! - Date.now();
            const gateway = await openProfileGateway(
              store,
              signal,
              workerGatewayOptions(store, {
                prompt,
                tools,
                ref,
                budget,
                onDiagnostic: (e) => stages.push(e.stage),
              }),
            );
            try {
              const result = await gateway.handle({
                kind: "provider",
                body: {
                  model: "fixture",
                  messages: [{ role: "user", content: message }],
                  stream: false,
                },
              });
              return JSON.parse(result.body).choices[0].message.content;
            } finally {
              await gateway.close();
            }
          },
        });
        await worker.pollOnce();
        assert.equal(requests, 1);
        assert.ok(remaining > 260000 && remaining <= 270000);
        assert.ok(held > 25000);
        assert.ok(stages.includes("provider-dispatch"));
        // The same gateway boundary feeds the member's milestones: one real
        // dispatch, and a completed turn only when the provider answered.
        assert.deepEqual(f.progress, [
          { event: "provider_dispatch", ordinal: 1 },
          ...(stop ? [] : [{ event: "provider_turn", ordinal: 1 }]),
        ]);
        assert.equal(f.publications, stop ? 0 : 1);
        assert.equal(f.current.status, stop ? "cancelled" : "completed");
        assert.ok(!f.calls.includes("coach_fail_request"));
        if (!stop) assert.equal(f.history[1].text, "Synthetic research answer");
        t.diagnostic(
          `provider held ${Math.round(held)}ms; settled ${Math.round(performance.now() - entered)}ms after dispatch; worker remaining ${remaining}ms; replies ${f.publications}`,
        );
      } finally {
        provider.closeAllConnections();
        await new Promise((r) => provider.close(r));
        await f.close();
        await rm(home, { recursive: true, force: true });
      }
    },
  );
}

test("main-chat research has a minutes-scale aggregate deadline and explicit shorter modelMs still wins", async () => {
  const f = await fixture({ leaseMs: 300000 });
  const original = AbortSignal.timeout;
  const seen: number[] = [];
  AbortSignal.timeout = ((ms: number) => {
    seen.push(ms);
    return original(ms);
  }) as typeof AbortSignal.timeout;
  try {
    const make = (modelMs?: number) =>
      new Worker({
        origin: f.origin,
        token: "synthetic-token",
        system: "Coach",
        modelMs,
        complete: async () => "Bounded reply",
      });
    f.enqueue("Default budget");
    await make().pollOnce();
    assert.ok(seen.some((ms) => ms > 150000 && ms <= 270000));
    seen.length = 0;
    f.enqueue("Short override");
    await make(1000).pollOnce();
    assert.ok(seen.includes(1000));
    assert.equal(f.publications, 2);
  } finally {
    AbortSignal.timeout = original;
    await f.close();
  }
});

test("main-chat model deadline is clamped below a short lease with publication reserve", async () => {
  const f = await fixture({ leaseMs: 30000 });
  const original = AbortSignal.timeout;
  const seen: number[] = [];
  AbortSignal.timeout = ((ms: number) => {
    seen.push(ms);
    return original(ms);
  }) as typeof AbortSignal.timeout;
  try {
    f.enqueue("Short lease");
    await new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      complete: async (_context, _signal, _system, _tools, _ref, budget) => {
        assert.ok(budget);
        assert.ok(budget.deadlineAt! - Date.now() > 17000);
        assert.ok(budget.deadlineAt! - Date.now() < 18000);
        assert.deepEqual(budget.readBudget?.(), { used: 0, limit: 0 });
        return "Bounded reply";
      },
    }).pollOnce();
    assert.ok(seen.some((ms) => ms > 17000 && ms < 18000));
    assert.equal(f.publications, 1);
  } finally {
    AbortSignal.timeout = original;
    await f.close();
  }
});

test("model deadline includes time spent discovering read tools", async () => {
  const f = await fixture({ discoveryDelayMs: 80 });
  const original = AbortSignal.timeout;
  let timeoutStarted = 0;
  let observedDeadline = 0;
  let discoveryElapsed = 0;
  AbortSignal.timeout = ((ms: number) => {
    if (ms === 1000) timeoutStarted = Date.now();
    return original(ms);
  }) as typeof AbortSignal.timeout;
  try {
    f.enqueue("Delayed discovery");
    await new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      modelMs: 1000,
      complete: async (_context, _signal, _system, _tools, _ref, budget) => {
        discoveryElapsed = Date.now() - timeoutStarted;
        observedDeadline = budget?.deadlineAt ?? 0;
        return "Bounded reply";
      },
    }).pollOnce();
    assert.equal(f.publications, 1);
    assert.ok(timeoutStarted);
    assert.ok(discoveryElapsed >= 70);
    assert.ok(observedDeadline <= timeoutStarted + 1010);
  } finally {
    AbortSignal.timeout = original;
    await f.close();
  }
});

test("stop fences a non-cooperative late model until its invocation settles without publishing", async () => {
  const f = await fixture();
  let enter!: () => void;
  const entered = new Promise<void>((r) => (enter = r));
  let finish!: (s: string) => void;
  const worker = new Worker({
    origin: f.origin,
    token: "synthetic-token",
    system: "Coach",
    complete: async () => {
      enter();
      return new Promise<string>((r) => (finish = r));
    },
  });
  try {
    f.enqueue("Cancel me");
    const pending = worker.pollOnce();
    pending.catch(() => {});
    await entered;
    const stopped = worker.stop();
    await pending.catch(() => {});
    assert.equal(worker.safeToReplace, false);
    assert.equal(worker.stopConfirmed, false);
    finish("Late response");
    await Promise.race([
      stopped,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("stop did not settle")), 200),
      ),
    ]);
    assert.equal(worker.stopConfirmed, true);
    assert.equal(f.publications, 0);
  } finally {
    finish?.("Late");
    await worker.stop();
    await f.close();
  }
});

test("context attachments fail closed before inference", async () => {
  const f = await fixture();
  let called = false;
  try {
    f.enqueue("photo");
    f.current.attachment_count = 1;
    const w = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      vision: true,
      complete: async () => {
        called = true;
        return "no";
      },
    });
    await assert.rejects(w.pollOnce(), /CONTEXT_REJECTED/);
    assert.equal(called, false);
    assert.equal(f.publications, 0);
  } finally {
    await f.close();
  }
});
test("expired original timeout is never reset by claiming or reconnecting", async () => {
  const f = await fixture();
  try {
    f.enqueue("stale");
    f.current.timeout_at = new Date(0).toISOString();
    const w = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      complete: async () => {
        throw new Error("must not run");
      },
    });
    await assert.rejects(w.pollOnce(), /LEASE_EXPIRED/);
    assert.equal(f.publications, 0);
  } finally {
    await f.close();
  }
});
test("duplicate concurrent poll is one claim and publication", async () => {
  const f = await fixture();
  try {
    f.enqueue("once");
    const w = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      complete: async () => "one",
    });
    await Promise.all([w.pollOnce(), w.pollOnce(), w.pollOnce()]);
    assert.equal(f.publications, 1);
    assert.equal(f.calls.filter((c) => c === "coach_claim_request").length, 1);
  } finally {
    await f.close();
  }
});

test("ambiguous publication is never failed or republished after restart", async () => {
  const f = await fixture({ dropReply: true });
  try {
    f.enqueue("once");
    const make = () =>
      new Worker({
        origin: f.origin,
        token: "synthetic-token",
        system: "Coach",
        complete: async () => "Persisted before disconnect",
      });
    await assert.rejects(make().pollOnce());
    assert.equal(f.publications, 1);
    assert.equal(f.calls.includes("coach_fail_request"), false);
    await make().pollOnce();
    assert.equal(f.publications, 1);
  } finally {
    await f.close();
  }
});
test("mismatched lease generation rejects context before model invocation", async () => {
  const f = await fixture({ rejectFence: true });
  try {
    f.enqueue("stale claim");
    let calls = 0;
    const w = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      complete: async () => {
        calls++;
        return "no";
      },
    });
    await assert.rejects(w.pollOnce(), /CONTEXT_REJECTED/);
    assert.equal(calls, 0);
    assert.equal(f.publications, 0);
  } finally {
    await f.close();
  }
});
test("actual Pi adapter connects authorized context to persisted synthetic-backend reply and followup", async () => {
  const { complete } = await import("../src/runtime/piAdapter.js");
  const f = await fixture();
  const observed: string[] = [];
  const model = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const b = JSON.parse(raw);
    observed.push(JSON.stringify(b.messages.at(-1).content));
    res.setHeader("Content-Type", "text/event-stream");
    res.end(
      "data: " +
        JSON.stringify({
          id: "model",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                content: "Synthetic Pi coaching feedback",
              },
              finish_reason: null,
            },
          ],
        }) +
        "\n\ndata: " +
        JSON.stringify({
          id: "model",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        }) +
        "\n\ndata: [DONE]\n\n",
    );
  });
  await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
  try {
    const make = () =>
      new Worker({
        origin: f.origin,
        token: "synthetic-token",
        system: "Coach",
        complete: (context, signal, system) =>
          complete(
            {
              baseUrl: `http://127.0.0.1:${(model.address() as any).port}/v1`,
              model: "synthetic",
              apiKey: "synthetic-key",
            },
            system,
            context,
            signal,
          ),
      });
    f.enqueue("Review my run");
    await make().pollOnce();
    assert.equal(f.history[1].text, "Synthetic Pi coaching feedback");
    f.enqueue("More detail");
    await make().pollOnce();
    assert.ok(observed[1].includes("Synthetic Pi coaching feedback"));
    assert.equal(f.publications, 2);
  } finally {
    model.closeAllConnections();
    await new Promise((r) => model.close(r));
    await f.close();
  }
});

test("worker offers negotiated media only inside claimed request budget", async () => {
  const f = await fixture({ data: true });
  let exposed: any;
  try {
    f.enqueue("original photo");
    // Discovery/tool lifetime also applies to an ordinary text request.
    f.current.attachment_count = 0;
    const w = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      vision: true,
      complete: async (context, signal, system, tools) => {
        exposed = tools;
        assert.ok(context.includes("Request data capabilities"));
        return "Synthetic authorized image reply";
      },
    });
    await w.pollOnce();
    assert.deepEqual(
      exposed.map((t: any) => t.name),
      ["coach_read_media", "katafit_rest_request"],
    );
    assert.equal(f.publications, 1);
    const callCount = f.calls.length;
    await assert.rejects(
      exposed[0].execute("late", { media_ref: "opaque-original" }),
      /READ_UNAVAILABLE/,
    );
    assert.equal(f.calls.length, callCount);
  } finally {
    await f.close();
  }
});
test("request model deadline fences a non-cooperative completion without publication", async () => {
  const f = await fixture();
  let finish: ((text: string) => void) | undefined;
  const worker = new Worker({
    origin: f.origin,
    token: "synthetic-token",
    system: "Coach",
    modelMs: 30,
    complete: async () =>
      new Promise<string>((r) => {
        finish = r;
      }),
  });
  try {
    f.enqueue("Timeout proof");
    await assert.rejects(worker.pollOnce(), /CANCELLED|Timeout|abort/i);
    finish?.("Late ignored response");
    assert.equal(f.publications, 0);
    assert.equal(f.current.status, "failed");
  } finally {
    finish?.("Late");
    await worker.stop();
    await f.close();
  }
});

test("safe worker failure reaches fenced backend and Studio logs survives idle", async () => {
  const { SafeError } = await import("../src/runtime/errors.js");
  const f = await fixture();
  const dir = await mkdtemp(tmpdir() + "/coach-worker-logs-");
  const store = new Store(dir);
  await store.init();
  await store.save({
    ...store.publicConfig(),
    origin: f.origin,
    token: "synthetic-token",
    apiKey: "synthetic-provider",
  });
  f.enqueue("PRIVATE question");
  const app = await admin(store, 0, async () => {
    throw new SafeError("PROVIDER_CONTEXT_LIMIT", { status: 400 });
  });
  const headers = {
    Authorization: "Bearer " + store.secrets.admin,
    Origin: app.origin,
    "Content-Type": "application/json",
  };
  try {
    await fetch(app.origin + "/api/run", {
      method: "POST",
      headers,
      body: "{}",
    });
    for (let i = 0; i < 200 && f.current.status !== "failed"; i++)
      await new Promise((r) => setTimeout(r, 10));
    assert.equal(f.current.failure.code, "PROVIDER_CONTEXT_LIMIT");
    assert.match(f.current.failure.message, /context window/);
    assert.equal(f.current.failure.lease_generation, 1);
    const logs = await (
      await fetch(app.origin + "/api/logs", { headers })
    ).json();
    assert.ok(
      logs.entries.some(
        (e: any) => e.stage === "context-read" && e.metadata.bytes > 0,
      ),
    );
    const failed = logs.entries.find((e: any) => e.stage === "request-failed");
    assert.equal(failed.code, "PROVIDER_CONTEXT_LIMIT");
    assert.ok(failed.ref);
    assert.ok(!JSON.stringify(logs).includes("PRIVATE"));
    // The default backoff is 10s; test direct idle transition separately below.
    const events: any[] = [];
    const worker = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      complete: async () => {
        throw new SafeError("PROVIDER_AUTH_FAILED");
      },
      onDiagnostic: (e) => events.push(e),
    });
    f.enqueue("Second question");
    await assert.rejects(worker.pollOnce());
    await worker.pollOnce();
    await worker.pollOnce();
    assert.equal(worker.state, "idle");
    assert.equal(worker.lastError?.code, "PROVIDER_AUTH_FAILED");
    assert.equal(events.filter((e) => e.stage === "idle").length, 1);
    await worker.stop();
  } finally {
    await app.close();
    await f.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("synthetic in-process Pi adapter rejection is correlated through worker failure and authenticated logs", async () => {
  const f = await fixture();
  const dir = await mkdtemp(tmpdir() + "/coach-wire-diagnostics-");
  const provider = createServer((req, res) => {
    req.resume();
    res.writeHead(429, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        error: {
          code: "insufficient_quota",
          message: "PRIVATE upstream echoed context",
        },
      }),
    );
  });
  await new Promise<void>((r) => provider.listen(0, "127.0.0.1", r));
  const store = new Store(dir);
  await store.init();
  await store.save({
    ...store.publicConfig(),
    origin: f.origin,
    token: "synthetic-token",
    apiKey: "synthetic-key",
    provider: {
      baseUrl: `http://127.0.0.1:${(provider.address() as any).port}/v1`,
      model: "synthetic",
    },
  });
  // Explicit synthetic adapter seam, not installed default isolated execution.
  const app = await admin(store, 0, (...args) => complete(...args));
  const headers = {
    Authorization: "Bearer " + store.secrets.admin,
    Origin: app.origin,
    "Content-Type": "application/json",
  };
  try {
    f.enqueue("x".repeat(60000));
    await fetch(app.origin + "/api/run", {
      method: "POST",
      headers,
      body: "{}",
    });
    for (let i = 0; i < 200 && f.current.status !== "failed"; i++)
      await new Promise((r) => setTimeout(r, 10));
    assert.equal(f.current.failure.code, "PROVIDER_QUOTA_EXCEEDED");
    const data = await (
      await fetch(app.origin + "/api/logs", { headers })
    ).json();
    const failure = data.entries.find((e: any) => e.stage === "request-failed");
    const payload = data.entries.find(
      (e: any) => e.stage === "provider-payload",
    );
    assert.ok(payload, "actual serialized provider payload metadata is logged");
    assert.equal(payload.ref, failure.ref);
    assert.ok(payload.metadata.bytes > 60000);
    assert.equal(payload.metadata.limit, 1048576);
    assert.equal(payload.metadata.totalLimit, 50331648);
    assert.equal(failure.metadata.status, 429);
    assert.ok(!JSON.stringify(data).includes("PRIVATE"));
  } finally {
    await app.close();
    await f.close();
    provider.closeAllConnections();
    await new Promise<void>((r) => provider.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
});

for (const mismatch of ["code", "generation"] as const) {
  test(`failure readback ${mismatch} mismatch is warning, not confirmed failure`, async () => {
    const f = await fixture({ failureMismatch: mismatch });
    const events: any[] = [];
    const worker = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      complete: async () => {
        throw new Error("MODEL_FAILED");
      },
      onDiagnostic: (e) => events.push(e),
    });
    try {
      f.enqueue("Synthetic failure");
      await assert.rejects(worker.pollOnce(), /MODEL_FAILED/);
      assert.equal(
        events.some((e) => e.stage === "failure-reported"),
        false,
      );
      assert.equal(
        events.find((e) => e.stage === "failure-report-unverified")?.level,
        "warn",
      );
    } finally {
      await worker.stop();
      await f.close();
    }
  });
}

for (const code of [
  "LEASE_LOST",
  "MEMORY_NOT_AUTHORIZED",
  "CREDENTIAL_REJECTED",
])
  for (const after of [0, 1])
    test(`worker memory authority ${code} after ${after} recalls prevents later disclosure`, async () => {
      const f = await fixture({ memoryDenial: { code, after } });
      let inference = 0,
        laterInference = 0;
      const worker = new Worker({
        origin: f.origin,
        token: "synthetic-token",
        system: "Coach",
        complete: async (_context, signal, _system, tools) => {
          inference++;
          if (after) {
            try {
              await tools
                .find((t) => t.name === "coach_memory_search")!
                .execute("search", { query: "morning training" }, signal);
            } catch {}
            if (!signal.aborted) laterInference++;
          }
          return "Should not be published";
        },
      });
      try {
        f.enqueue("Memory question");
        await assert.rejects(worker.pollOnce());
        assert.equal(inference, after);
        assert.equal(laterInference, 0);
        assert.equal(f.publications, 0);
      } finally {
        await worker.stop();
        await f.close();
      }
    });

test("worker inference waits for the shared admission slot held by autonomy", async () => {
  const { Admission } = await import("../src/runtime/admission.js");
  const f = await fixture();
  const admission = new Admission();
  let calls = 0;
  try {
    let release!: () => void;
    const held = admission.run(
      "autonomy",
      undefined,
      () => new Promise<void>((r) => (release = r)),
    );
    const worker = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      admission,
      complete: async () => {
        calls++;
        return "Synthetic admission reply.";
      },
    });
    f.enqueue("How was my meal?");
    const poll = worker.pollOnce();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(calls, 0, "no inference while autonomy holds the slot");
    release();
    await held;
    await poll;
    assert.equal(calls, 1);
    assert.equal(f.publications, 1);
    assert.equal(admission.busy, false);
  } finally {
    await f.close();
  }
});
function upgradeGate() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

test("manual reservation drains a backend-accepted claim still reported idle without replay", async () => {
  const claimed = upgradeGate(),
    release = upgradeGate();
  const f = await fixture({
    holdClaim: async () => {
      claimed.resolve();
      await release.promise;
    },
  });
  const worker = new Worker({
    origin: f.origin,
    token: "synthetic-token",
    system: "Coach",
    complete: async () => "One accepted reply",
  });
  try {
    await worker.pollOnce();
    assert.equal(worker.state, "idle");
    f.enqueue("Accepted before admission");
    const poll = worker.pollOnce();
    await claimed.promise;
    assert.equal(worker.state, "idle");
    assert.equal(f.current.status, "claimed");
    assert.equal(worker.reserveForManualUpdate(), true);
    const drain = worker.drainForUpdate();
    await assert.rejects(worker.pollOnce(), /CANCELLED/);
    assert.equal(f.publications, 0);
    release.resolve();
    await drain;
    await poll;
    assert.equal(f.publications, 1);
    assert.equal(f.current.status, "completed");
    assert.equal(f.calls.filter((c) => c === "coach_claim_request").length, 1);
    assert.equal(worker.safeToReplace, true);
    assert.equal(worker.lastError, null);
  } finally {
    release.resolve();
    worker.releaseUpdateQuiesce();
    await worker.stop();
    await f.close();
  }
});

for (const cancel of [false, true])
  test(`busy manual queue ${cancel ? "cancels without aborting accepted work and resumes claims" : "drains accepted work before one installation"}`, async () => {
    const { Updates } = await import("../src/update/updates.js");
    const receiptEntered = upgradeGate(),
      receiptRelease = upgradeGate();
    let receiptReads = 0;
    const f = await fixture({
      holdReceipt: async () => {
        if (cancel && ++receiptReads === 1) {
          receiptEntered.resolve();
          await receiptRelease.promise;
        }
      },
    });
    const home = await mkdtemp(tmpdir() + "/coach-busy-manual-queue-");
    const store = new Store(home);
    await store.init();
    await store.save({
      ...store.publicConfig(),
      origin: f.origin,
      token: "synthetic-token",
      apiKey: "synthetic-key",
    });
    const entered = upgradeGate(),
      release = upgradeGate(),
      installed = upgradeGate();
    let applications = 0,
      inferences = 0;
    const updates = new Updates(
      "a".repeat(40),
      async () => {
        applications++;
        installed.resolve();
      },
      fetch,
      undefined,
      async () => {},
    );
    updates.latest = "b".repeat(40);
    updates.checkedAt = Date.now();
    updates.manualRestartSupported = true;
    const app = await admin(
      store,
      0,
      async (_provider, _system, _context, signal) => {
        if (++inferences === 1) {
          entered.resolve();
          await release.promise;
          assert.equal(signal.aborted, false);
        }
        return "Synthetic accepted reply";
      },
      undefined,
      updates,
    );
    const headers = {
      Authorization: "Bearer " + store.secrets.admin,
      Origin: app.origin,
      "Content-Type": "application/json",
    };
    const post = (path: string, body: unknown) =>
      fetch(app.origin + path, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    try {
      f.enqueue("Accepted work");
      assert.equal((await post("/api/run", {})).status, 200);
      await entered.promise;
      const queued = await post("/api/update/apply", {
        sha: updates.latest,
        confirm: true,
      });
      assert.equal(queued.status, 202);
      const admission = await queued.json();
      assert.equal(applications, 0);
      assert.equal(f.publications, 0);
      const duplicate = await post("/api/update/apply", {
        sha: updates.latest,
        confirm: true,
      });
      assert.equal(duplicate.status, 202);
      assert.equal((await duplicate.json()).id, admission.id);
      assert.equal(
        (await post("/api/update/check", {})).status,
        409,
        "queued pin cannot be replaced by a fresh source check",
      );
      const refreshed = await (
        await fetch(app.origin + "/api/update", { headers })
      ).json();
      assert.equal(refreshed.manualQueue.id, admission.id);
      assert.equal(refreshed.manualQueue.phase, "waiting-worker");
      if (cancel) {
        assert.equal(
          (await post("/api/update/cancel", { id: "wrong" })).status,
          409,
        );
        const cancelled = await post("/api/update/cancel", {
          id: admission.id,
        });
        assert.equal(cancelled.status, 200);
        assert.equal((await cancelled.json()).manualQueue.phase, "cancelled");
      }
      release.resolve();
      const until = Date.now() + 7000;
      while (Number(f.publications) !== 1 && Date.now() < until)
        await new Promise((r) => setTimeout(r, 10));
      assert.equal(f.publications, 1);
      if (!cancel) {
        await Promise.race([
          installed.promise,
          new Promise((_, reject) => {
            const t = setTimeout(
              () => reject(new Error("drain timeout")),
              2000,
            );
            t.unref();
          }),
        ]);
        assert.equal(applications, 1);
        assert.equal(inferences, 1);
        assert.equal(
          f.calls.filter((c) => c === "coach_claim_request").length,
          1,
        );
      } else {
        assert.equal(applications, 0);
        // Publication precedes canonical receipt verification. Keep that read
        // pending while new work arrives, as it can on a slower CI runner.
        while (receiptReads !== 1 && Date.now() < until)
          await new Promise((r) => setTimeout(r, 10));
        assert.equal(receiptReads, 1);
        await receiptEntered.promise;
        f.enqueue("New work after cancellation");
        receiptRelease.resolve();
        const resumeUntil = Date.now() + 7000;
        while (f.publications !== 2 && Date.now() < resumeUntil)
          await new Promise((r) => setTimeout(r, 10));
        assert.equal(f.publications, 2);
        assert.equal(inferences, 2);
      }
    } finally {
      release.resolve();
      receiptRelease.resolve();
      await app.close();
      await f.close();
      await rm(home, { recursive: true, force: true });
    }
  });

test("lost manual POST is observed as the same queue without replaying confirmation or work", async () => {
  const { Updates } = await import("../src/update/updates.js");
  const f = await fixture();
  const home = await mkdtemp(tmpdir() + "/coach-lost-manual-queue-");
  const store = new Store(home);
  await store.init();
  await store.save({
    ...store.publicConfig(),
    origin: f.origin,
    token: "synthetic-token",
    apiKey: "synthetic-key",
  });
  const entered = upgradeGate(),
    release = upgradeGate(),
    preparing = upgradeGate(),
    prepared = upgradeGate(),
    installed = upgradeGate();
  let applications = 0,
    preparations = 0;
  const updates = new Updates(
    "a".repeat(40),
    async () => {
      applications++;
      installed.resolve();
    },
    fetch,
    undefined,
    async () => {
      preparations++;
      preparing.resolve();
      await prepared.promise;
    },
  );
  updates.latest = "b".repeat(40);
  updates.checkedAt = Date.now();
  updates.manualRestartSupported = true;
  const app = await admin(
    store,
    0,
    async (_provider, _system, _context, signal) => {
      entered.resolve();
      await release.promise;
      assert.equal(signal.aborted, false);
      return "One accepted reply";
    },
    undefined,
    updates,
  );
  const headers = {
    Authorization: "Bearer " + store.secrets.admin,
    Origin: app.origin,
    "Content-Type": "application/json",
  };
  try {
    f.enqueue("Accepted before lost POST");
    assert.equal(
      (
        await fetch(app.origin + "/api/run", {
          method: "POST",
          headers,
          body: "{}",
        })
      ).status,
      200,
    );
    await entered.promise;
    const transport = new AbortController();
    const posting = fetch(app.origin + "/api/update/apply", {
      method: "POST",
      headers,
      signal: transport.signal,
      body: JSON.stringify({ sha: updates.latest, confirm: true }),
    });
    await preparing.promise;
    transport.abort();
    await assert.rejects(posting, /abort/i);
    prepared.resolve();
    let queue;
    for (let i = 0; i < 100; i++) {
      queue = (
        await (await fetch(app.origin + "/api/update", { headers })).json()
      ).manualQueue;
      if (queue) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(queue.phase, "waiting-worker");
    assert.equal(queue.persistence, "process-local");
    assert.equal(preparations, 1);
    assert.equal(applications, 0);
    const reread = (
      await (await fetch(app.origin + "/api/update", { headers })).json()
    ).manualQueue;
    assert.equal(reread.id, queue.id);
    assert.equal(reread.sha, updates.latest);
    release.resolve();
    await Promise.race([
      installed.promise,
      new Promise((_, reject) => {
        const t = setTimeout(
          () => reject(new Error("lost response drain timeout")),
          3000,
        );
        t.unref();
      }),
    ]);
    assert.equal(applications, 1);
    assert.equal(preparations, 1);
    assert.equal(f.publications, 1);
    assert.equal(f.calls.filter((c) => c === "coach_claim_request").length, 1);
  } finally {
    prepared.resolve();
    release.resolve();
    await app.close();
    await f.close();
    await rm(home, { recursive: true, force: true });
  }
});

for (const advertised of [false, true]) {
  test(`model tools report once only with dispatch advertisement (${advertised})`, async () => {
    const f = await fixture({
      progress: true,
      toolProgress: advertised,
      data: true,
    });
    const worker = new Worker({
      origin: f.origin,
      token: "synthetic-token",
      system: "Coach",
      vision: true,
      complete: async (_c, signal, _p, tools, _r, budget) => {
        assert.equal(
          f.progress.filter((p) => p.event === "tool_dispatch").length,
          0,
        );
        budget!.onProviderDispatch!();
        budget!.onProviderTurn!();
        const tool = tools!.find((t) => t.name === "coach_read_media")!;
        assert.ok(tool);
        for (let i = 0; i < 2; i++) {
          await tool
            .execute(`call-${i}`, { media_ref: `synthetic-${i}` }, signal)
            .catch(() => {});
          assert.equal(
            f.progress.filter((p) => p.event === "tool_dispatch").length,
            advertised ? 1 : 0,
          );
        }
        return "Final answer";
      },
    });
    try {
      f.enqueue("Question without a special trigger");
      await worker.pollOnce();
      assert.equal(f.publications, 1);
    } finally {
      await worker.stop();
      await f.close();
    }
  });
}

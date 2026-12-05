import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "../dist/worker/runner.js";
import { complete } from "../dist/runtime/piAdapter.js";
import {
  closeServer,
  isExtraction,
  memoryBackendEnabled,
  startBackend,
} from "./helpers/memory-backend.js";
import { answer, toolCall } from "./helpers/continuity.js";

// Member chat journey against the REAL backend (services, MCP router, Mongo
// replica set) and the compiled Worker with the real Pi adapter. Only the model
// peer is synthetic: a loopback provider that takes real time per turn. Wall
// time is the point of this file: no fake clock, no shortened lease, no
// injected timeout. Opt-in like every other paired gate.

const listen = async (server: Server) => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as any).port}`;
};
const since = (t: number) => Math.round(performance.now() - t);

/** Loopback hop between the Worker and the backend: observes, holds, drops. */
async function startHop(target: string) {
  const state = {
    calls: [] as { tool: string; args: any; at: number }[],
    dropping: false,
    dropped: 0,
    hold: undefined as undefined | ((tool: string, args: any) => Promise<void>),
  };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    let message: any;
    try {
      message = raw ? JSON.parse(raw) : undefined;
    } catch {}
    const tool = message?.params?.name ?? message?.method ?? req.method;
    const args = message?.params?.arguments;
    if (state.dropping) {
      state.dropped++;
      req.socket.destroy();
      return;
    }
    state.calls.push({ tool, args, at: performance.now() });
    try {
      await state.hold?.(tool, args);
      const upstream = await fetch(target + req.url, {
        method: req.method,
        headers: Object.fromEntries(
          Object.entries(req.headers).filter(
            ([name]) =>
              !["host", "content-length", "connection"].includes(name),
          ) as [string, string][],
        ),
        ...(raw ? { body: raw } : {}),
      });
      const body = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, {
        "content-type": upstream.headers.get("content-type") ?? "text/plain",
      });
      res.end(body);
    } catch {
      req.socket.destroy();
    }
  });
  return {
    origin: await listen(server),
    state,
    close: () => closeServer(server),
  };
}

type Turn = { hold: number; reply: string | { tool: string; args: unknown } };

/** Synthetic OpenAI-compatible provider that really waits before each turn. */
async function startTimedProvider(
  script: (question: string, results: number, body: any) => Turn,
) {
  const requests: {
    question: string;
    results: number;
    at: number;
    settled?: "answered" | "aborted";
    ms?: number;
  }[] = [];
  const server = createServer(async (req, res: ServerResponse) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const text = JSON.stringify(body.messages);
    if (isExtraction(body)) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(answer(JSON.stringify({ proposals: [] })));
      return;
    }
    // The current request, never an earlier question quoted in the history.
    let question = text.includes("Write that greeting twice")
      ? "greeting"
      : "?";
    for (const message of body.messages) {
      if (message.role !== "user") continue;
      const content =
        typeof message.content === "string"
          ? message.content
          : (message.content ?? []).map((p: any) => p.text ?? "").join("");
      try {
        const asked = JSON.parse(content)?.request?.message;
        if (typeof asked === "string")
          question = /Q-[a-z-]+/.exec(asked)?.[0] ?? question;
      } catch {}
    }
    const results = body.messages.filter((m: any) => m.role === "tool").length;
    const entry: (typeof requests)[number] = {
      question,
      results,
      at: performance.now(),
    };
    requests.push(entry);
    const turn = script(question, results, body);
    const timer = setTimeout(() => {
      entry.settled = "answered";
      entry.ms = since(entry.at);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        typeof turn.reply === "string"
          ? answer(turn.reply)
          : toolCall(
              turn.reply.tool,
              turn.reply.args,
              `call-${requests.length}`,
            ),
      );
    }, turn.hold);
    res.once("close", () => {
      if (entry.settled) return;
      clearTimeout(timer);
      entry.settled = "aborted";
      entry.ms = since(entry.at);
    });
  });
  return {
    origin: await listen(server),
    requests,
    close: () => closeServer(server),
  };
}

async function journey() {
  const b = await startBackend();
  const { db, service, ObjectId } = b;
  const llm = b.require.resolve("./core/llm");
  b.require.cache[llm] = {
    id: llm,
    filename: llm,
    loaded: true,
    exports: {
      createChatCompletion() {
        throw new Error("No hosted model in this harness");
      },
    },
  } as any;
  const coach = b.require("./core/coach");
  const reads = b.require("./core/externalCoachRead");
  const member = new ObjectId();
  await db.collection("users").insertOne({
    _id: member,
    display_name: "Synthetic member",
    timezone: "UTC",
    external_coach_agent: { enabled: true },
  });
  await db.collection("activities").insertOne({
    user_id: member,
    type: "workout",
    status: "completed",
    name: "Synthetic squat session",
    completed_at: new Date(Date.now() - 86400000),
    created_at: new Date(Date.now() - 86400000),
    data: {},
  });
  const credential = await service.createCredential(String(member), {
    name: "Synthetic Sensei",
    scopes: [...service.DEFAULT_SCOPES, "userdata:read", "history:read"],
  });
  await reads.putGrant(String(member), {
    credential_id: String(credential.credential.id),
    scopes: ["userdata:read", "history:read"],
    allow_pre_membership_history: false,
    allow_original_media: false,
    communications_kinds: [],
    expires_in_days: 30,
  });
  const hop = await startHop(b.origin);
  const ask = async (text: string) => {
    const started = performance.now();
    const result = await coach.askCoach(String(member), text, [], {
      clientRequestId: `journey-${new ObjectId()}`,
    });
    return { ...result, ms: since(started) };
  };
  const row = async (id: string) =>
    (await coach.getCoachConversation(String(member))).find(
      (m: any) => m.role === "user" && m.external_request_id === id,
    );
  const stored = (id: string) =>
    db.collection("external_coach_requests").findOne({ _id: new ObjectId(id) });
  /** What the member's chat shows, sampled; one entry per visible change. */
  const observe = (id: string) => {
    const seen: { at: number; view: string; stop: boolean }[] = [];
    const started = performance.now();
    let running = true;
    const sample = async () => {
      const message = await row(id);
      const p = message?.research_progress;
      const view = [
        message?.delivery_status,
        ...(p
          ? [p.stage, `turn=${p.turn}`, `reads=${p.reads}`, p.read_kind ?? ""]
          : []),
      ]
        .filter(Boolean)
        .join(" ");
      if (seen.at(-1)?.view !== view)
        seen.push({
          at: since(started),
          view,
          stop: message?.member_can_stop === true,
        });
    };
    const loop = (async () => {
      while (running) {
        await sample();
        await sleep(250);
      }
    })();
    return {
      seen,
      async end() {
        running = false;
        await loop;
        await sample();
        return seen;
      },
    };
  };
  const until = async (what: string, check: () => unknown, ms = 30000) => {
    const started = performance.now();
    for (;;) {
      if (await check()) return since(started);
      if (since(started) > ms) throw new Error(`Timed out waiting for ${what}`);
      await sleep(50);
    }
  };
  return {
    b,
    db,
    service,
    member,
    credential,
    hop,
    ask,
    row,
    stored,
    observe,
    until,
    conversation: () => coach.getCoachConversation(String(member)),
    async close() {
      await hop.close();
      await b.close();
    },
  };
}

function startWorker(
  origin: string,
  token: string,
  provider: string,
  states: string[],
) {
  const worker = new Worker({
    origin,
    token,
    system: "You are Synthetic Sensei, a concise strength coach.",
    pollMs: 1000,
    onState: (state) => states.push(state),
    complete: (context, signal, system, tools, _ref, budget) =>
      complete(
        {
          baseUrl: provider + "/v1",
          model: "synthetic",
          apiKey: "synthetic-provider-key-12345",
        },
        system,
        context,
        signal,
        tools,
        budget,
      ),
  });
  return worker;
}

const GREETINGS = JSON.stringify({
  en: ["Synthetic Sensei here. What are we working on?"],
  fr: ["Synthetic Sensei. On travaille quoi ?"],
});

test(
  "member chat journey: instant Coach greeting, >120s multi-turn research with truthful milestones through a transport outage, Stop during inference and during the context read, no replay",
  { skip: !memoryBackendEnabled, timeout: 600000 },
  async (t) => {
    const j = await journey();
    const HOLD = [45000, 45000, 40000];
    const provider = await startTimedProvider((question, results) => {
      if (question === "greeting") return { hold: 0, reply: GREETINGS };
      if (question === "Q-research")
        return results === 0
          ? {
              hold: HOLD[0],
              reply: { tool: "coach_list_activities", args: {} },
            }
          : results === 1
            ? { hold: HOLD[1], reply: { tool: "coach_read_profile", args: {} } }
            : {
                hold: HOLD[2],
                reply: "Synthetic research answer after three turns.",
              };
      if (question === "Q-stop-inference")
        return { hold: 90000, reply: "Never published." };
      if (question === "Q-follow-up")
        return { hold: 0, reply: "Synthetic follow-up answer." };
      return { hold: 0, reply: "Unexpected request." };
    });
    const states: string[] = [];
    const worker = startWorker(
      j.hop.origin,
      j.credential.token,
      provider.origin,
      states,
    );
    const { hop, db } = j;
    const callsFor = (id: string, tool: string) =>
      hop.state.calls.filter(
        (c) => c.tool === tool && c.args?.request_id === id,
      ).length;
    try {
      await worker.start();

      // 1. Hello: the Coach's own prepared words, at once, with no work queued.
      await j.until("the Coach's greeting to be provisioned", () =>
        db.collection("external_coach_greetings").countDocuments(),
      );
      const claims = () =>
        hop.state.calls.filter((c) => c.tool === "coach_claim_request").length;
      const claimsBefore = claims();
      const hello = await j.ask("Hello!");
      assert.equal(hello.queued, false);
      assert.equal(
        hello.reply,
        "Synthetic Sensei here. What are we working on?",
      );
      assert.ok(hello.ms < 2000, `greeting took ${hello.ms}ms`);
      assert.deepEqual(
        hello.conversation.map((m: any) => [
          m.role,
          m.source,
          m.agent_name,
          m.reply_kind,
        ]),
        [
          ["user", undefined, undefined, undefined],
          [
            "coach",
            "external_agent",
            "Synthetic Sensei",
            "provisioned_greeting",
          ],
        ],
      );
      const greeted = await j.stored(hello.request.id);
      assert.equal(greeted.current_day_capture, undefined);
      assert.equal(greeted.claimed_by, undefined);
      // The worker polls every second and is never offered the hello.
      await sleep(2500);
      assert.equal(claims(), claimsBefore);
      assert.equal(
        provider.requests.filter((r) => r.question !== "greeting").length,
        0,
      );
      t.diagnostic(
        `greeting answered in ${hello.ms}ms from the provisioned Coach greeting`,
      );

      // 2. Research that outlasts two minutes across three bounded turns.
      const research = await j.ask("Q-research Compare my last four weeks.");
      assert.equal(research.queued, true);
      const id = research.request.id;
      const asked = performance.now();
      const view = j.observe(id);
      const dispatched = (n: number) => () =>
        provider.requests.filter((r) => r.question === "Q-research").length >=
        n;
      await j.until("the first provider dispatch", dispatched(1), 20000);
      // Mid-research transport outage: every worker call fails for 12 seconds.
      await j.until("the second provider dispatch", dispatched(2), 60000);
      await sleep(5000);
      hop.state.dropping = true;
      await sleep(12000);
      hop.state.dropping = false;
      const outage = hop.state.dropped;
      assert.ok(outage >= 3, `only ${outage} calls were dropped`);
      assert.equal((await j.row(id)).delivery_status, "working");
      await j.until(
        "the research reply",
        async () => (await j.row(id))?.delivery_status === "completed",
        150000,
      );
      const elapsed = since(asked);
      const seen = await view.end();
      for (const entry of seen)
        t.diagnostic(`member view +${entry.at}ms: ${entry.view}`);
      assert.ok(elapsed > 120000, `research took only ${elapsed}ms`);
      const done = await j.stored(id);
      assert.equal(done.status, "completed");
      assert.equal(
        done.reply_text,
        "Synthetic research answer after three turns.",
      );
      assert.equal(done.lease_generation, 1);
      assert.equal(done.retry_count, 0);
      assert.equal(done.timeout_at - done.created_at, 300000);
      assert.equal(done.expanded_read_calls, 2);
      // Every bounded provider turn was answered, none retried, none over two minutes.
      const turns = provider.requests.filter(
        (r) => r.question === "Q-research",
      );
      assert.deepEqual(
        turns.map((r) => [r.results, r.settled]),
        [
          [0, "answered"],
          [1, "answered"],
          [2, "answered"],
        ],
      );
      assert.ok(turns.every((r) => r.ms! < 120000));
      // The member saw each real event and nothing else: the view changed only
      // when something happened, never on a clock.
      const views = seen.map((entry) => entry.view);
      const order = [
        "working provider_dispatch turn=1 reads=0",
        "working provider_dispatch turn=2 reads=1",
        "working provider_dispatch turn=3 reads=2",
        "completed",
      ];
      let cursor = -1;
      for (const expected of order) {
        const at = views.indexOf(expected, cursor + 1);
        assert.ok(
          at > cursor,
          `missing or out of order: ${expected} in ${JSON.stringify(views)}`,
        );
        cursor = at;
      }
      assert.ok(views.length <= 14, `view churned: ${JSON.stringify(views)}`);
      for (const [index, hold] of HOLD.entries()) {
        const entry = seen.find((e) => e.view === order[index])!;
        const next = seen[seen.indexOf(entry) + 1];
        // Each dispatch stayed on screen for its whole provider turn.
        assert.ok(
          next.at - entry.at > hold - 3000,
          `${entry.view} lasted ${next.at - entry.at}ms`,
        );
        assert.equal(entry.stop, true);
      }
      const progress = await db
        .collection("external_coach_request_progress")
        .findOne({ _id: done._id });
      assert.deepEqual(
        [progress.lease_generation, progress.event, progress.ordinal],
        [1, "provider_turn", 3],
      );
      t.diagnostic(
        `research answered after ${elapsed}ms; provider turns ${turns.map((r) => r.ms).join("/")}ms; ${outage} worker calls dropped during the outage`,
      );

      // 3. Stop during inference: the provider call is really cancelled.
      const stopping = await j.ask("Q-stop-inference Research something long.");
      const sid = stopping.request.id;
      await j.until(
        "the member to see the dispatch",
        async () =>
          (await j.row(sid))?.research_progress?.stage === "provider_dispatch",
        20000,
      );
      const stoppedAt = performance.now();
      assert.deepEqual(await j.service.stopRequest(String(j.member), sid), {
        status: "cancelled",
      });
      const call = provider.requests.find(
        (r) => r.question === "Q-stop-inference",
      )!;
      const aborted = await j.until(
        "the provider call to be cancelled",
        () => call.settled,
        10000,
      );
      assert.equal(call.settled, "aborted");
      assert.ok(aborted < 6000, `provider cancelled after ${aborted}ms`);
      await j.until(
        "the worker to go idle",
        () => worker.state === "idle",
        10000,
      );
      t.diagnostic(
        `Stop during inference: provider call cancelled ${since(stoppedAt)}ms after Stop`,
      );

      // 4. Stop during the context read: cancelled before any inference.
      let holding = false;
      let release!: () => void;
      const released = new Promise<void>((r) => (release = r));
      const context = await j.ask("Q-stop-context Research something else.");
      const cid = context.request.id;
      hop.state.hold = async (tool, args) => {
        if (tool !== "coach_read_context" || args?.request_id !== cid) return;
        holding = true;
        await released;
      };
      await j.until("the context read to be in flight", () => holding, 20000);
      const contextStop = performance.now();
      assert.deepEqual(await j.service.stopRequest(String(j.member), cid), {
        status: "cancelled",
      });
      const idle = await j.until(
        "the worker to abandon the context read",
        () => worker.state === "idle",
        10000,
      );
      assert.ok(idle < 6000, `worker idle after ${idle}ms`);
      release();
      hop.state.hold = undefined;
      t.diagnostic(
        `Stop during context read: worker idle ${since(contextStop)}ms after Stop, read still held at the backend hop`,
      );

      // 5. The same worker answers the next question.
      const follow = await j.ask("Q-follow-up And now?");
      await j.until(
        "the follow-up reply",
        async () =>
          (await j.row(follow.request.id))?.delivery_status === "completed",
        30000,
      );

      // Nothing from either stopped attempt was published, failed or replayed.
      await sleep(3000);
      for (const [stoppedId, name] of [
        [sid, "Q-stop-inference"],
        [cid, "Q-stop-context"],
      ] as const) {
        const request = await j.stored(stoppedId);
        assert.equal(request.status, "cancelled");
        assert.equal(request.lease_generation, 2);
        assert.equal(request.reply_text, undefined);
        assert.equal(request.failure_code ?? null, null);
        assert.equal(request.retry_count, 0);
        assert.equal(callsFor(stoppedId, "coach_respond"), 0);
        assert.equal(callsFor(stoppedId, "coach_fail_request"), 0);
        assert.equal(
          provider.requests.filter((r) => r.question === name).length,
          name === "Q-stop-inference" ? 1 : 0,
        );
        assert.deepEqual(
          [
            (await j.row(stoppedId)).delivery_status,
            (await j.row(stoppedId)).member_can_stop,
          ],
          ["cancelled", false],
        );
      }
      assert.equal((await j.stored(cid)).context_read_at, undefined);
      const conversation = await j.conversation();
      assert.deepEqual(
        conversation
          .filter((m: any) => m.role === "coach")
          .map((m: any) => m.text),
        [
          "Synthetic Sensei here. What are we working on?",
          "Synthetic research answer after three turns.",
          "Synthetic follow-up answer.",
        ],
      );
    } finally {
      await worker.stop();
      await provider.close();
      await j.close();
    }
  },
);

test(
  "a saved shorter time limit still ends research early and is reported as a timeout, not a Stop",
  { skip: !memoryBackendEnabled, timeout: 180000 },
  async (t) => {
    const j = await journey();
    await j.db
      .collection("users")
      .updateOne(
        { _id: j.member },
        { $set: { "external_coach_agent.request_timeout_seconds": 30 } },
      );
    const provider = await startTimedProvider((question) =>
      question === "greeting"
        ? { hold: 0, reply: "no usable greeting" }
        : { hold: 90000, reply: "Never published." },
    );
    const states: string[] = [];
    const worker = startWorker(
      j.hop.origin,
      j.credential.token,
      provider.origin,
      states,
    );
    try {
      await worker.start();
      const asked = await j.ask(
        "Q-limited Research under a thirty second limit.",
      );
      const id = asked.request.id;
      const started = performance.now();
      await j.until(
        "the request to fail",
        async () =>
          ["failed", "timedout"].includes((await j.stored(id)).status),
        60000,
      );
      const request = await j.stored(id);
      assert.equal(request.timeout_at - request.created_at, 30000);
      assert.equal(request.status, "failed");
      assert.equal(request.failure_code, "PROVIDER_TIMEOUT");
      assert.equal(request.member_stop, undefined);
      assert.ok(since(started) < 30000);
      const call = provider.requests.find((r) => r.question === "Q-limited")!;
      await j.until(
        "the provider call to be cancelled",
        () => call.settled,
        5000,
      );
      assert.equal(call.settled, "aborted");
      t.diagnostic(
        `saved 30s limit: provider call cancelled after ${call.ms}ms, request failed ${since(started)}ms after asking`,
      );
    } finally {
      await worker.stop();
      await provider.close();
      await j.close();
    }
  },
);

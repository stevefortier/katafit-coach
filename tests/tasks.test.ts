import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Worker } from "../src/worker/runner.js";
import {
  parseTaskResult,
  TaskOutputError,
  verifyTaskInvalidation,
} from "../src/katafit/tasks.js";
import { taskFixture, names } from "./task-fixtures.js";

for (const reconcileTransport of ["hang", "drop"]) {
  test(`matching completion ACK releases the next task without ${reconcileTransport} reconcile`, async () => {
    const f = await taskFixture({ reconcileTransport });
    const w = new Worker({
      origin: f.origin,
      token: "worker-secret",
      system: "Coach",
      complete: async () => '{"text":"stored once"}',
    });
    try {
      const first = f.enqueue();
      const second = f.enqueue();
      await w.pollOnce();
      assert.equal(w.state, "task-result-stored");
      assert.equal(w.safeToReplace, true);
      await w.pollOnce();
      assert.equal(w.state, "task-result-stored");
      assert.deepEqual(
        f.saved.map((c) => c.task_id),
        [first.id, second.id],
      );
      assert.equal(
        f.calls.filter((c) => c.name === "coach_reconcile_task").length,
        0,
      );
      assert.equal(
        f.calls.filter((c) => c.name === "coach_read_task_receipt").length,
        0,
      );
      assert.equal(
        f.calls.filter((c) => c.name === "coach_fail_task").length,
        0,
      );
    } finally {
      await w.stop();
      await f.close();
    }
  });
}

test("lost completion ACK recovers exact metadata receipt without reconcile or replay", async () => {
  const f = await taskFixture({
    dropComplete: true,
    reconcileTransport: "hang",
  });
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"stored once"}',
  });
  try {
    const first = f.enqueue();
    const second = f.enqueue();
    await w.pollOnce();
    assert.equal(w.state, "task-result-stored");
    assert.equal(w.safeToReplace, true);
    assert.deepEqual(
      f.calls
        .filter((c) => c.name === "coach_read_task_receipt")
        .map((c) => c.args),
      [
        {
          protocol: "coach.tasks.v1",
          task_id: first.id,
          lease_generation: first.lease_generation,
        },
      ],
    );
    await w.pollOnce();
    assert.deepEqual(
      f.saved.map((c) => c.task_id),
      [first.id, second.id],
    );
    assert.equal(
      f.calls.filter(
        (c) => c.name === "coach_complete_task" && c.args.task_id === first.id,
      ).length,
      1,
    );
    assert.equal(
      f.calls.filter((c) => c.name === "coach_reconcile_task").length,
      0,
    );
    assert.equal(f.calls.filter((c) => c.name === "coach_fail_task").length, 0);
  } finally {
    await w.stop();
    await f.close();
  }
});

test("consumed exact completion ACK confirms publication without reconciliation", async () => {
  const f = await taskFixture({
    reconcileTransport: "hang",
    completionReceipt: (receipt: any) => ({
      ...receipt,
      task: { ...receipt.task, status: "consumed" },
      status: "consumed",
      consumed_at: receipt.completed_at,
    }),
  });
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"stored"}',
  });
  try {
    f.enqueue();
    await w.pollOnce();
    assert.equal(w.state, "task-publication-confirmed");
    assert.equal(w.safeToReplace, true);
    assert.equal(
      f.calls.filter((c) =>
        ["coach_read_task_receipt", "coach_reconcile_task"].includes(c.name),
      ).length,
      0,
    );
  } finally {
    await w.stop();
    await f.close();
  }
});

test("mismatched completion ACK cannot release pending identity when metadata is unavailable", async () => {
  const f = await taskFixture({
    receiptError: true,
    completionReceipt: (receipt: any) => ({
      ...receipt,
      task: {
        ...receipt.task,
        lease_generation: receipt.task.lease_generation + 1,
      },
    }),
  });
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"stored"}',
  });
  try {
    f.enqueue();
    f.enqueue();
    await assert.rejects(w.pollOnce(), /DELIVERY_UNVERIFIED/);
    await w.pollOnce();
    assert.equal(w.safeToReplace, false);
    assert.equal(w.incidents.length, 0);
    assert.equal(
      f.calls.filter((c) => c.name === "coach_claim_task").length,
      1,
    );
    assert.equal(
      f.calls.filter((c) => c.name === "coach_complete_task").length,
      1,
    );
    assert.equal(
      f.calls.filter((c) =>
        ["coach_reconcile_task", "coach_fail_task"].includes(c.name),
      ).length,
      0,
    );
  } finally {
    await w.stop();
    await f.close();
  }
});

test("terminal invalidation receipt requires exact identity, null completion evidence and bounded disposition", () => {
  const task = {
    id: "1".repeat(24),
    kind: "activity_followup",
    protocol: "coach.tasks.v1",
    schema_id: "coach.tasks.v1/activity_followup",
    requester_id: "2".repeat(24),
    owner_type: "personal",
    owner_id: "2".repeat(24),
    scope_generation: 2,
    requester_generation: 3,
    conversation_generation: 4,
    status: "claimed",
    lease_generation: 5,
    created_at: "2026-01-01T00:00:00.000Z",
    timeout_at: "2026-01-01T00:15:00.000Z",
    lease_expires_at: "2026-01-01T00:01:00.000Z",
  };
  const valid: any = {
    task: { ...task, status: "invalidated" },
    status: "invalidated",
    result_sha256: null,
    completed_at: null,
    consumed_at: null,
    failure_code: null,
    invalidation_code: "TASK_SOURCE_CHANGED",
    invalidated_at: "2026-01-01T00:00:30.000Z",
  };
  assert.equal(verifyTaskInvalidation(task, valid), valid);
  for (const [key, value] of Object.entries(valid.task)) {
    const changed = {
      ...valid.task,
      [key]: typeof value === "number" ? value + 1 : `${value}-mismatch`,
    };
    assert.throws(
      () => verifyTaskInvalidation(task, { ...valid, task: changed }),
      /DELIVERY_UNVERIFIED/,
      `reject changed retained task field ${key}`,
    );
    const missing = { ...valid.task };
    delete missing[key];
    assert.throws(
      () => verifyTaskInvalidation(task, { ...valid, task: missing }),
      /DELIVERY_UNVERIFIED/,
      `reject missing retained task field ${key}`,
    );
  }
  for (const key of Object.keys(valid)) {
    const missing = { ...valid };
    delete missing[key];
    assert.throws(
      () => verifyTaskInvalidation(task, missing),
      /DELIVERY_UNVERIFIED/,
      `reject missing receipt field ${key}`,
    );
  }
  const malformed = [
    { result_sha256: "0".repeat(64) },
    { completed_at: valid.invalidated_at },
    { consumed_at: valid.invalidated_at },
    { failure_code: "TASK_SOURCE_CHANGED" },
    { invalidation_code: null },
    { invalidation_code: "TASK_ROUTING_CHANGED" },
    { invalidated_at: null },
    { invalidated_at: "yesterday" },
    { invalidated_at: "2026-02-31T00:00:30.000Z" },
    { invalidated_at: "2026-01-01T00:00:30Z" },
    { invalidated_at: "2026-01-01T00:00:30.0Z" },
    { idempotent: false },
    { result: {} },
    { task: { ...valid.task, lease_generation: 6 } },
    {
      task: { ...valid.task, schema_id: "coach.tasks.v1/workout_suggestions" },
    },
    { task: { ...valid.task, created_at: "2026-01-01T00:00:01.000Z" } },
    { task: { ...valid.task, timeout_at: "2026-01-01T00:16:00.000Z" } },
    { task: { ...valid.task, lease_expires_at: null } },
  ];
  for (const patch of malformed)
    assert.throws(
      () => verifyTaskInvalidation(task, { ...valid, ...patch }),
      /DELIVERY_UNVERIFIED/,
    );
});
test("task output rejects backend-denied credential-shaped text locally", () => {
  for (const text of [
    "Bearer synthetic-unrelated-token",
    "kcoach_synthetic_other_token",
    "sk-abcdefghijklmnop",
  ])
    assert.throws(
      () => parseTaskResult("activity_followup", JSON.stringify({ text }), []),
      /OUTPUT_REJECTED/,
    );
});
test("decoded JSON credentials cannot hide behind escapes and become loggable schema errors", () => {
  for (const text of [
    '{"text":"\\u0042earer synthetic-secret"}',
    '{"text":"\\u006bcoach_synthetic_secret"}',
  ]) {
    assert.throws(
      () => parseTaskResult("activity_followup", text, []),
      (e: any) => e instanceof TaskOutputError && e.category === "SECURITY",
    );
  }
});
test("typed task accepts only an entire JSON code fence after raw and decoded credential screening", () => {
  const value = {
    activity_feedback: { reaction: "check", reply_worthwhile: true },
    general_advice: "Synthetic meal note.",
  };
  const fenced = `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
  assert.deepEqual(parseTaskResult("activity_reaction", fenced, []), value);
  for (const text of [
    `Here is the result:\n${fenced}`,
    `${fenced}\nExtra text`,
    `~~~json\n${JSON.stringify(value)}\n~~~`,
    `${fenced}\n${fenced}`,
  ])
    assert.throws(
      () => parseTaskResult("activity_reaction", text, []),
      (e: any) => e instanceof TaskOutputError && e.category === "JSON",
    );
  assert.throws(
    () =>
      parseTaskResult(
        "activity_followup",
        '```json\n{"text":"\\u006bcoach_synthetic_secret"}\n```',
        [],
      ),
    (e: any) => e instanceof TaskOutputError && e.category === "SECURITY",
  );
});
test("typed output explains the exact JSON, schema, and semantic rejection", () => {
  for (const [kind, text, category, reason] of [
    ["activity_followup", "not JSON", "JSON", /JSON|Unexpected|token/i],
    [
      "activity_followup",
      '{"text":"ok","extra":true}',
      "SCHEMA",
      /additionalProperties|extra/,
    ],
    [
      "activity_reaction",
      '{"activity_feedback":{"reaction":"flex","reply_worthwhile":false},"general_advice":"not silent"}',
      "SEMANTIC",
      /reply_worthwhile.*general_advice/,
    ],
  ] as const) {
    assert.throws(
      () => parseTaskResult(kind, text, []),
      (e: any) =>
        e instanceof TaskOutputError &&
        e.category === category &&
        reason.test(e.reason),
    );
  }
});
test("strict task output rejects whitespace-only, semantic silent mismatch and empty recommendations", () => {
  for (const [kind, value] of [
    ["activity_followup", { text: "   " }],
    [
      "activity_reaction",
      {
        activity_feedback: { reaction: "flex", reply_worthwhile: false },
        general_advice: "not silent",
      },
    ],
    [
      "activity_reaction",
      {
        activity_feedback: { reaction: "flex", reply_worthwhile: true },
        general_advice: "",
      },
    ],
    ["workout_suggestions", { recommendations: {} }],
  ])
    assert.throws(
      () => parseTaskResult(kind as string, JSON.stringify(value), []),
      /OUTPUT_REJECTED/,
    );
  assert.deepEqual(
    parseTaskResult("activity_followup", '{"text":"  OK  "}', []),
    { text: "OK" },
  );
});
test("activity reaction rejects nonempty day closeout assessment as repairable semantics", () => {
  const value = {
    activity_feedback: { reaction: "check", reply_worthwhile: true },
    general_advice: "Synthetic meal note.",
  };
  assert.throws(
    () =>
      parseTaskResult(
        "activity_reaction",
        JSON.stringify({
          ...value,
          day_closeout_meal_assessment: "  Synthetic day assessment.  ",
        }),
        [],
      ),
    (e: any) =>
      e instanceof TaskOutputError &&
      e.category === "SEMANTIC" &&
      e.reason.includes("day_closeout_meal_assessment") &&
      e.repairHint.includes("Omit day_closeout_meal_assessment"),
  );
  for (const assessment of [undefined, "", "   "]) {
    const candidate = {
      ...value,
      ...(assessment === undefined
        ? {}
        : {
            day_closeout_meal_assessment: assessment,
          }),
    };
    assert.deepEqual(
      parseTaskResult("activity_reaction", JSON.stringify(candidate), []),
      {
        ...value,
        ...(assessment === undefined
          ? {}
          : { day_closeout_meal_assessment: "" }),
      },
    );
  }
});
test("day closure rejects normalized empty prose as repairable semantics", () => {
  for (const field of [
    "general_advice",
    "day_closeout_meal_assessment",
  ] as const) {
    const value = {
      activity_feedback: { reaction: "check", reply_worthwhile: true },
      general_advice: "Synthetic evidence-bounded closeout.",
      day_closeout_meal_assessment: "Synthetic meal execution assessment.",
      [field]: "   ",
    };
    assert.throws(
      () => parseTaskResult("day_closure", JSON.stringify(value), []),
      (error: any) =>
        error instanceof TaskOutputError &&
        error.category === "SEMANTIC" &&
        error.reason.includes(field) &&
        error.repairHint.includes(field),
    );
  }
});
test("day closure mirrors backend written-prose guard without rejecting Unicode", () => {
  const base = {
    activity_feedback: { reaction: "check", reply_worthwhile: true },
    general_advice: "食事の記録が完了しました。",
    day_closeout_meal_assessment: "記録された食事の実行状況です。",
  };
  assert.deepEqual(
    parseTaskResult("day_closure", JSON.stringify(base), []),
    base,
  );
  for (const field of ["general_advice", "day_closeout_meal_assessment"]) {
    for (const prose of ["...", "✅", " — "]) {
      assert.throws(
        () =>
          parseTaskResult(
            "day_closure",
            JSON.stringify({ ...base, [field]: prose }),
            [],
          ),
        (error: any) =>
          error instanceof TaskOutputError &&
          error.category === "SEMANTIC" &&
          error.repairHint.includes(field),
      );
    }
  }
});
test("day closure accepts only the exact bounded structured result", () => {
  const result = parseTaskResult(
    "day_closure",
    JSON.stringify({
      activity_feedback: { reaction: "check", reply_worthwhile: true },
      general_advice: "  Synthetic closeout grounded in evidence.  ",
      day_closeout_meal_assessment: "  Synthetic meal assessment.  ",
      meal_recommendations: ["  Synthetic meal priority.  "],
      recovery_recommendations: ["  Synthetic recovery priority.  "],
    }),
    [],
  );
  assert.deepEqual(result, {
    activity_feedback: { reaction: "check", reply_worthwhile: true },
    general_advice: "Synthetic closeout grounded in evidence.",
    day_closeout_meal_assessment: "Synthetic meal assessment.",
    meal_recommendations: ["Synthetic meal priority."],
    recovery_recommendations: ["Synthetic recovery priority."],
  });
  for (const value of [
    {
      activity_feedback: { reaction: "check", reply_worthwhile: false },
      general_advice: "Synthetic closeout.",
      day_closeout_meal_assessment: "Synthetic assessment.",
    },
    {
      activity_feedback: { reaction: "check", reply_worthwhile: true },
      general_advice: "Synthetic closeout.",
    },
    {
      activity_feedback: { reaction: "check", reply_worthwhile: true },
      general_advice: "Synthetic closeout.",
      day_closeout_meal_assessment: "Synthetic assessment.",
      workout_directives: [],
    },
  ])
    assert.throws(
      () => parseTaskResult("day_closure", JSON.stringify(value), []),
      (error: any) =>
        error instanceof TaskOutputError && error.category === "SCHEMA",
    );
});
for (const outcome of ["corrected", "permanent", "meal", "workout"] as const) {
  test(`individual activity closeout guard: ${outcome}`, async () => {
    const f = await taskFixture({
      evidence: {
        timezone: "UTC",
        observations: [
          {
            label: "Activity",
            text:
              outcome === "workout"
                ? "Synthetic completed workout"
                : "Synthetic completed meal",
          },
        ],
        conversation: [],
      },
    });
    const valid = {
      activity_feedback: {
        reaction: outcome === "workout" ? "flex" : "check",
        reply_worthwhile: true,
      },
      general_advice: "Synthetic individual activity note.",
      ...(outcome === "meal"
        ? { meal_recommendations: ["Synthetic meal suggestion."] }
        : {}),
      ...(outcome === "workout"
        ? { recovery_recommendations: ["Synthetic recovery suggestion."] }
        : {}),
    };
    const bad = {
      ...valid,
      day_closeout_meal_assessment: "Synthetic day assessment.",
    };
    const prompts: string[] = [];
    const w = new Worker({
      origin: f.origin,
      token: "worker-secret",
      system: "Coach",
      complete: async (_context, _signal, system, tools) => {
        prompts.push(system!);
        assert.deepEqual(
          tools.map((t: any) => t.name),
          ["katafit_rest_request"],
        );
        assert.equal(f.saved.length, 0);
        return JSON.stringify(
          outcome === "permanent" ||
            (outcome === "corrected" && prompts.length === 1)
            ? bad
            : valid,
        );
      },
    });
    try {
      f.enqueue("activity_reaction");
      if (outcome === "permanent") {
        await assert.rejects(w.pollOnce(), { message: "TASK_OUTPUT_SEMANTIC" });
        assert.equal(f.saved.length, 0);
        assert.equal(
          f.calls.filter((c) => c.name === "coach_complete_task").length,
          0,
        );
        assert.deepEqual(
          f.calls
            .filter((c) => c.name === "coach_fail_task")
            .map((c) => c.args.code),
          ["TASK_INVALID_OUTPUT"],
        );
        assert.equal(
          f.calls.filter((c) => c.name === "coach_read_task_receipt").length,
          1,
        );
        assert.equal(w.state, "task-failure-reported");
      } else {
        await w.pollOnce();
        assert.deepEqual(
          f.saved.map((s) => s.result),
          [valid],
        );
        assert.equal(
          f.calls.filter((c) => c.name === "coach_complete_task").length,
          1,
        );
        assert.equal(
          f.calls.filter((c) => c.name === "coach_reconcile_task").length,
          0,
        );
        assert.equal(
          f.calls.filter((c) => c.name === "coach_fail_task").length,
          0,
        );
        assert.equal(w.state, "task-result-stored");
      }
      assert.equal(
        prompts.length,
        ["corrected", "permanent"].includes(outcome) ? 2 : 1,
      );
      assert.match(
        prompts[0],
        /individual activity.*Omit day_closeout_meal_assessment/,
      );
      if (prompts.length === 2) {
        assert.match(
          prompts[1],
          /Structural correction: Omit day_closeout_meal_assessment/,
        );
        assert.ok(!prompts[1].includes(bad.day_closeout_meal_assessment));
      }
    } finally {
      await w.stop();
      await f.close();
    }
  });
}
test("task context rejects evidence extras and byte overflow before inference", async () => {
  for (const evidence of [
    {
      timezone: "UTC",
      observations: [],
      conversation: [],
      provider_settings: {},
    },
    {
      timezone: "UTC",
      observations: [{ label: "activity", text: "x".repeat(4001) }],
      conversation: [],
    },
  ]) {
    const f = await taskFixture({ evidence });
    let calls = 0;
    const w = new Worker({
      origin: f.origin,
      token: "worker-secret",
      system: "Coach",
      complete: async () => {
        calls++;
        return '{"text":"bad"}';
      },
    });
    try {
      f.enqueue();
      await assert.rejects(w.pollOnce());
      assert.equal(calls, 0);
      assert.equal(f.saved.length, 0);
    } finally {
      await w.stop();
      await f.close();
    }
  }
});
test("invalid provider JSON is failed with fixed code and read back independently", async () => {
  const f = await taskFixture();
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => "not JSON",
  });
  try {
    f.enqueue();
    await assert.rejects(w.pollOnce());
    assert.equal(f.saved.length, 0);
    assert.deepEqual(
      f.calls
        .filter((c) => c.name === "coach_fail_task")
        .map((c) => c.args.code),
      ["TASK_INVALID_OUTPUT"],
    );
    assert.equal(
      f.calls.filter((c) => c.name === "coach_read_task_receipt").length,
      1,
    );
  } finally {
    await w.stop();
    await f.close();
  }
});
test("expired original task deadline rejects before provider", async () => {
  const f = await taskFixture();
  let calls = 0;
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => {
      calls++;
      return '{"text":"late"}';
    },
  });
  try {
    f.enqueue("activity_followup", { timeout_at: new Date(0).toISOString() });
    await assert.rejects(w.pollOnce());
    assert.equal(calls, 0);
  } finally {
    await w.stop();
    await f.close();
  }
});
test("model deadline bounds noncooperative task inference and reports provider failure", async () => {
  const f = await taskFixture();
  let finish!: (v: string) => void;
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    modelMs: 20,
    complete: async () => new Promise((r) => (finish = r)),
  });
  try {
    f.enqueue();
    await assert.rejects(
      Promise.race([
        w.pollOnce(),
        new Promise((_, reject) => {
          const t = setTimeout(() => reject(new Error("TEST_TIMEOUT")), 500);
          t.unref();
        }),
      ]),
      (e) => (e as Error).message !== "TEST_TIMEOUT",
    );
    assert.equal(f.saved.length, 0);
    assert.equal(w.lastError?.code, "PROVIDER_TIMEOUT");
    assert.equal(
      f.calls.find((c) => c.name === "coach_fail_task")?.args.code,
      "TASK_PROVIDER_FAILED",
    );
  } finally {
    finish?.('{"text":"late"}');
    await w.stop();
    await f.close();
  }
});
test("both busy queues alternate so tasks cannot starve main chat", async () => {
  const f = await taskFixture({ main: true });
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async (context) =>
      context.includes("generation_task") ? '{"text":"task"}' : "main reply",
  });
  try {
    f.enqueue();
    f.enqueue();
    f.enqueue();
    await w.pollOnce();
    await w.pollOnce();
    await w.pollOnce();
    assert.deepEqual(
      f.calls
        .filter((c) =>
          ["coach_claim_task", "coach_claim_request"].includes(c.name),
        )
        .map((c) => c.name),
      ["coach_claim_task", "coach_claim_request", "coach_claim_task"],
    );
  } finally {
    await w.stop();
    await f.close();
  }
});
test("dropped completion response reconciles original receipt without resubmit or failure", async () => {
  const f = await taskFixture({ dropComplete: true });
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"stored once"}',
  });
  try {
    f.enqueue();
    await w.pollOnce();
    assert.equal(w.state, "task-result-stored");
    assert.equal(f.saved.length, 1);
    assert.equal(
      f.calls.filter((c) => c.name === "coach_complete_task").length,
      1,
    );
    assert.equal(
      f.calls.filter((c) => c.name === "coach_read_task_receipt").length,
      1,
    );
    assert.ok(!f.calls.some((c) => c.name === "coach_fail_task"));
  } finally {
    await w.stop();
    await f.close();
  }
});
test("pre-write drop uses atomic resolution and then serves the unrelated queued identity", async () => {
  const f = await taskFixture();
  const original = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    if (
      init?.body &&
      JSON.parse(String(init.body)).params?.name === "coach_complete_task"
    )
      throw new TypeError("pre-write drop");
    return original(input, init);
  }) as typeof fetch;
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"generated"}',
  });
  const clock = Date.now;
  try {
    const first = f.enqueue();
    const second = f.enqueue();
    await w.pollOnce();
    Date.now = () => Date.parse(first.lease_expires_at) + 1;
    await w.pollOnce();
    Date.now = clock;
    await w.pollOnce();
    const claims = f.calls.filter((c) => c.name === "coach_claim_task");
    assert.deepEqual(claims.length, 2);
    assert.equal(
      f.calls.filter((c) => c.name === "coach_read_task_receipt").length,
      3,
    );
    assert.equal(
      f.calls.filter((c) => c.name === "coach_reconcile_task").length,
      1,
    );
    assert.equal(
      f.calls.filter((c) => c.name === "coach_read_task_context")[1]?.args
        .task_id,
      second.id,
    );
    assert.notEqual(first.id, second.id);
    assert.equal(f.saved.length, 0);
    assert.equal(
      f.calls.filter((c) => c.name === "coach_complete_task").length,
      0,
    );
    assert.equal(f.calls.filter((c) => c.name === "coach_fail_task").length, 0);
  } finally {
    Date.now = clock;
    globalThis.fetch = original;
    await w.stop();
    await f.close();
  }
});
test("late completion before authoritative resolution is stored, not retired by clock", async () => {
  const options: any = {};
  const f = await taskFixture(options);
  const original = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    if (
      init?.body &&
      JSON.parse(String(init.body)).params?.name === "coach_complete_task"
    )
      throw new TypeError("pre-write drop");
    return original(input, init);
  }) as typeof fetch;
  const clock = Date.now;
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"generated"}',
  });
  try {
    const first = f.enqueue();
    await w.pollOnce();
    options.onReconcile = (task: any) => {
      task.status = "completed";
      task.hash = createHash("sha256")
        .update(JSON.stringify({ text: "generated" }))
        .digest("hex");
      Date.now = () => Date.parse(first.lease_expires_at) + 1;
    };
    Date.now = () => Date.parse(first.lease_expires_at) + 1;
    await w.pollOnce();
    assert.equal(w.state, "task-result-stored");
    assert.equal(
      f.calls.filter((c) => c.name === "coach_claim_task").length,
      1,
    );
  } finally {
    Date.now = clock;
    globalThis.fetch = original;
    await w.stop();
    await f.close();
  }
});
test("pre-write drop with authoritative failure releases the task slot without a second write", async () => {
  const options: any = {};
  const f = await taskFixture(options);
  const fetchOriginal = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    if (
      init?.body &&
      JSON.parse(String(init.body)).params?.name === "coach_complete_task"
    )
      throw new TypeError("synthetic pre-write drop");
    return fetchOriginal(input, init);
  }) as typeof fetch;
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"generated"}',
  });
  try {
    const first = f.enqueue();
    f.enqueue();
    await w.pollOnce();
    assert.equal(w.state, "task-result-unknown");
    options.receipt = {
      task: { ...first, status: "failed" },
      status: "failed",
      failure_code: "TASK_PROVIDER_FAILED",
    };
    await w.pollOnce();
    assert.equal(w.state, "task-result-unverified");
    options.receipt = undefined;
    await w.pollOnce();
    assert.equal(
      f.calls.filter((c) => c.name === "coach_claim_task").length,
      2,
    );
    assert.equal(f.saved.length, 0);
    assert.ok(!f.calls.some((c) => c.name === "coach_fail_task"));
  } finally {
    globalThis.fetch = fetchOriginal;
    await w.stop();
    await f.close();
  }
});
test("authoritative expiry fence releases unrelated queued work without a second completion", async () => {
  const f = await taskFixture();
  const fetchOriginal = globalThis.fetch;
  const nowOriginal = Date.now;
  globalThis.fetch = (async (input, init) => {
    if (
      init?.body &&
      JSON.parse(String(init.body)).params?.name === "coach_complete_task"
    )
      throw new TypeError("synthetic pre-write drop");
    return fetchOriginal(input, init);
  }) as typeof fetch;
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"generated"}',
  });
  try {
    const first = f.enqueue();
    f.enqueue();
    await w.pollOnce();
    await w.pollOnce();
    assert.equal(
      f.calls.filter((c) => c.name === "coach_claim_task").length,
      1,
    );
    Date.now = () => Date.parse(first.lease_expires_at) + 1;
    await w.pollOnce();
    assert.equal(w.state, "task-result-unverified");
    Date.now = nowOriginal;
    await w.pollOnce();
    assert.equal(
      f.calls.filter((c) => c.name === "coach_claim_task").length,
      2,
    );
    assert.equal(f.saved.length, 0);
    assert.ok(!f.calls.some((c) => c.name === "coach_fail_task"));
  } finally {
    Date.now = nowOriginal;
    globalThis.fetch = fetchOriginal;
    await w.stop();
    await f.close();
  }
});
test("transient receipt read error does not clear uncertain completion", async () => {
  const options = { receiptError: true };
  const f = await taskFixture(options);
  const fetchOriginal = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    if (
      init?.body &&
      JSON.parse(String(init.body)).params?.name === "coach_complete_task"
    )
      throw new TypeError("synthetic pre-write drop");
    return fetchOriginal(input, init);
  }) as typeof fetch;
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"generated"}',
  });
  try {
    f.enqueue();
    f.enqueue();
    await assert.rejects(w.pollOnce(), /DELIVERY_UNVERIFIED/);
    await w.pollOnce();
    assert.equal(
      f.calls.filter((c) => c.name === "coach_claim_task").length,
      1,
    );
    assert.equal(w.state, "task-result-unknown");
    options.receiptError = false;
    await w.pollOnce();
    assert.equal(
      f.calls.filter((c) => c.name === "coach_claim_task").length,
      1,
    );
    assert.equal(w.state, "task-result-unknown");
    assert.equal(f.saved.length, 0);
  } finally {
    globalThis.fetch = fetchOriginal;
    await w.stop();
    await f.close();
  }
});
test("source denial isolates uncertain digest while queued tasks take priority over expired source", async () => {
  const options = {
    dropComplete: true,
    reconcileDenial: "TASK_SOURCE_CHANGED",
  };
  const f = await taskFixture(options);
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    isolationMs: 1,
    complete: async () => '{"text":"generated"}',
  });
  try {
    const first = f.enqueue();
    f.deny(first.id);
    await assert.rejects(w.pollOnce(), /DELIVERY_UNVERIFIED/);
    const second = f.enqueue();
    await w.pollOnce();
    assert.equal(w.incidents.length, 1);
    assert.equal(w.incidents[0].taskId, first.id);
    assert.match(w.incidents[0].digest, /^[0-9a-f]{64}$/);
    assert.equal(w.incidents[0].reason, "TASK_SOURCE_CHANGED");
    assert.equal(w.state, "task-result-stored");
    assert.equal(f.saved.length, 2);
    assert.equal(f.saved[1].task_id, second.id);
    await new Promise((r) => setTimeout(r, 2));
    await w.pollOnce();
    assert.equal(w.incidents.length, 1);
    assert.ok(
      f.calls.filter(
        (c) =>
          c.name === "coach_read_task_receipt" && c.args.task_id === first.id,
      ).length >= 2,
    );
    assert.equal(
      f.calls.filter(
        (c) => c.name === "coach_complete_task" && c.args.task_id === first.id,
      ).length,
      1,
    );
    assert.ok(!f.calls.some((c) => c.name === "coach_fail_task"));
  } finally {
    await w.stop();
    await f.close();
  }
});
test("an isolated result that stays denied is checked less and less often, never dropped", async () => {
  const { incidentCheckDelay } = await import("../src/worker/runner.js");
  assert.equal(incidentCheckDelay(60000, 1), 120000);
  assert.equal(incidentCheckDelay(60000, 4), 960000);
  assert.equal(incidentCheckDelay(60000, 20), 6 * 60 * 60 * 1000);
  const options = {
    dropComplete: true,
    reconcileDenial: "TASK_SOURCE_CHANGED",
  };
  const f = await taskFixture(options);
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    isolationMs: 20,
    complete: async () => '{"text":"generated"}',
  });
  const reads = () =>
    f.calls.filter((c) => c.name === "coach_read_task_receipt").length;
  try {
    const first = f.enqueue();
    f.deny(first.id);
    await assert.rejects(w.pollOnce(), /DELIVERY_UNVERIFIED/);
    assert.equal(w.incidents.length, 1);
    await new Promise((r) => setTimeout(r, 25));
    const before = reads();
    await w.pollOnce();
    assert.equal(reads(), before + 1);
    // The next check is 40 ms out: one interval later it is not due yet.
    await new Promise((r) => setTimeout(r, 25));
    await w.pollOnce();
    assert.equal(reads(), before + 1);
    await new Promise((r) => setTimeout(r, 25));
    await w.pollOnce();
    assert.equal(reads(), before + 2);
    assert.equal(w.incidents.length, 1);
  } finally {
    await w.stop();
    await f.close();
  }
});
test("transient reconcile error never isolates an unknown completion", async () => {
  const options = { dropComplete: true, receiptError: true };
  const f = await taskFixture(options);
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"generated"}',
  });
  try {
    f.enqueue();
    f.enqueue();
    await assert.rejects(w.pollOnce());
    await w.pollOnce();
    assert.equal(w.incidents.length, 0);
    assert.equal(
      f.calls.filter((c) => c.name === "coach_claim_task").length,
      1,
    );
  } finally {
    await w.stop();
    await f.close();
  }
});
test("isolated denial stays unknown past expiry and resolves only on restored authoritative receipt", async () => {
  const options: any = {
    dropComplete: true,
    reconcileDenial: "TASK_ROUTING_CHANGED",
  };
  const f = await taskFixture(options);
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    isolationMs: 1,
    complete: async () => '{"text":"generated"}',
  });
  try {
    const first = f.enqueue();
    f.deny(first.id);
    await assert.rejects(w.pollOnce());
    assert.equal(w.incidents.length, 1);
    assert.equal(w.incidents[0].reason, "TASK_ROUTING_CHANGED");
    await new Promise((r) => setTimeout(r, 2));
    await w.pollOnce();
    assert.equal(w.incidents.length, 1);
    options.reconcileDenial = undefined;
    await new Promise((r) => setTimeout(r, 2));
    await w.pollOnce();
    assert.equal(w.incidents.length, 0);
    assert.equal(
      f.calls.filter((c) => c.name === "coach_complete_task").length,
      1,
    );
    assert.ok(!f.calls.some((c) => c.name === "coach_fail_task"));
  } finally {
    await w.stop();
    await f.close();
  }
});
test("bounded incident capacity stops new typed claims rather than discarding uncertainty", async () => {
  const f = await taskFixture({
    dropComplete: true,
    reconcileDenial: "TASK_SOURCE_CHANGED",
  });
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"generated"}',
  });
  try {
    for (let i = 0; i < 33; i++) {
      const task = f.enqueue();
      f.deny(task.id);
    }
    for (let i = 0; i < 32; i++)
      await assert.rejects(w.pollOnce(), /DELIVERY_UNVERIFIED/);
    assert.equal(w.incidents.length, 32);
    await w.pollOnce();
    assert.equal(
      f.calls.filter((c) => c.name === "coach_claim_task").length,
      32,
    );
    assert.equal(f.saved.length, 32);
    assert.equal(w.incidents.length, 32);
    assert.ok(!f.calls.some((c) => c.name === "coach_fail_task"));
  } finally {
    await w.stop();
    await f.close();
  }
});
test("unknown completion outcome is reconciled on next poll without another completion", async () => {
  const options = { dropComplete: true, receiptError: true };
  const f = await taskFixture(options);
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"stored once"}',
  });
  try {
    f.enqueue();
    await assert.rejects(w.pollOnce());
    options.receiptError = false;
    await w.pollOnce();
    assert.equal(w.state, "task-result-stored");
    assert.equal(f.saved.length, 1);
    assert.equal(
      f.calls.filter((c) => c.name === "coach_complete_task").length,
      1,
    );
    assert.equal(
      f.calls.filter((c) => c.name === "coach_reconcile_task").length,
      0,
    );
    assert.equal(
      f.calls.filter((c) => c.name === "coach_read_task_receipt").length,
      2,
    );
    assert.ok(!f.calls.some((c) => c.name === "coach_fail_task"));
  } finally {
    await w.stop();
    await f.close();
  }
});
test("malformed claim identity never grants inference authority", async () => {
  for (const claim of [
    { id: "not-an-id" },
    { requester_id: "" },
    { scope_generation: -1 },
    { kind: "recipe" },
    { lease_generation: 0 },
    { owner_type: "public" },
    { provider_settings: { key: "no" } },
  ]) {
    const f = await taskFixture();
    let count = 0;
    const w = new Worker({
      origin: f.origin,
      token: "worker-secret",
      system: "Coach",
      complete: async () => {
        count++;
        return '{"text":"bad"}';
      },
    });
    try {
      f.enqueue("activity_followup", claim);
      await assert.rejects(w.pollOnce());
      assert.equal(count, 0);
      assert.ok(!f.calls.some((c) => c.name === "coach_read_task_context"));
    } finally {
      await w.stop();
      await f.close();
    }
  }
});
test("all task context identity and original deadline fields are fenced byte for byte", async () => {
  for (const field of [
    "id",
    "requester_id",
    "owner_type",
    "owner_id",
    "scope_generation",
    "requester_generation",
    "conversation_generation",
    "lease_generation",
    "created_at",
    "timeout_at",
    "lease_expires_at",
    "kind",
    "schema_id",
    "protocol",
  ]) {
    const f = await taskFixture({ contextTask: { [field]: "changed" } });
    let count = 0;
    const w = new Worker({
      origin: f.origin,
      token: "worker-secret",
      system: "Coach",
      complete: async () => {
        count++;
        return '{"text":"bad"}';
      },
    });
    try {
      f.enqueue();
      await assert.rejects(w.pollOnce());
      assert.equal(count, 0);
      assert.equal(f.saved.length, 0);
    } finally {
      await w.stop();
      await f.close();
    }
  }
});
test("missing any required task tool stays main-only without claiming tasks", async () => {
  for (const missing of names) {
    const f = await taskFixture({
      tools: names.filter((n) => n !== missing),
      main: true,
    });
    const w = new Worker({
      origin: f.origin,
      token: "worker-secret",
      system: "Coach",
      complete: async () => "legacy reply",
    });
    try {
      f.enqueue();
      await w.pollOnce();
      assert.equal(w.state, "reply-persisted");
      assert.ok(!f.calls.some((c) => c.name === "coach_claim_task"));
    } finally {
      await w.stop();
      await f.close();
    }
  }
});
test("task diagnostics distinguish stored result from a published main chat reply", async () => {
  const f = await taskFixture();
  const events: any[] = [];
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    onDiagnostic: (e) => events.push(e),
    complete: async () => '{"text":"stored"}',
  });
  try {
    f.enqueue();
    await w.pollOnce();
    assert.ok(events.some((e) => e.stage === "task-result-stored"));
    assert.ok(!events.some((e) => e.stage === "reply-persisted"));
  } finally {
    await w.stop();
    await f.close();
  }
});
test("stop fences noncooperative typed provider without late completion", async () => {
  const f = await taskFixture();
  let enter!: () => void;
  let finish!: (s: string) => void;
  const entered = new Promise<void>((r) => (enter = r));
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => {
      enter();
      return new Promise((r) => (finish = r));
    },
  });
  try {
    f.enqueue();
    const pending = w.pollOnce();
    pending.catch(() => {});
    await entered;
    await w.stop();
    finish('{"text":"late"}');
    await assert.rejects(pending);
    assert.equal(f.saved.length, 0);
    assert.ok(!f.calls.some((c) => c.name === "coach_complete_task"));
  } finally {
    finish?.('{"text":"late"}');
    await w.stop();
    await f.close();
  }
});
test("receipt digest mismatch stays unknown and never resubmits or downgrades", async () => {
  const f = await taskFixture({
    dropComplete: true,
    receiptHash: "f".repeat(64),
  });
  const w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"stored"}',
  });
  try {
    f.enqueue();
    await assert.rejects(w.pollOnce(), /DELIVERY_UNVERIFIED/);
    await w.pollOnce();
    assert.equal(f.saved.length, 1);
    assert.ok(!f.calls.some((c) => c.name === "coach_fail_task"));
  } finally {
    await w.stop();
    await f.close();
  }
});
test("malformed independent receipt cannot establish stored success", async () => {
  for (const receipt of [
    { completed_at: null },
    { failure_code: "TASK_PROVIDER_FAILED" },
    { consumed_at: "not-a-date" },
    { extra: "unexpected" },
  ]) {
    const f = await taskFixture({ dropComplete: true, receipt });
    const w = new Worker({
      origin: f.origin,
      token: "worker-secret",
      system: "Coach",
      complete: async () => '{"text":"stored"}',
    });
    try {
      f.enqueue();
      await assert.rejects(w.pollOnce(), /DELIVERY_UNVERIFIED/);
      assert.equal(f.saved.length, 1);
      assert.ok(!f.calls.some((c) => c.name === "coach_fail_task"));
    } finally {
      await w.stop();
      await f.close();
    }
  }
});
test("stop during completion uses independent live receipt transport", async () => {
  let stopped: Promise<void> | undefined;
  let w: Worker;
  const f = await taskFixture({
    dropComplete: true,
    onComplete: () => {
      stopped = w.stop();
    },
  });
  w = new Worker({
    origin: f.origin,
    token: "worker-secret",
    system: "Coach",
    complete: async () => '{"text":"stored"}',
  });
  try {
    f.enqueue();
    await w.pollOnce();
    await stopped;
    assert.equal(f.saved.length, 1);
    assert.equal(
      f.calls.filter((c) => c.name === "coach_read_task_receipt").length,
      1,
    );
    assert.ok(!f.calls.some((c) => c.name === "coach_fail_task"));
  } finally {
    await w.stop();
    await f.close();
  }
});
test("strict local schemas deny coerced numbers, unknown fields, enums, secrets and UTF8 overflow", () => {
  for (const [kind, value] of [
    [
      "workout_suggestions",
      {
        recommendations: {
          ["a".repeat(24)]: { summary: "", target_reps: "8" },
        },
      },
    ],
    [
      "workout_suggestions",
      {
        recommendations: {
          ["a".repeat(24)]: { summary: "", target_weight: 2001 },
        },
      },
    ],
    [
      "exercise_suggestions",
      { summary: "", reply_worthwhile: false, reactions: [], tool: "swap" },
    ],
    [
      "activity_reaction",
      {
        activity_feedback: { reaction: "muscle", reply_worthwhile: false },
        general_advice: "",
      },
    ],
    ["activity_followup", { text: "secret-marker" }],
    ["activity_followup", { text: "😀".repeat(7000) }],
  ])
    assert.throws(() =>
      parseTaskResult(kind as string, JSON.stringify(value), ["secret-marker"]),
    );
  for (const raw of [
    "null",
    '```json\n{"text":"ok"}\n``` extra text',
    '{"text":"ok","unknown":true}',
  ])
    assert.throws(() => parseTaskResult("activity_followup", raw, []));
});
test("an empty claim waits at the backend only when the backend offers it", async () => {
  for (const [claimWait, expected] of [
    [undefined, undefined],
    [5000, 4000],
    [1500, 1500],
  ] as const) {
    const f = await taskFixture(claimWait ? { claimWait } : {});
    const w = new Worker({
      origin: f.origin,
      token: "worker-secret",
      system: "Coach",
      complete: async () => '{"text":"generated"}',
    });
    try {
      await w.pollOnce();
      const claims = f.calls.filter((c) => c.name === "coach_claim_task");
      assert.equal(claims.length, 1);
      assert.equal(claims[0].args.wait_ms, expected);
      f.enqueue();
      await w.pollOnce();
      assert.equal(f.saved.length, 1);
    } finally {
      await w.stop();
      await f.close();
    }
  }
});
test("the next set's outcomes are returned only when the backend offers that result with this worker's schema", async () => {
  const { nextSetOutcomesContract } = await import(
    "../src/katafit/taskCatalog.js"
  );
  const { isQuickSetFeedback } = await import("../src/worker/runner.js");
  const offer = (result_schema: unknown) => [
    {
      name: "next_set_outcomes",
      kind: "exercise_suggestions",
      result_schema,
    },
  ];
  const evidence = {
    timezone: "UTC",
    conversation: [],
    observations: [
      {
        label: "Workout recommendations",
        text: "Also prepare the member's next set of this exercise (set_index 1, planned 20 x 8): return next_set_outcomes with that set_index.",
      },
      { label: "Eligible reaction targets", text: "[]" },
      {
        label: "Exercise",
        text: JSON.stringify({
          workout_exercise_id: "e",
          sets: [{ complete: true, repetitions: 8 }, { complete: false }],
        }),
      },
    ],
  };
  // No target is left to react to, but the review still prepares a set.
  assert.equal(isQuickSetFeedback("exercise_suggestions", evidence), true);
  const result = {
    summary: "",
    reply_worthwhile: false,
    reactions: [],
    next_set_outcomes: {
      set_index: 1,
      met: { reaction: "bullseye" },
      short: { reaction: "eyes", message: "{reps} at {weight}." },
    },
  };
  for (const [resultExtensions, named] of [
    [offer(nextSetOutcomesContract.result_schema), true],
    // A different schema under the same name is not this worker's contract.
    [offer({ type: "object" }), false],
    [undefined, false],
  ] as const) {
    const f = await taskFixture({
      ...(resultExtensions ? { resultExtensions } : {}),
      evidence,
      ...(named
        ? { context: { result_schema: nextSetOutcomesContract.result_schema } }
        : {}),
    });
    const w = new Worker({
      origin: f.origin,
      token: "worker-secret",
      system: "Coach",
      complete: async () => JSON.stringify(result),
    });
    try {
      f.enqueue("exercise_suggestions");
      if (named) await w.pollOnce();
      else await assert.rejects(w.pollOnce(), { code: "TASK_OUTPUT_SCHEMA" });
      const claims = f.calls.filter((c) => c.name === "coach_claim_task");
      assert.deepEqual(
        claims[0].args.result_extensions,
        named ? ["next_set_outcomes"] : undefined,
      );
      // Under the base contract the same output is not an accepted result.
      assert.equal(
        f.saved.some((saved: any) => saved.result?.next_set_outcomes),
        named,
      );
      if (named)
        assert.deepEqual(
          f.saved[0].result.next_set_outcomes,
          result.next_set_outcomes,
        );
    } finally {
      await w.stop();
      await f.close();
    }
  }
});
test("target_scope is negotiated as an exact additive variant for both suggestion task kinds", async () => {
  const catalog = await import("../src/katafit/taskCatalog.js");
  const cases = [
    {
      kind: "workout_suggestions",
      name: catalog.TARGET_SCOPE_WORKOUT_SUGGESTIONS,
      contract: catalog.targetScopeWorkoutSuggestionsContract,
      result: {
        recommendations: {
          ["a".repeat(24)]: {
            summary: "Reset pending work.",
            target_scope: "all_pending_working",
          },
        },
      },
    },
    {
      kind: "exercise_suggestions",
      name: catalog.TARGET_SCOPE_EXERCISE_SUGGESTIONS,
      contract: catalog.targetScopeExerciseSuggestionsContract,
      result: {
        summary: "Reset pending work.",
        reply_worthwhile: false,
        reactions: [],
        target_scope: "all_pending_working",
      },
    },
  ] as const;
  for (const item of cases) {
    const f = await taskFixture({
      resultExtensions: [
        {
          name: item.name,
          kind: item.kind,
          result_schema: item.contract.result_schema,
        },
      ],
      context: { result_schema: item.contract.result_schema },
    });
    const w = new Worker({
      origin: f.origin,
      token: "worker-secret",
      system: "Coach",
      complete: async () => JSON.stringify(item.result),
    });
    try {
      f.enqueue(item.kind);
      await w.pollOnce();
      assert.deepEqual(
        f.calls.find((call) => call.name === "coach_claim_task")?.args
          .result_extensions,
        [item.name],
      );
      assert.equal(f.saved.length, 1);
      assert.deepEqual(f.saved[0].result, item.result);
    } finally {
      await w.stop();
      await f.close();
    }
  }
});
test("an automatic set reaction is generated in one turn with no tools; anything else keeps them", async () => {
  const { isQuickSetFeedback } = await import("../src/worker/runner.js");
  const exercise = (complete: boolean) => ({
    label: "Exercise",
    text: JSON.stringify({
      workout_exercise_id: "e",
      sets: [{ complete, repetitions: 8 }],
    }),
  });
  const targets = (list: unknown[]) => ({
    label: "Eligible reaction targets",
    text: JSON.stringify(list),
  });
  const target = { target_event_key: "set-1", target_type: "set_completed" };
  const reaction = (extra: any[] = [], conversation: any[] = []) => ({
    timezone: "UTC",
    conversation,
    observations: [targets([target]), exercise(true), ...extra],
  });
  const user = {
    role: "user",
    text: "Should I add weight?",
    created_at: "2026-01-01T00:00:00.000Z",
  };
  const coach = {
    role: "coach",
    text: "Hold it.",
    created_at: "2026-01-01T00:00:01.000Z",
  };
  assert.equal(isQuickSetFeedback("exercise_suggestions", reaction()), true);
  assert.equal(
    isQuickSetFeedback("exercise_suggestions", reaction([], [user, coach])),
    true,
  );
  // A member message awaiting a reply.
  assert.equal(
    isQuickSetFeedback("exercise_suggestions", reaction([], [coach, user])),
    false,
  );
  // Initial guidance: nothing completed, or no set awaiting a reaction.
  assert.equal(
    isQuickSetFeedback("exercise_suggestions", {
      conversation: [],
      observations: [targets([target]), exercise(false)],
    }),
    false,
  );
  assert.equal(
    isQuickSetFeedback("exercise_suggestions", {
      conversation: [],
      observations: [targets([]), exercise(true)],
    }),
    false,
  );
  // History that was withheld or cut short can still be fetched.
  for (const note of [
    "Recent sessions were withheld from this evidence to fit its size budget: a missing recent_sessions does not mean there is no earlier history.",
    "Recent-session history reached its scan limit: an exercise may have older sessions that are not listed.",
  ])
    assert.equal(
      isQuickSetFeedback(
        "exercise_suggestions",
        reaction([{ label: "Exercise history", text: note }]),
      ),
      false,
    );
  assert.equal(isQuickSetFeedback("exercise_suggestions", {}), false);
  assert.equal(isQuickSetFeedback("workout_suggestions", reaction()), false);
  for (const [evidence, quick] of [
    [reaction(), true],
    [reaction([], [user]), false],
  ] as const) {
    const f = await taskFixture({ evidence });
    let seen: any;
    const w = new Worker({
      origin: f.origin,
      token: "worker-secret",
      system: "Coach",
      complete: async (_context, _signal, system, tools) => {
        seen = { system, tools };
        return JSON.stringify({
          summary: "Hold 50 lb for 10 controlled reps.",
          target_weight: 50,
          target_reps: 10,
          reply_worthwhile: true,
          reactions: [{ target_event_key: "set-1", reaction: "eyes" }],
        });
      },
    });
    try {
      f.enqueue("exercise_suggestions");
      await w.pollOnce();
      assert.equal(f.saved.length, 1);
      if (quick) {
        assert.equal(seen.tools.length, 0);
        assert.match(seen.system, /no tools are offered/);
      } else {
        assert.ok(seen.tools.length > 0);
        assert.doesNotMatch(seen.system, /no tools are offered/);
      }
    } finally {
      await w.stop();
      await f.close();
    }
  }
});
test("negotiated task lifecycle submits structured result once and accepts its matching ACK", async () => {
  const f = await taskFixture();
  let seen: any;
  const w = new Worker({
    origin: f.origin,
    token: "synthetic-worker-credential",
    system: "Saved Coach persona",
    complete: async (context, signal, system, tools) => {
      seen = { context, system, tools };
      return '{"text":"Steady progress."}';
    },
  });
  try {
    f.enqueue();
    await w.pollOnce();
    assert.equal(f.saved.length, 1);
    assert.deepEqual(f.saved[0].result, { text: "Steady progress." });
    assert.equal(
      f.calls.filter((c) => c.name === "coach_reconcile_task").length,
      0,
    );
    assert.deepEqual(
      seen.tools.map((t: any) => t.name),
      ["katafit_rest_request"],
    );
    assert.ok(seen.system.includes("Saved Coach persona"));
    assert.equal(w.state, "task-result-stored");
    assert.ok(!f.calls.some((c) => c.name === "coach_read_context"));
  } finally {
    await w.stop();
    await f.close();
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, type Browser, type Page } from "playwright-core";
import { Worker } from "../dist/worker/runner.js";
import { complete } from "../dist/runtime/piAdapter.js";
import {
  closeServer,
  memoryBackendEnabled,
  isExtraction,
  startBackend,
  startProvider,
} from "./helpers/memory-backend.js";

// Real Worker -> Pi -> synthetic loopback provider -> real MCP -> disposable
// replica-set backend. Optional actual member UI bundle uses authenticated
// routes, not injected conversation rows. Tool responses are held at transport.
const build = process.env.KATAFIT_MEMBER_UI_BUILD;
const evidence = process.env.KATAFIT_ACK_EVIDENCE;
const ACK = "I’m checking that for you. This may take a moment.";
const gate = () => {
  let release!: () => void;
  return {
    promise: new Promise<void>((r) => {
      release = r;
    }),
    release: () => release(),
  };
};
async function until(label: string, read: () => any, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await sleep(40);
  }
  throw new Error(`Timed out: ${label}`);
}

test(
  "first actual model tool dispatch acknowledges once before a slow result; direct answers, reload, reconnect and Stop",
  {
    skip: !memoryBackendEnabled,
    timeout: 120000,
  },
  async (t) => {
    // Never inherit real service credentials into this local-only fixture.
    for (const key of Object.keys(process.env)) {
      if (
        /KEY|SECRET|TOKEN|PASSWORD|CLERK|OPENAI|ANTHROPIC|GEMINI|AWS_|RESEND|PADDLE|SENTRY|DATABASE|MONGO(?!MS)|_URI$|_URL$/i.test(
          key,
        )
      )
        delete process.env[key];
    }
    process.env.JWT_SECRET = randomBytes(32).toString("hex");
    process.env.NODE_ENV = "test";
    const b = await startBackend();
    const { db, service, ObjectId } = b;
    const llm = b.require.resolve("./core/llm");
    b.require.cache[llm] = {
      id: llm,
      filename: llm,
      loaded: true,
      exports: {
        createChatCompletion() {
          throw new Error("No hosted model in synthetic qualification");
        },
      },
    } as any;
    const coach = b.require("./core/coach");
    const member = new ObjectId();
    await db.collection("users").insertOne({
      _id: member,
      display_name: "Synthetic member",
      timezone: "UTC",
      external_coach_agent: { enabled: true },
    });
    const credential = await service.createCredential(String(member), {
      name: "Synthetic Coach",
      scopes: [...service.DEFAULT_SCOPES, "userdata:read", "history:read"],
    });
    await b.require("./core/externalCoachRead").putGrant(String(member), {
      credential_id: String(credential.credential.id),
      scopes: ["userdata:read", "history:read"],
      allow_pre_membership_history: false,
      allow_original_media: false,
      communications_kinds: [],
      expires_in_days: 30,
    });
    const token = b
      .require("jsonwebtoken")
      .sign(
        { user_id: String(member), username: "synthetic-member" },
        process.env.JWT_SECRET,
        { expiresIn: "1h" },
      );
    b.app.get("/api/strategy/proposals", (_q: any, r: any) => r.json([]));
    b.app.use("/api", b.require("./routes/coach"));
    if (build) {
      b.app.get(["/app.js", "/app.css"], async (q: any, r: any) =>
        r
          .type(q.path.endsWith("js") ? "application/javascript" : "text/css")
          .send(await readFile(build + q.path)),
      );
      b.app.get("/", (_q: any, r: any) =>
        r
          .type("html")
          .send(
            `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><link rel=stylesheet href=/app.css><script>window.__qaToken=${JSON.stringify(token)}</script><div id=root></div><script src=/app.js></script>`,
          ),
      );
    }
    const calls: { tool: string; args: any; at: number }[] = [];
    let holdTool = gate();
    let holding = false;
    const hop = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      let message: any;
      try {
        message = JSON.parse(raw);
      } catch {}
      const tool = message?.params?.name;
      calls.push({
        tool,
        args: message?.params?.arguments,
        at: performance.now(),
      });
      try {
        if (tool === "coach_read_profile" || tool === "coach_list_activities") {
          holding = true;
          await holdTool.promise;
          holding = false;
        }
        const upstream = await fetch(b.origin + req.url, {
          method: req.method,
          headers: Object.fromEntries(
            Object.entries(req.headers).filter(
              ([name]) =>
                !["host", "content-length", "connection"].includes(name),
            ) as [string, string][],
          ),
          ...(raw ? { body: raw } : {}),
        });
        res.writeHead(upstream.status, {
          "content-type":
            upstream.headers.get("content-type") || "application/json",
        });
        res.end(Buffer.from(await upstream.arrayBuffer()));
      } catch {
        res.destroy();
      }
    });
    await new Promise<void>((r) => hop.listen(0, "127.0.0.1", r));
    const hopOrigin = `http://127.0.0.1:${(hop.address() as any).port}`;
    let firstTurn = gate();
    let inFirstTurn = false;
    let question = "";
    let turns = 0;
    const provider = await startProvider(async (body) => {
      if (isExtraction(body)) return JSON.stringify({ proposals: [] });
      const user = body.messages.find((m: any) => m.role === "user");
      const content =
        typeof user.content === "string"
          ? user.content
          : user.content.map((p: any) => p.text || "").join("");
      question = JSON.parse(content).request.message;
      const results = body.messages.filter(
        (m: any) => m.role === "tool",
      ).length;
      turns++;
      if (!results) {
        inFirstTurn = true;
        await firstTurn.promise;
        inFirstTurn = false;
      }
      if (question.startsWith("Tool") || question.startsWith("Cancel")) {
        if (!results)
          return { tool: "coach_read_profile", args: {}, id: "profile" };
        if (results === 1 && question.startsWith("Tool"))
          return { tool: "coach_list_activities", args: {}, id: "activities" };
      }
      return `Final answer: ${question}`;
    });
    let activeSignal: AbortSignal | undefined;
    const worker = new Worker({
      origin: hopOrigin,
      token: credential.token,
      system: "Synthetic Coach",
      greeting: false,
      pollMs: 100,
      complete: (context, signal, system, tools, _ref, budget) => {
        activeSignal = signal;
        return complete(
          {
            baseUrl: provider.origin + "/v1",
            model: "synthetic",
            apiKey: "synthetic-key",
          },
          system,
          context,
          signal,
          tools,
          budget,
        );
      },
    });
    let browser: Browser | undefined;
    let page: Page | undefined;
    let offline = false;
    const errors: string[] = [];
    const measurements: any[] = [];
    const row = async (id: string) =>
      (await coach.getCoachConversation(String(member))).find(
        (m: any) => m.role === "user" && m.external_request_id === id,
      );
    const toolReports = (id: string) =>
      calls.filter(
        (c) =>
          c.tool === "coach_report_progress" &&
          c.args.request_id === id &&
          c.args.event === "tool_dispatch",
      );
    const ackCount = () => page!.locator(".coach-hub-tool-ack").count();
    const shot = async (name: string) => {
      if (page && evidence) {
        await mkdir(evidence, { recursive: true });
        await page.evaluate(() =>
          Promise.race([
            Promise.all(
              document
                .getAnimations()
                .filter((a) => a.effect?.getTiming().iterations !== Infinity)
                .map((a) => a.finished.catch(() => {})),
            ),
            new Promise((resolve) => setTimeout(resolve, 1000)),
          ]),
        );
        await page.screenshot({ path: `${evidence}/${name}.png` });
      }
    };
    const send = async (text: string) => {
      firstTurn = gate();
      if (page) {
        await page.locator("textarea").last().fill(text);
        await page.locator("textarea").last().press("Enter");
      } else
        await coach.askCoach(String(member), text, [], {
          clientRequestId: String(new ObjectId()),
        });
      const request = await until("request enqueued", () =>
        db.collection("external_coach_requests").findOne({ message: text }),
      );
      await until("first inference", () => inFirstTurn);
      assert.equal(
        (await row(String(request._id))).research_progress?.tool_dispatched,
        undefined,
      );
      if (page) assert.equal(await ackCount(), 0);
      return String(request._id);
    };
    try {
      if (build) {
        browser = await chromium.launch({
          executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
          args: ["--no-sandbox", "--disable-background-networking"],
        });
        page = await browser.newPage({ viewport: { width: 900, height: 820 } });
        await page.route("**/*", (route) => {
          const url = new URL(route.request().url());
          return url.origin !== b.origin ||
            (offline && url.pathname.startsWith("/api/"))
            ? route.abort()
            : route.continue();
        });
        page.on("pageerror", (error) => errors.push(String(error)));
        await page.goto(b.origin);
        await page.locator("textarea").last().waitFor();
      }
      await worker.start();
      // Neither a short answer nor a substantive direct answer gets interim text,
      // even after hydration and a deliberately held first inference.
      for (const text of [
        "Hello there",
        "Explain why consistency matters in training",
      ]) {
        const id = await send(text);
        await sleep(2200);
        assert.equal(toolReports(id).length, 0);
        if (page) assert.equal(await ackCount(), 0);
        firstTurn.release();
        await until(
          "direct final",
          async () => (await row(id)).delivery_status === "completed",
        );
        if (page) {
          await page
            .getByText(`Final answer: ${text}`, { exact: true })
            .waitFor();
          assert.equal(await ackCount(), 0);
        }
      }
      const id = await send("Tool research with two additional calls");
      firstTurn.release();
      await until("first slow tool dispatch", () => holding);
      assert.equal(toolReports(id).length, 1);
      assert.equal((await row(id)).research_progress.tool_dispatched, true);
      const dispatched = toolReports(id)[0].at;
      if (page) {
        await page.getByText(ACK, { exact: true }).waitFor();
        measurements.push({
          event: "ack_visible_before_tool_result",
          milliseconds: Math.round(performance.now() - dispatched),
          toolHeld: holding,
        });
        assert.equal(await ackCount(), 1);
        await shot("01-ack-slow-tool-desktop");
        await page.setViewportSize({ width: 390, height: 844 });
        await shot("02-ack-slow-tool-phone");
        await page.reload();
        await page.locator("textarea").last().waitFor();
        await until(
          "ack restored after reload",
          async () => (await ackCount()) === 1,
        );
        assert.equal(await ackCount(), 1);
        offline = true;
        await sleep(2300);
        assert.equal(await ackCount(), 1);
        offline = false;
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await sleep(2300);
        assert.equal(await ackCount(), 1);
        await shot("03-reloaded-reconnected");
      }
      const firstGate = holdTool;
      holdTool = gate();
      holding = false;
      firstGate.release();
      await until("second tool dispatch", () => holding);
      assert.equal(toolReports(id).length, 1);
      assert.equal((await row(id)).research_progress.tool_dispatched, true);
      if (page) {
        await sleep(2200);
        assert.equal(await ackCount(), 1);
      }
      holdTool.release();
      await until(
        "research final",
        async () => (await row(id)).delivery_status === "completed",
      );
      if (page) {
        await page
          .getByText("Final answer: Tool research with two additional calls", {
            exact: true,
          })
          .waitFor();
        assert.equal(await ackCount(), 0);
        await page.reload();
        await page
          .getByText("Final answer: Tool research with two additional calls", {
            exact: true,
          })
          .waitFor();
        assert.equal(await ackCount(), 0);
        await shot("04-separate-final");
      }
      const beforeCancelTurns = turns;
      holdTool = gate();
      const cancelled = await send("Cancel during a slow additional tool");
      firstTurn.release();
      await until("cancel tool held", () => holding);
      if (page) {
        await page.getByText(ACK, { exact: true }).waitFor();
        await page
          .getByRole("button", { name: "Stop this question", exact: true })
          .click();
        await page.getByText("Stopped", { exact: true }).waitFor();
        assert.equal(await ackCount(), 0);
      } else await service.stopRequest(String(member), cancelled);
      await until(
        "worker observes confirmed Stop while tool is held",
        () => activeSignal?.aborted,
        5000,
      );
      holdTool.release();
      await sleep(2500);
      assert.equal((await row(cancelled)).delivery_status, "cancelled");
      assert.equal(toolReports(cancelled).length, 1);
      assert.equal(
        turns,
        beforeCancelTurns + 1,
        "Stop must prevent the next inference",
      );
      const auth = await service.authenticateCredential(credential.token);
      // Delayed duplicate after Stop and after final cannot resurrect a bubble.
      for (const request_id of [id, cancelled])
        await b.require("./core/externalCoachRequestProgress").report(auth, {
          request_id,
          lease_generation: 1,
          event: "tool_dispatch",
          ordinal: 1,
        });
      if (page) {
        await page.reload();
        await page.getByText("Stopped", { exact: true }).waitFor();
        assert.equal(await ackCount(), 0);
        await shot("05-stopped-no-late-ack");
      }
      assert.deepEqual(errors, []);
      measurements.push({
        scenarios: [
          "short direct",
          "substantive direct",
          "slow first tool",
          "multi-tool",
          "reload",
          "reconnect",
          "final",
          "Stop",
          "late report",
        ],
        providerTurns: turns,
        toolReports: calls.filter((c) => c.args?.event === "tool_dispatch")
          .length,
        actualBrowser: !!page,
      });
      if (evidence)
        await writeFile(
          `${evidence}/results.json`,
          JSON.stringify(measurements, null, 2) + "\n",
        );
      t.diagnostic(JSON.stringify(measurements));
    } catch (error) {
      if (page) {
        await shot("failure");
        t.diagnostic(await page.locator("body").innerText());
      }
      t.diagnostic(
        JSON.stringify(
          await db
            .collection("external_coach_requests")
            .find(
              {},
              { projection: { status: 1, failure_code: 1, message: 1 } },
            )
            .toArray(),
        ),
      );
      throw error;
    } finally {
      firstTurn.release();
      holdTool.release();
      await worker.stop();
      await browser?.close();
      await provider.close();
      await closeServer(hop);
      await b.close();
    }
  },
);

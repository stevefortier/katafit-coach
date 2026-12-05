import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile, mkdir, writeFile, mkdtemp, rm } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, type Browser, type Page } from "playwright-core";
import { Worker } from "../dist/worker/runner.js";
import { Store } from "../dist/config/store.js";
import { openProfileGateway } from "../dist/sandbox/gateway.js";
import { workerGatewayOptions } from "../dist/runtime/isolatedInvocation.js";
import { tmpdir } from "node:os";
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
const gatewayMode = process.env.KATAFIT_ACK_GATEWAY === "1";
const evidence = process.env.KATAFIT_ACK_EVIDENCE;
const ACK = "I’m working on that. This may take a moment.";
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
    // Replace the shared fixture's socket stub with the actual authenticated
    // loopback WebSocket server. The browser bridge mirrors Activities' event.
    const wsPath = b.require.resolve("./core/websocket");
    delete b.require.cache[wsPath];
    const sockets = b.require("./core/websocket");
    sockets.init(b.server);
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
      if (
        question.startsWith("Tool") ||
        question.startsWith("Cancel") ||
        question.startsWith("Fast")
      ) {
        if (!results)
          return { tool: "coach_read_profile", args: {}, id: "profile" };
        if (results === 1 && question.startsWith("Tool"))
          return { tool: "coach_list_activities", args: {}, id: "activities" };
      }
      return `Final answer: ${question}`;
    });
    const home = await mkdtemp(tmpdir() + "/ack-gateway-");
    const store = new Store(home);
    await store.init();
    await store.save({
      ...store.publicConfig(),
      provider: {
        baseUrl: provider.origin + "/v1",
        model: "synthetic",
      },
      apiKey: "synthetic-key",
    });
    let gatewaySelections = 0;
    let gatewayRejectedSelections = 0;
    let activeSignal: AbortSignal | undefined;
    const worker = new Worker({
      origin: hopOrigin,
      token: credential.token,
      system: "Synthetic Coach",
      greeting: false,
      pollMs: 100,
      complete: async (context, signal, system, tools, ref, budget) => {
        activeSignal = signal;
        if (gatewayMode) {
          // Actual installed options and dispatcher, receiving the runner's
          // tools unchanged. Only the offline sandbox Pi loop is scripted.
          const gateway = await openProfileGateway(
            store,
            signal,
            workerGatewayOptions(store, {
              prompt: system,
              tools: tools!,
              ref,
              budget,
            }),
          );
          const messages: any[] = [
            { role: "system", content: system },
            { role: "user", content: context },
          ];
          try {
            const catalog = await gateway.handle({ kind: "catalog" });
            while (true) {
              const response = await gateway.handle({
                kind: "provider",
                body: {
                  model: "synthetic",
                  messages,
                  stream: true,
                  tools: catalog.tools.map((tool: any) => ({
                    type: "function",
                    function: tool,
                  })),
                },
              });
              let text = "";
              let selected: any;
              for (const line of response.body.split("\n")) {
                if (!line.startsWith("data: ") || line === "data: [DONE]")
                  continue;
                const delta = JSON.parse(line.slice(6)).choices?.[0]?.delta;
                text += delta?.content || "";
                if (delta?.tool_calls?.length) selected = delta.tool_calls[0];
              }
              if (!selected) return text;
              const call = {
                kind: "tool",
                name: selected.function.name,
                args: JSON.parse(selected.function.arguments),
                toolCallId: selected.id,
              };
              const before = calls.filter(
                (c) => c.args?.event === "tool_dispatch",
              ).length;
              const beforeHostCalls = calls.filter(
                (c) => c.tool === call.name,
              ).length;
              await assert.rejects(
                gateway.handle({ ...call, toolCallId: "forged" }),
                /NATIVE_REQUEST_REJECTED/,
              );
              await assert.rejects(
                gateway.handle({ ...call, args: { unoffered: true } }),
                /NATIVE_REQUEST_REJECTED/,
              );
              assert.equal(
                calls.filter((c) => c.args?.event === "tool_dispatch").length,
                before,
              );
              gatewayRejectedSelections += 2;
              const result = await gateway.handle(call);
              assert.deepEqual(
                await gateway.handle(call),
                result,
                "replayed selection returns cached result",
              );
              assert.equal(
                calls.filter((c) => c.tool === call.name).length,
                beforeHostCalls + 1,
                "cached gateway replay must not execute the host tool twice",
              );
              gatewaySelections++;
              messages.push(
                { role: "assistant", content: null, tool_calls: [selected] },
                {
                  role: "tool",
                  tool_call_id: selected.id,
                  content: JSON.stringify(result),
                },
              );
            }
          } finally {
            await gateway.close();
          }
        }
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
    const inViewport = async (selector: string) =>
      page!.locator(selector).evaluate(
        (el) =>
          new Promise<number>((resolve) => {
            const observer = new IntersectionObserver((entries) => {
              resolve(entries[0].intersectionRatio);
              observer.disconnect();
            });
            observer.observe(el);
          }),
      );
    const assertInViewport = async (selector: string) => {
      await until(
        `${selector} entirely in the viewport`,
        async () => (await inViewport(selector)) >= 0.99,
      );
      assert.ok((await inViewport(selector)) >= 0.99);
    };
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
          args: [
            "--no-sandbox",
            "--disable-background-networking",
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
          ],
        });
        page = await browser.newPage({
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
        });
        await page.route("**/*", (route) => {
          const url = new URL(route.request().url());
          return url.origin !== b.origin ||
            (offline && url.pathname.startsWith("/api/"))
            ? route.abort()
            : route.continue();
        });
        page.on("pageerror", (error) => errors.push(String(error)));
        await page.addInitScript(() => {
          const w = window as any;
          w.__qaPushEnabled = true;
          w.__qaPushes = 0;
          w.__qaAckPaints = 0;
          document.addEventListener("DOMContentLoaded", () => {
            let ackPresent = false;
            new MutationObserver(() => {
              const present = !!document.querySelector(".coach-hub-tool-ack");
              if (present && !ackPresent) w.__qaAckPaints++;
              ackPresent = present;
            }).observe(document.body, { childList: true, subtree: true });
            const socket = new WebSocket(
              location.origin.replace("http", "ws") + "/ws",
            );
            socket.onopen = () =>
              socket.send(JSON.stringify({ type: "auth", token: w.__qaToken }));
            socket.onmessage = (event) => {
              const message = JSON.parse(event.data);
              if (message.type === "authenticated") w.__qaSocketReady = true;
              if (message.type === "coach_timeline_updated") {
                w.__qaPushes++;
                if (w.__qaPushEnabled)
                  window.dispatchEvent(
                    new CustomEvent("coach-timeline-updated"),
                  );
              }
            };
          });
        });
        await page.goto(b.origin);
        await page.waitForFunction(() => (window as any).__qaSocketReady);
        await page.locator("textarea").last().waitFor();
      }
      await worker.start();
      // Neither a short answer nor a substantive direct answer gets interim text,
      // even after hydration and a deliberately held first inference.
      for (const text of [
        "Hello there",
        "Explain why consistency matters in training. " +
          "Prior training history: steady practice, recovery and manageable effort. "
            .repeat(18)
            .trim(),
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
      if (page) {
        const dimensions = await page
          .locator(".coach-hub-thread")
          .evaluate((el) => ({
            height: el.clientHeight,
            scroll: el.scrollHeight,
          }));
        assert.ok(
          dimensions.scroll > dimensions.height * 2,
          "phone has substantial prior history",
        );
        await page.locator(".coach-hub-thread").evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await sleep(100);
      }
      firstTurn.release();
      await until("first slow tool dispatch", () => holding);
      assert.equal(toolReports(id).length, 1);
      assert.equal((await row(id)).research_progress.tool_dispatched, true);
      const dispatched = toolReports(id)[0].at;
      const hostCall = calls.find(
        (c) => c.tool === "coach_read_profile" && c.args?.request_id === id,
      )!;
      assert.ok(
        hostCall.at >= dispatched,
        "report precedes actual host MCP execution",
      );
      if (page) {
        await page.getByText(ACK, { exact: true }).waitFor();
        await assertInViewport(".coach-hub-tool-ack");
        assert.ok(
          (await page.evaluate(() => (window as any).__qaPushes)) > 0,
          "real member socket invalidation received",
        );
        measurements.push({
          event: "ack_in_phone_viewport_before_tool_result",
          viewport: page.viewportSize(),
          reportToHostToolMs: Math.round(hostCall.at - dispatched),
          intersectionRatio: await inViewport(".coach-hub-tool-ack"),
          socketPushes: await page.evaluate(() => (window as any).__qaPushes),
          milliseconds: Math.round(performance.now() - dispatched),
          toolHeld: holding,
        });
        assert.equal(await ackCount(), 1);
        await shot("01-ack-slow-tool-phone-history");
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
      // Fast completion: never wait for a paint/poll to publish the final.
      // With reads unavailable for one delivery interval, only the final may
      // appear on recovery; no minimum acknowledgment display time is added.
      for (const push of [true, false]) {
        holdTool = gate();
        const fast = await send(
          `Fast single tool ${push ? "push" : "poll-only"}`,
        );
        if (page) {
          await page.evaluate((enabled) => {
            (window as any).__qaPushEnabled = enabled;
          }, push);
        }
        const beforePaints = page
          ? await page.evaluate(() => (window as any).__qaAckPaints)
          : 0;
        if (!push) offline = true;
        const start = performance.now();
        holdTool.release();
        firstTurn.release();
        await until(
          "fast final without waiting for member refresh",
          async () => (await row(fast)).delivery_status === "completed",
        );
        const finishedAt = performance.now();
        const finalMs = Math.round(finishedAt - start);
        assert.ok(
          finalMs < 2000,
          "final is not held for a poll or acknowledgment dwell",
        );
        if (!push) {
          await sleep(1100);
          offline = false;
        }
        if (page) {
          await page.evaluate(() => window.dispatchEvent(new Event("online")));
          await page
            .getByText(
              `Final answer: Fast single tool ${push ? "push" : "poll-only"}`,
              { exact: true },
            )
            .waitFor();
          assert.equal(await ackCount(), 0);
          const paints =
            (await page.evaluate(() => (window as any).__qaAckPaints)) -
            beforePaints;
          if (!push)
            assert.equal(
              paints,
              0,
              "no delayed acknowledgment after a fast final",
            );
          measurements.push({
            event: "fast_tool",
            push,
            inferenceReleaseToFinalMs: finalMs,
            dispatchToFinalMs: Math.round(finishedAt - toolReports(fast)[0].at),
            acknowledgmentInsertions: paints,
            reports: toolReports(fast).length,
          });
          await page.evaluate(() => {
            (window as any).__qaPushEnabled = true;
          });
        }
        assert.equal(toolReports(fast).length, 1);
      }
      const beforeCancelTurns = turns;
      holdTool = gate();
      const cancelled = await send("Cancel during a slow additional tool");
      let scrolledAway = 0;
      let historyAnchorY = 0;
      if (page) {
        await page.locator(".coach-hub-thread").evaluate((el) => {
          el.scrollTop = 100;
        });
        await sleep(100);
        scrolledAway = await page
          .locator(".coach-hub-thread")
          .evaluate((el) => el.scrollTop);
        historyAnchorY = (await page
          .getByText("Final answer: Hello there", { exact: true })
          .boundingBox())!.y;
      }
      firstTurn.release();
      await until("cancel tool held", () => holding);
      if (page) {
        await page.getByText(ACK, { exact: true }).waitFor();
        assert.ok(
          Math.abs(
            (await page
              .getByText("Final answer: Hello there", { exact: true })
              .boundingBox())!.y - historyAnchorY,
          ) <= 2,
          "ack must preserve the visible history anchor (scroll anchoring may adjust scrollTop for the hint)",
        );
        assert.equal(await inViewport(".coach-hub-tool-ack"), 0);
        await assertInViewport(".coach-hub-new-messages-hint");
        await shot("02-scrolled-away-new-activity-control");
        await page
          .getByRole("button", { name: "New Coach activity ↓", exact: true })
          .click();
        await assertInViewport(".coach-hub-tool-ack");
        await shot("03-return-to-ack-and-stop");
        measurements.push({
          event: "scroll_away_preserved_and_return_control",
          scrollTop: scrolledAway,
        });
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
      assert.equal(
        turns,
        10,
        "no extra inference to compose an acknowledgment",
      );
      if (gatewayMode) {
        assert.equal(gatewaySelections, 4);
        assert.equal(gatewayRejectedSelections, 10);
      }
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
          "fast push",
          "fast final between member reads",
          "scroll-away and return control",
        ],
        providerTurns: turns,
        toolReports: calls.filter((c) => c.args?.event === "tool_dispatch")
          .length,
        actualBrowser: !!page,
        gatewayMode,
        gatewaySelections,
        gatewayRejectedSelections,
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
      sockets.close();
      await b.close();
      await rm(home, { recursive: true, force: true });
    }
  },
);

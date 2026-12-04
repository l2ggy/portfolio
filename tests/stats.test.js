import assert from "node:assert/strict";
import test from "node:test";
import { setupStats } from "../public/js/stats.js";

for (const outcome of ["succeeds", "times out"]) {
  test(`LeetCode renders before the direct Monkeytype retry ${outcome}`, async (t) => {
    const solved = { set textContent(value) { this.innerHTML = value; } };
    const summary = {};
    const section = {
      dataset: {},
      querySelector: (selector) => ({ "#leetcode-solved": solved, "#monkeytype-summary": summary })[selector],
    };
    globalThis.document = { querySelector: () => section };
    t.after(() => { delete globalThis.document; });

    const retryStarted = Promise.withResolvers();
    const retry = Promise.withResolvers();
    const deadline = new AbortController();
    const timeout = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
    t.mock.method(globalThis, "fetch", async (url, options) => {
      if (url.startsWith("/api/stats?")) {
        return Response.json({ leetcode: { solved: { all: 42, easy: 40, medium: 2, hard: 0 } }, monkeytype: null });
      }
      retryStarted.resolve(options.signal);
      options.signal.addEventListener("abort", () => retry.reject(options.signal.reason));
      return retry.promise;
    });

    const onTypingActivity = t.mock.fn();
    const finished = setupStats({ onTypingActivity });
    assert.equal(await retryStarted.promise, deadline.signal);
    assert.ok(timeout.mock.calls[0].arguments[0] <= 8_000);
    assert.match(solved.innerHTML, />42<\/span> solved/);
    assert.equal(onTypingActivity.mock.callCount(), 0);

    const testActivity = { testsByDays: [1], lastDay: 0 };
    if (outcome === "succeeds") {
      retry.resolve(Response.json({ data: { typingStats: { completedTests: 1, timeTyping: 30 }, testActivity } }));
    } else {
      deadline.abort();
    }
    await finished;
    assert.match(solved.innerHTML, />42<\/span> solved/);
    assert.deepEqual(onTypingActivity.mock.calls.map(({ arguments: args }) => args), [
      [outcome === "succeeds" ? testActivity : null],
    ]);
    if (outcome === "succeeds") assert.match(summary.innerHTML, />1<\/span> tests completed/);
    else assert.equal(summary.textContent, "Unavailable right now.");
  });
}

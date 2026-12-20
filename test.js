import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { engine, decide, parseScores } from "./rounds.js";
import { run } from "./agents.js";

const input = {
  names: ["One", "Two", "Three"],
  message: "test",
  history: [],
  preferences: [],
  cwd: process.cwd(),
  chat: "x",
};
async function settle(r) {
  for (
    let i = 0;
    i < 100 && ["Executing", "Investigating", "Scoring"].includes(r.status);
    i++
  )
    await delay(5);
  return r.status;
}
function ratings(...scores) {
  return JSON.stringify(
    scores.map((confidence, i) => ({
      plan: String.fromCharCode(65 + i),
      confidence,
      reason: "Reason",
    })),
  );
}
test("equal scores and no evaluations require selection", () => {
  const names = ["One", "Two"];
  const row = parseScores(ratings(0, 100), names);
  assert.equal(decide(names, [row, [...row].reverse()]).winner, null);
  assert.equal(decide(names, []).winner, null);
});
test("validate confidence range, complete coverage and order", () => {
  const names = ["One", "Two"];
  for (const bad of [
    ratings(-1, 100),
    ratings(0, 101),
    ratings(80),
    ratings(60, "90"),
    ratings(20, 60).replace('"B"', '"A"'),
  ])
    assert.throws(() => parseScores(bad, names));
  assert.deepEqual(
    parseScores(
      JSON.stringify(JSON.parse(ratings(0, 100)).reverse()),
      names,
    ).map((r) => r.score),
    [0, 100],
  );
});
test("all agents score all proposals, including their own, with equal weight", async () => {
  const rows = { One: [100, 87, 50], Two: [20, 98, 70], Three: [60, 85, 100] };
  const app = engine({
    save: () => {},
    invoke: async ({ prompt, name }) =>
      prompt.includes("anonymous") ? ratings(...rows[name]) : "Idea",
  });
  const r = app.start(input);
  await settle(r);
  assert.equal(r.calls.length, 6);
  assert.deepEqual(r.averages, [60, 90, 220 / 3]);
  assert.equal(r.winner, "Two");
});
test("incomplete reviews are excluded from every average", async () => {
  const app = engine({
    save: () => {},
    invoke: async ({ prompt, name }) =>
      prompt.includes("anonymous")
        ? name === "Three"
          ? ratings(100)
          : ratings(0, 45, 65)
        : "Idea",
  });
  const r = app.start(input);
  await settle(r);
  assert.deepEqual(r.averages, [0, 45, 65]);
  assert.equal(r.winner, "Three");
});
test("concurrent proposals, failure notice, override, one worker and ongoing chat", async () => {
  const notices = [],
    workers = [],
    saved = [];
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  const app = engine({
    save: (r, a) => {
      if (a) notices.push(a);
    },
    remember: (r) => saved.push(r.selected),
    invoke: async ({ name, work, prompt }) => {
      if (work) {
        workers.push(name);
        await hold;
        return "done";
      }
      if (name === "Three") throw Error("login required");
      return prompt.includes("anonymous")
        ? prompt.includes('"plan":"B"')
          ? ratings(90, 70)
          : ratings(90)
        : "proposal " + name;
    },
  });
  const r = app.start(input);
  assert.equal(r.calls.length, 3);
  assert.equal(await settle(r), "Review");
  assert.equal(r.winner, "One");
  assert.equal(notices[0].name, "Three");
  assert.equal(workers.length, 0);
  const action = { action: "approve", name: "Two" };
  app.action(r, action);
  assert.throws(() => app.action(r, action));
  assert.deepEqual(saved, ["Two"]);
  assert.deepEqual(workers, ["Two"]);
  const second = app.start({ ...input, names: ["One", "Three"] });
  assert.equal(await settle(second), "Review");
  assert.equal(second.calls.length, 3);
  app.action(second, { action: "reject" });
  assert.equal(second.status, "Rejected");
  assert.equal(r.status, "Executing");
  release();
  assert.equal(await settle(r), "Complete");
});
test("bad ratings never silently pick a winner", async () => {
  const app = engine({ save: () => {}, invoke: async () => "malformed" });
  const r = app.start(input);
  assert.equal(await settle(r), "Review");
  assert.equal(r.winner, null);
  assert.equal(r.calls.filter((a) => a.status === "Blocked").length, 3);
});
test("all offline", async () => {
  const app = engine({
    save: () => {},
    invoke: async () => {
      throw Error("unavailable");
    },
  });
  assert.equal(await settle(app.start(input)), "Blocked");
});
function fake(code, overrides = {}) {
  return run({
    spec: { cmd: [process.execPath, "-e", code] },
    name: "Mock",
    cwd: process.cwd(),
    signal: new AbortController().signal,
    update: () => {},
    ...overrides,
  });
}
test("failure reported before child exit, including exit zero error results", async () => {
  const ac = new AbortController();
  const messages = [];
  await assert.rejects(
    fake("console.error('permission denied');setInterval(()=>{},1000)", {
      signal: ac.signal,
      update: (m) => {
        messages.push(m);
        ac.abort();
      },
    }),
    /Cancelled/,
  );
  assert.match(messages[0], /permission denied/);
  await assert.rejects(
    fake(
      'console.log(JSON.stringify({type:"result",is_error:true,result:"login required"}))',
    ),
    /login required/,
  );
});
test("silent subprocess times out", async () => {
  await assert.rejects(
    fake("setInterval(()=>{},1000)", { idle: 300 }),
    /responding/,
  );
});
test("three event formats", async () => {
  for (const event of [
    { type: "item.completed", item: { type: "agent_message", text: "done" } },
    { type: "result", result: "done" },
    { event: "result", result: { status: "SUCCESS", response: "done" } },
  ]) {
    assert.equal(
      await fake("console.log(JSON.stringify(" + JSON.stringify(event) + "))"),
      "done",
    );
  }
});

test("choosing an alternative records feedback without starting execution", async () => {
  let workers = 0;
  const memories = [];
  const app = engine({
    save: () => {},
    remember: (r) => memories.push(r.reason),
    invoke: async ({ work, prompt }) => {
      if (work) workers++;
      return prompt.includes("anonymous") ? ratings(90, 80, 70) : "a proposal";
    },
  });
  const r = app.start(input);
  await settle(r);
  app.action(r, { action: "select", name: "Two", reason: "simpler" });
  assert.equal(r.choice, "Two");
  assert.equal(workers, 0);
  assert.equal(r.status, "Review");
  app.action(r, { action: "approve", name: "Two" });
  assert.equal(await settle(r), "Complete");
  assert.deepEqual(memories, ["simpler"]);
  assert.equal(workers, 1);
});
test("skipping one slow agent lets others finish", async () => {
  const app = engine({
    save: () => {},
    invoke: async ({ name, signal, prompt }) => {
      if (name === "Three")
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(Error("Cancelled"))),
        );
      return prompt.includes("anonymous") ? ratings(60, 90) : "a proposal";
    },
  });
  const r = app.start(input);
  app.action(r, { action: "skip", name: "Three" });
  assert.equal(await settle(r), "Review");
  assert.equal(r.winner, "Two");
  assert.equal(r.calls[2].status, "Cancelled");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { engine, decide, parseScores } from "./rounds.js";
import { agents, run } from "./agents.js";
import { parseProfiles } from "./models.js";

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
    prompt: "test",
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

test("Antigravity receives file-only investigation instructions", async () => {
  let instructions;
  const app = engine({
    save: () => {},
    invoke: async ({ prompt }) => {
      if (prompt.includes("anonymous")) return ratings(90);
      instructions = prompt;
      return "Plan";
    },
  });
  await settle(app.start({ ...input, names: ["Antigravity"] }));
  assert.match(instructions, /Never call run_command/);
  assert.doesNotMatch(instructions, /cmd\.exe/);
});

test("read-only command failures alert once, log both attempts and preserve later blockers", async () => {
  const messages = [];
  const events = ["RUNNING", "ERROR", "RUNNING", "ERROR"].map((state) => ({
    step_update: { tool_name: "run_command", state },
  }));
  events.push({
    event: "result",
    result: { status: "SUCCESS", response: "BLOCKED: Need the file" },
  });
  const code =
    "for(const e of " +
    JSON.stringify(events) +
    ") console.log(JSON.stringify(e))";
  await assert.rejects(
    fake(code, {
      name: "Antigravity",
      update: (text, alert) => messages.push({ text, alert }),
    }),
    /Need the file/,
  );
  const warnings = messages.filter((m) => m.text.includes("Shell commands"));
  assert.equal(warnings.length, 2);
  assert.equal(warnings.filter((m) => m.alert).length, 1);
  assert.equal(messages.at(-1).alert, true);
  assert.match(messages.at(-1).text, /Need the file/);
  const worker = [];
  await assert.rejects(
    fake(code, {
      name: "Antigravity",
      work: true,
      update: (text, alert) => {
        if (alert) worker.push(text);
      },
    }),
    /Need the file/,
  );
  assert.equal(worker.filter((t) => t === "run_command ERROR").length, 2);
});

test("model IDs and effort are isolated per phase and validated", () => {
  const profiles = parseProfiles({
    Claude: { Confidence: { model: "haiku", effort: "low" } },
  });
  assert.deepEqual(profiles.Claude.Execution, { model: "", effort: "" });
  assert.equal(profiles.Claude.Confidence.model, "haiku");
  assert.throws(() =>
    parseProfiles({ Claude: { Proposal: { model: "--bad" } } }),
  );
  assert.throws(() =>
    parseProfiles({ Codex: { Execution: { effort: "bogus" } } }),
  );
  for (const adapter of Object.values(agents)) {
    const { cmd } = adapter(false, "test", {
      model: "example",
      effort: "low",
      phase: "Confidence",
    });
    assert.equal(cmd[cmd.indexOf("--model") + 1], "example");
    assert.match(cmd.join(" "), /low/);
    assert.doesNotMatch(cmd.join(" "), /dangerously/);
  }
});

test("investigation can search while confidence and execution have separate tool policies", () => {
  const cmd = (name, phase) =>
    agents[name](phase === "Execution", "prompt", { phase }).cmd.join(" ");
  assert.match(cmd("Codex", "Proposal"), /web_search="live"/);
  assert.match(cmd("Claude", "Proposal"), /WebSearch/);
  assert.match(cmd("Codex", "Confidence"), /web_search="disabled"/);
  assert.doesNotMatch(cmd("Claude", "Confidence"), /WebSearch|Read,Glob/);
  assert.match(cmd("Antigravity", "Confidence"), /read_url/);
  const settings = (phase) => {
    const args = agents.Antigravity(false, "prompt", { phase }).cmd;
    return JSON.parse(args[args.indexOf("--settings") + 1]).permissions;
  };
  assert.deepEqual(settings("Proposal").allow, ["read_file(./**)"]);
  assert.ok(settings("Proposal").deny.includes("command(*)"));
  assert.ok(settings("Proposal").deny.includes("write_file(*)"));
  assert.equal(settings("Confidence").allow, undefined);
  assert.ok(settings("Confidence").deny.includes("read_file(*)"));
  assert.doesNotMatch(cmd("Antigravity", "Execution"), /read_url/);
});

test("reported models and search completion events reach activity", async () => {
  const logs = [],
    models = [];
  const data = [
    { type: "system", subtype: "init", model: "example-model" },
    { step_update: { tool_name: "search_web", state: "ACTIVE" } },
    {
      step_update: {
        tool_name: "search_web",
        state: "DONE",
        duration_seconds: 4.5,
      },
    },
    { type: "result", result: "done" },
  ];
  const script =
    "for(const e of " +
    JSON.stringify(data) +
    ")console.log(JSON.stringify(e))";
  await fake(script, {
    update: (m) => logs.push(m),
    reportModel: (m) => models.push(m),
  });
  assert.deepEqual(models, ["example-model"]);
  assert.ok(logs.includes("Searching the web"));
  assert.match(logs.at(-1), /finished.*4.5s/);
  await assert.rejects(
    fake(script, { phase: "Confidence" }),
    /Scoring requested a tool/,
  );
});

test("models are recorded for each phase, and research guidance applies only to investigation", async () => {
  const calls = [];
  const app = engine({
    save: () => {},
    getProfile: (name, phase) => ({ model: phase + "-model" }),
    invoke: async (o) => {
      calls.push(o);
      o.reportModel("actual-" + o.phase);
      return o.phase === "Confidence" ? ratings(85) : "done";
    },
  });
  const r = app.start({ ...input, names: ["One"] });
  await settle(r);
  app.action(r, { action: "approve", name: "One" });
  await settle(r);
  assert.match(calls[0].prompt, /Search the web only/);
  assert.match(calls[1].prompt, /Do not investigate/);
  assert.doesNotMatch(
    calls[2].prompt,
    /Do not investigate|Search the web only/,
  );
  for (const c of r.calls) {
    assert.equal(c.model, "actual-" + c.phase);
    assert.equal(c.profile.model, c.phase + "-model");
  }
});

import {
  defaults,
  executionAgent,
  fingerprint,
  normalize,
  probe,
  validateList,
} from "./registry.js";
import { command } from "./agents.js";
import { randomUUID } from "node:crypto";

function custom() {
  return normalize({
    name: "Local",
    provider: "Custom",
    path: process.execPath,
    format: "text",
    id: randomUUID(),
    enabled: true,
  });
}

test("migrate old enabled flags and profiles, preserve names across duplicate or removal", () => {
  const presets = defaults({
    enabled: ["Claude"],
    profiles: { Claude: { Proposal: { model: "opus" } } },
  });
  const claude = presets[1];
  assert.deepEqual(
    presets.map((p) => p.enabled),
    [false, true, false],
  );
  assert.equal(claude.profiles.Proposal.model, "opus");
  const other = { ...claude, id: randomUUID(), name: "Claude twin" };
  const round = { participants: [claude, other] };
  assert.equal(
    executionAgent(round, [other, { ...claude, name: "Renamed" }], "Claude").id,
    claude.id,
  );
  assert.throws(
    () => executionAgent(round, [{ ...other, name: "Claude" }], "Claude"),
    /removed/,
  );
  assert.throws(
    () => executionAgent(round, [{ ...other, path: "new" }], other.name),
    /changed/,
  );
});

test("only compatible custom configurations can join, and duplicate names are rejected", () => {
  const a = custom(),
    keys = new Set();
  assert.throws(() => validateList([a], [], keys), /Test Local/);
  keys.add(fingerprint(a));
  const stored = validateList([a], [], keys);
  assert.ok(stored[0].verified);
  assert.throws(
    () => validateList([a, { ...a, id: randomUUID() }], [], keys),
    /unique/,
  );
  a.args.Execution = ["--run"];
  assert.ok(validateList([a], stored, new Set())[0].verified);
  a.args.Confidence = ["--new"];
  assert.throws(() => validateList([a], stored, keys), /Test Local/);
  assert.throws(() => normalize({ ...a, name: "a/b" }));
  assert.throws(() =>
    normalize({ ...defaults()[0], args: { Proposal: ["--sandbox"] } }),
  );
});

test("custom commands preserve literal prompts and resolve model and effort by phase", () => {
  const a = custom();
  const text = 'two words & "quotes" $HOME';
  a.args.Proposal = ["--model={model}", "{effort}", "{prompt}"];
  const spec = command(a, "Proposal", text, { model: "alpha", effort: "low" });
  assert.deepEqual(spec.cmd, [process.execPath, "--model=alpha", "low", text]);
  assert.equal(spec.input, undefined);
  assert.equal(command(a, "Execution", text, {}).input, text);
  const preset = { ...defaults()[1], path: process.execPath };
  preset.args.Proposal = ["--verbose"];
  assert.equal(
    command(preset, "Proposal", "test", {}).cmd[0],
    process.execPath,
  );
});

test("custom connection test reads a random fixture and validates scores without execution", async () => {
  const a = custom();
  a.args.Proposal = [
    "-e",
    "console.log(require('fs').readFileSync('sample.txt','utf8'))",
  ];
  a.args.Confidence = [
    "-e",
    "console.log(" + JSON.stringify(ratings(100, 0)) + ")",
  ];
  a.args.Execution = ["-e", "process.exit(1)"];
  await probe(a, AbortSignal.timeout(10000));
  a.args.Confidence = ["-e", "console.log('bad scores')"];
  await assert.rejects(probe(a, AbortSignal.timeout(10000)), /confidence/);
});

test("custom JSON output and invalid envelopes", async () => {
  const config = { ...custom(), format: "json" };
  const ask = () =>
    run({
      name: "Custom",
      config,
      phase: "Proposal",
      cwd: process.cwd(),
      signal: AbortSignal.timeout(5000),
      update: () => {},
      prompt: "test",
    });
  config.args.Proposal = [
    "-e",
    "console.log(JSON.stringify({response:'good'}))",
  ];
  assert.equal(await ask(), "good");
  config.args.Proposal = ["-e", "console.log('not JSON')"];
  await assert.rejects(ask(), /Expected JSON/);
});

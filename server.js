import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  accessSync,
  constants,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { agents } from "./agents.js";
import { engine } from "./rounds.js";
import { catalog, discoverModels } from "./models.js";
import {
  defaults,
  normalize,
  validateList,
  probe,
  fingerprint,
  executionAgent,
} from "./registry.js";

const port = Number(process.env.PORT || 4173);
const home = resolve(
  process.env.ROUNDTABLE_HOME || join(homedir(), ".roundtable"),
);
mkdirSync(home, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(home, "chat.sqlite"));
db.exec(
  "CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, body TEXT NOT NULL)",
);
const put = db.prepare("INSERT OR REPLACE INTO records VALUES (?,?)");
const store = (key, value) => put.run(key, JSON.stringify(value));
const data = new Map(
  db
    .prepare("SELECT * FROM records")
    .all()
    .map((x) => [x.id, JSON.parse(x.body)]),
);
let account = data.get("account");
const names = Object.keys(agents);
const settings = data.get("settings") || {
  depth: 5,
  enabled: names,
  preferences: "",
  memory: [],
};
settings.agents ??= defaults(settings);
settings.revision ??= 0;
const verified = new Set();
const rounds = [...data.values()]
  .filter((r) => r.chat)
  .sort((a, b) => a.time - b.time);
for (const r of rounds)
  if (!r.participants) {
    r.participants = defaults(settings).filter((a) => r.names.includes(a.name));
    store(r.id, r);
  }
const sessions = new Map(),
  streams = new Map();
function broadcast(alert) {
  for (const [res, key] of streams) {
    if (!(sessions.get(key) > Date.now())) res.end();
    else res.write("data: " + JSON.stringify(alert || null) + "\n\n");
  }
}
setInterval(() => {
  for (const [key, time] of sessions)
    if (time < Date.now()) sessions.delete(key);
  for (const [res, key] of streams)
    if (sessions.has(key)) res.write(": alive\n\n");
    else res.end();
}, 15000).unref();
function save(r, alert) {
  if (!rounds.includes(r)) rounds.push(r);
  store(r.id, r);
  broadcast(alert && { ...alert, chat: r.chat, id: r.id });
}
for (const r of rounds)
  if (["Executing", "Scoring", "Voting", "Investigating"].includes(r.status)) {
    r.status = "Blocked";
    r.error = "Server restarted. Check prior progress before retrying.";
    for (const a of r.calls) if (a.status === "Running") a.status = "Blocked";
    save(r);
  }
const answer = (r, name) =>
  r.calls.find((a) => a.phase === "Proposal" && a.name === name)?.answer || "";
const manager = engine({
  save,
  remember: (r) => {
    settings.memory.unshift({
      id: randomUUID(),
      request: r.message,
      winner: answer(r, r.winner),
      chosen: answer(r, r.selected),
      reason: r.reason,
    });
    store("settings", settings);
  },
});
function brief(r) {
  return {
    request: r.message.slice(0, 650),
    status: r.status,
    response: answer(r, r.selected || r.choice || r.winner).slice(0, 800),
    result: r.calls
      .findLast((a) => a.phase === "Execution")
      ?.answer?.slice(-600),
  };
}
function check(ok, msg = "Invalid request") {
  if (!ok) throw Error(msg);
}
function field(s, n) {
  check(
    typeof s === "string" && s.length <= n,
    "Invalid or too long (maximum " + n + ")",
  );
  return s.trim();
}
const token = () => randomBytes(32).toString("hex");
const hash = promisify(scrypt);
let attempts = [];
const assets = {
  "/icon.svg": ["icon.svg", "image/svg+xml"],
  "/": ["index.html", "text/html"],
  "/ui.js": ["ui.js", "text/javascript"],
  "/style.css": ["style.css", "text/css"],
};
const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  function json(value, status = 200) {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  }
  try {
    check(
      ["127.0.0.1:" + port, "localhost:" + port].includes(req.headers.host),
      "Use the local address",
    );
    if (req.headers.origin)
      check(req.headers.origin === "http://" + req.headers.host);
    const url = new URL(req.url, "http://localhost"),
      path = url.pathname;
    if (Object.hasOwn(assets, path)) {
      const [file, type] = assets[path];
      const body = readFileSync(new URL(file, import.meta.url));
      res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
      return res.end(body);
    }
    const key = req.headers.cookie?.match(/(?:^|;\s*)rt=([0-9a-f]+)/)?.[1];
    const signed = sessions.get(key) > Date.now();
    if (path === "/state") {
      if (!signed) return json({ setup: !account });
      discoverModels(broadcast);
      const chat = url.searchParams.get("chat");
      const list = rounds.map(({ id, time, chat, message, status }) => ({
        id,
        time,
        chat,
        message: message.slice(0, 90),
        status,
      }));
      return json({
        user: account.user,
        catalog,
        serverTime: Date.now(),
        settings,
        presets: defaults(),
        list,
        cwd: process.cwd(),
        rounds: rounds
          .filter((r) => r.chat === chat)
          .map(({ preferences, history, participants, ...r }) => r),
      });
    }
    if (path === "/events" && signed) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        Connection: "keep-alive",
      });
      streams.set(res, key);
      res.on("close", () => streams.delete(res));
      res.write("data: null\n\n");
      return;
    }
    if (req.method === "GET") return json({}, 404);
    check(
      req.method === "POST" &&
        req.headers["content-type"] === "application/json",
    );
    let chunks = [],
      len = 0;
    for await (const c of req) {
      len += c.length;
      check(len <= 512000);
      chunks.push(c);
    }
    const b = JSON.parse(Buffer.concat(chunks).toString());
    if (path === "/login") {
      attempts = attempts.filter((t) => Date.now() - t < 60000);
      check(attempts.length < 8, "Try again in a minute");
      attempts.push(Date.now());
      const user = field(b.user, 80);
      check(
        user &&
          typeof b.password === "string" &&
          b.password.length >= 10 &&
          b.password.length <= 256,
        "Enter a name and a password of 10–256 characters",
      );
      const salt = account?.salt || token();
      const digest = await hash(b.password, salt, 64);
      if (!account && b.setup) {
        account = { user, salt, digest: digest.toString("hex") };
        store("account", account);
      } else
        check(
          account &&
            account.user === user &&
            timingSafeEqual(digest, Buffer.from(account.digest, "hex")),
          "Incorrect name or password",
        );
      attempts = [];
      const sid = token();
      sessions.set(sid, Date.now() + 86400000);
      res.setHeader(
        "Set-Cookie",
        "rt=" + sid + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400",
      );
      return json({});
    }
    if (!signed) return json({ error: "Please sign in again" }, 401);
    if (path === "/logout") {
      sessions.delete(key);
      broadcast();
      res.setHeader(
        "Set-Cookie",
        "rt=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0",
      );
    } else if (path === "/test-agent") {
      const config = normalize(b.agent);
      const controller = new AbortController();
      res.on("close", () => controller.abort());
      await probe(
        config,
        AbortSignal.any([controller.signal, AbortSignal.timeout(150000)]),
      );
      verified.add(fingerprint(config));
    } else if (path === "/settings") {
      const depth = Number(b.depth);
      check(
        settings.revision === b.revision,
        "Settings changed. Reopen Settings and try again.",
      );
      const list = validateList(b.agents, settings.agents, verified);
      const enabled = list.filter((a) => a.enabled).map((a) => a.name);
      check(
        enabled.length && Number.isInteger(depth) && depth >= 0 && depth <= 20,
        "Choose an agent and depth from 0 to 20",
      );
      Object.assign(settings, {
        agents: list,
        revision: settings.revision + 1,
        depth,
        enabled,
        preferences: field(b.preferences, 1500),
      });
      store("settings", settings);
      broadcast();
    } else if (path === "/forget") {
      settings.memory = settings.memory.filter(
        (m) => b.id !== "all" && m.id !== b.id,
      );
      store("settings", settings);
      broadcast();
    } else if (path === "/send") {
      const chat = field(b.chat, 50),
        message = field(b.message, 6000);
      check(/^[a-f0-9-]{36}$/.test(chat) && message);
      const cwd = realpathSync(field(b.cwd, 1000));
      check(
        statSync(cwd).isDirectory() && cwd !== home,
        "Choose a project directory",
      );
      accessSync(cwd, constants.R_OK | constants.X_OK);
      const history = settings.depth
        ? rounds
            .filter((r) => r.chat === chat && r.cwd === cwd)
            .slice(-settings.depth)
            .map(brief)
        : [];
      const preferences = {
        notes: settings.preferences,
        overrides: settings.memory
          .slice(0, 10)
          .map((m) =>
            [m.request, m.winner, m.chosen, m.reason].map((v) =>
              v?.slice(0, 180),
            ),
          ),
      };
      while (JSON.stringify({ history, preferences }).length > 18000)
        if (history.length) history.shift();
        else preferences.overrides.pop();
      manager.start({
        chat,
        message,
        cwd,
        history,
        preferences,
        names: settings.enabled,
        participants: settings.agents
          .filter((a) => a.enabled)
          .map((a) => ({
            ...a,
            defaultModel: a.path ? undefined : catalog[a.provider]?.default,
          })),
      });
    } else if (path === "/action") {
      const r = rounds.find((r) => r.id === b.id);
      check(r, "Unknown round");
      if (["approve", "retry"].includes(b.action)) {
        executionAgent(
          r,
          settings.agents,
          b.action === "retry" ? r.selected : b.name,
        );
        check(realpathSync(r.cwd) === r.cwd, "Workspace changed");
        accessSync(r.cwd, constants.W_OK | constants.X_OK);
      }
      manager.action(r, { ...b, reason: field(b.reason || "", 500) });
    } else return json({}, 404);
    json({});
  } catch (e) {
    json({ error: e.message }, 400);
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log("Roundtable ready at http://127.0.0.1:" + port),
);
for (const sig of ["SIGINT", "SIGTERM"])
  process.on(sig, () => {
    manager.stop();
    server.close();
    setTimeout(() => process.exit(), 650);
  });

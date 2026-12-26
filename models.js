import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { agents, stop } from "./agents.js";

const common = ["low", "medium", "high", "xhigh", "max"];
const efforts = {
  Codex: common,
  Claude: common,
  Antigravity: ["none", ...common],
  Custom: common,
};
const phases = ["Proposal", "Confidence", "Execution"];
const valid = (model) =>
  typeof model === "string" &&
  /^[A-Za-z0-9][A-Za-z0-9_.:/+() -]{0,99}$/.test(model);
export function parseProfiles(input, names = Object.keys(agents)) {
  const profiles = {};
  for (const name of names) {
    profiles[name] = {};
    for (const phase of phases) {
      const { model = "", effort = "" } = input?.[name]?.[phase] ?? {};
      if (model !== "" && !valid(model))
        throw Error("Invalid model ID for " + name);
      if (effort !== "" && !efforts[name]?.includes(effort))
        throw Error("Unsupported effort for " + name);
      profiles[name][phase] = { model, effort };
    }
  }
  return profiles;
}

export const catalog = Object.fromEntries(
  Object.keys(agents).map((name) => [
    name,
    {
      models: name === "Claude" ? ["haiku", "sonnet", "opus"] : [],
      efforts: efforts[name] || [],
    },
  ]),
);
// The Codex JSONL event stream omits model names. Ask the local CLI for
// its default and available models, without creating a conversation.
function discover(name, cmd, onChange) {
  const c = spawn(cmd[0], cmd.slice(1), {
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: "pipe",
  });
  const t = setTimeout(() => stop(c), 8000);
  c.on("close", () => {
    clearTimeout(t);
    onChange();
  });
  c.on("error", () => clearTimeout(t));
  c.stdin.on("error", () => {});
  c.stderr.resume();
  const send = (j) => c.stdin.write(JSON.stringify(j) + "\n");
  if (name === "Codex")
    send({
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "roundtable", version: "1.0.0" } },
    });
  else c.stdin.end();
  createInterface({ input: c.stdout }).on("line", (line) => {
    if (name === "Antigravity") {
      const [model, label] = line.split("\t");
      if (label && valid(model)) catalog[name].models.push(model);
      return;
    }
    try {
      const j = JSON.parse(line);
      if (j.id === 1) {
        send({ method: "initialized" });
        send({ method: "model/list", id: 2, params: {} });
      } else if (j.id === 2) {
        c.stdin.end();
        const models = j.result?.data?.filter((m) => valid(m.model)) || [];
        catalog[name].models = models.map((m) => m.model);
        catalog[name].default = models.find((m) => m.isDefault)?.model;
      }
    } catch {}
  });
}
let lastDiscovery = 0;
export function discoverModels(onChange = () => {}) {
  if (Date.now() - lastDiscovery < 600000) return;
  lastDiscovery = Date.now();
  try {
    const { model } = JSON.parse(
      readFileSync(
        join(homedir(), ".gemini", "antigravity-cli", "settings.json"),
        "utf8",
      ),
    );
    catalog.Antigravity.default = valid(model) ? model : undefined;
  } catch {
    delete catalog.Antigravity.default;
  }
  catalog.Antigravity.models = [];
  for (const name of ["Codex", "Antigravity"]) {
    try {
      const { cmd } = agents[name](false, "");
      discover(
        name,
        name === "Codex"
          ? [
              ...cmd.slice(0, cmd.indexOf("exec")),
              "app-server",
              "--listen",
              "stdio://",
            ]
          : [cmd[0], "models"],
        onChange,
      );
    } catch {} // Missing agents are surfaced when a round starts.
  }
}

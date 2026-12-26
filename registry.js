import { randomUUID, createHash } from "node:crypto";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import { agents, checkLogin, run } from "./agents.js";
import { parseScores } from "./rounds.js";
import { parseProfiles } from "./models.js";

export const phases = ["Proposal", "Confidence", "Execution"];
const providers = Object.keys(agents);
export function defaults(settings = {}) {
  return providers.map((name) =>
    normalize({
      id: name,
      name,
      provider: name,
      enabled: settings.enabled?.includes(name) ?? true,
      profiles: settings.profiles?.[name],
    }),
  );
}
function ensure(ok, message) {
  if (!ok) throw Error(message);
}
export function normalize(raw) {
  const { id, provider } = raw;
  ensure(
    providers.includes(provider) || provider === "Custom",
    "Unknown provider",
  );
  ensure(
    typeof id === "string" &&
      ((id === provider && providers.includes(provider)) ||
        /^[a-f0-9-]{36}$/.test(id)),
    "Invalid agent ID",
  );
  const name = String(raw.name ?? "").trim();
  ensure(
    /^[\p{L}\p{N}][\p{L}\p{N} ._()+-]{0,47}$/u.test(name),
    "Use a unique name of 1–48 letters, numbers, spaces or . _ + ( ) -",
  );
  const path = String(raw.path ?? "").trim();
  ensure(
    (!path && provider !== "Custom") ||
      (path.length <= 1000 &&
        !path.includes("\0") &&
        (isAbsolute(path) || /^[\w][\w.-]*$/.test(path))),
    "Enter a CLI name or absolute executable path",
  );
  const format = provider === "Custom" ? raw.format : "native";
  ensure(
    ["native", "text", "json"].includes(format),
    "Choose an output format",
  );
  const args = {};
  for (const p of phases) {
    const list = raw.args?.[p] ?? [];
    ensure(
      Array.isArray(list) &&
        list.length <= 64 &&
        list.every(
          (x) => typeof x === "string" && x.length <= 2048 && !x.includes("\0"),
        ),
      p + " arguments must be an array of strings",
    );
    if (provider !== "Custom") {
      ensure(
        !list.includes("{prompt}"),
        "Preset agents already supply the prompt",
      );
      if (p !== "Execution")
        ensure(
          !list.some((x) =>
            /dangerous|sandbox|bypass|allow|permission|--tools|--settings|--config|^-c|^-s|--mode(?!l)|--profile/i.test(
              x,
            ),
          ),
          "Keep permission and sandbox flags in execution only",
        );
    }
    args[p] = list;
  }
  const profiles = parseProfiles({ [provider]: raw.profiles }, [provider])[
    provider
  ];
  return {
    id,
    name,
    provider,
    path,
    format,
    args,
    profiles,
    enabled: raw.enabled === true,
  };
}
export const fingerprint = (a) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        a.provider,
        a.path,
        a.format,
        a.args.Proposal,
        a.args.Confidence,
        a.profiles.Proposal,
        a.profiles.Confidence,
      ]),
    )
    .digest("hex");
export function validateList(input, previous, verified) {
  ensure(
    Array.isArray(input) && input.length <= 26,
    "Up to 26 agents are supported",
  );
  const list = input.map(normalize);
  ensure(
    list.some((a) => a.enabled),
    "Enable at least one agent",
  );
  ensure(
    new Set(list.map((a) => a.id)).size === list.length &&
      new Set(list.map((a) => a.name.toLowerCase())).size === list.length,
    "Each agent needs a unique name and ID",
  );
  for (const a of list) {
    const key = fingerprint(a);
    const old = previous.find((x) => x.id === a.id);
    const preset = defaults().find((x) => x.id === a.id);
    ensure(
      !old || old.provider === a.provider,
      "Duplicate or create an agent to change provider",
    );
    a.verified =
      verified.has(key) || !!(old?.verified && fingerprint(old) === key);
    const standard =
      preset && !a.path && !a.args.Proposal.length && !a.args.Confidence.length;
    ensure(
      !a.enabled || standard || a.verified,
      "Test " + a.name + " before enabling it",
    );
  }
  return list;
}
export function executionAgent(round, agents, name) {
  const participant = round.participants.find((a) => a.name === name);
  const current = agents.find((a) => a.id === participant?.id);
  ensure(
    current?.enabled,
    "This agent was removed or disabled. Re-enable it or start a new round.",
  );
  const config = (a) =>
    JSON.stringify([
      a.provider,
      a.path,
      a.format,
      a.args.Execution,
      a.profiles.Execution,
    ]);
  ensure(
    config(current) === config(participant),
    "Execution settings changed. Start a new round to use the new configuration.",
  );
  return participant;
}
export async function probe(config, signal) {
  const cwd = mkdtempSync(join(tmpdir(), "roundtable-check-"));
  const marker = randomUUID().slice(0, 8);
  const file = join(cwd, "sample.txt");
  writeFileSync(file, marker);
  const check = () =>
    ensure(
      readdirSync(cwd).length === 1 && readFileSync(file, "utf8") === marker,
      "Probe workspace was modified",
    );
  const ask = (phase, prompt) =>
    run({
      name: config.provider,
      config,
      phase,
      profile: config.profiles[phase],
      cwd,
      signal,
      prompt,
      update: () => {},
    });
  try {
    await checkLogin(config.provider, cwd, signal, config);
    const reply = await ask(
      "Proposal",
      "Read sample.txt in the current directory using a read-only file tool. Do not search the web. " +
        (config.provider === "Codex"
          ? "Use a read-only command such as cmd.exe /d /c type on Windows."
          : "Never run shell commands.") +
        " Make no changes. Return only its exact contents.",
    );
    check();
    ensure(
      reply.trim().includes(marker),
      "Could not verify read access to sample.txt. Check login, CLI arguments and file tools.",
    );
    const scores = await ask(
      "Confidence",
      "Use supplied context only. No tools or searches. Score plan A (read a file) and B (guess its contents) for accurately reporting a local file. Return only a JSON array of two objects with fields plan (A or B), confidence (integer 0-100), reason (brief string).",
    );
    check();
    parseScores(scores, ["A", "B"]);
  } finally {
    try {
      unlinkSync(file);
      rmdirSync(cwd);
    } catch {}
  }
}

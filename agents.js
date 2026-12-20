import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, delimiter } from "node:path";
import { createInterface } from "node:readline";

const win = process.platform === "win32";
function locate(name, shim) {
  if (!win) return [name];
  for (const dir of process.env.PATH.split(delimiter).filter(Boolean)) {
    const exe = join(dir, name + ".exe");
    if (existsSync(exe)) return [exe];
    if (shim && existsSync(join(dir, shim))) {
      const bin = join(dir, shim);
      return bin.endsWith(".js") ? [process.execPath, bin] : [bin];
    }
  }
  return [name + ".exe"];
}
const restrictions = {
  permissions: {
    deny: [
      "write_file(*)",
      "command(*)",
      "unsandboxed(*)",
      "mcp(*)",
      "execute_url(*)",
      "download_url(*)",
    ],
  },
};
export const agents = {
  Codex: (work, prompt) => ({
    cmd: [
      ...locate("codex", "node_modules/@openai/codex/bin/codex.js"),
      "exec",
      "--ephemeral",
      "--skip-git-repo-check",
      "--json",
      ...(work
        ? ["--dangerously-bypass-approvals-and-sandbox"]
        : [
            "--ignore-user-config",
            ...(win ? ["-c", 'windows.sandbox="unelevated"'] : []),
            "--sandbox",
            "read-only",
            "-c",
            'approval_policy="never"',
          ]),
      "-",
    ],
    input: prompt,
  }),
  Claude: (work, prompt) => ({
    cmd: [
      ...locate(
        "claude",
        "node_modules/@anthropic-ai/claude-code/bin/claude.exe",
      ),
      "-p",
      "--verbose",
      "--output-format",
      "stream-json",
      "--no-session-persistence",
      ...(work
        ? ["--dangerously-skip-permissions"]
        : [
            "--strict-mcp-config",
            "--permission-mode",
            "dontAsk",
            "--tools",
            "Read,Glob,Grep",
            "--allowedTools",
            "Read,Glob,Grep",
            "--setting-sources",
            "",
          ]),
    ],
    input: prompt,
  }),
  Antigravity: (work, prompt) => ({
    cmd: [
      ...locate("agy"),
      "--no-server",
      "--output-format",
      "stream-json",
      ...(work
        ? ["--dangerously-skip-permissions"]
        : [
            "--sandbox",
            "--mode",
            "plan",
            "--settings",
            JSON.stringify(restrictions),
          ]),
      "-p",
      prompt,
    ],
  }),
};

export function stop(child) {
  if (!child.pid) return;
  if (win)
    spawn("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    }).on("error", () => child.kill());
  else
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill();
    }
}
export function launch({ cmd, input }, cwd) {
  const child = spawn(cmd[0], cmd.slice(1), {
    cwd,
    windowsHide: true,
    detached: !win,
    stdio: "pipe",
  });
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  return child;
}

function clean(text) {
  return String(text)
    .replace(/(?:Bearer\s+|sk-|ghp_|eyJ)[\w.+/-]{15,}/gi, "[redacted]")
    .slice(0, 450);
}
export async function checkLogin(name, cwd, signal) {
  if (!["Codex", "Claude"].includes(name)) return;
  const { cmd } = agents[name](false, "");
  const args =
    name === "Claude"
      ? [cmd[0], "auth", "status", "--json"]
      : [...cmd.slice(0, cmd.indexOf("exec")), "login", "status"];
  await new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = launch({ cmd: args }, cwd);
    let out = "";
    child.stdout.on("data", (s) => {
      if (name === "Claude") out += s;
    });
    child.stderr.resume();
    const abort = () => stop(child);
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, 12000);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (signal.aborted) return reject(Error("Cancelled"));
      if (code !== 0 || /"loggedIn"\s*:\s*false/.test(out))
        reject(
          Error(
            "Login check failed. Run " +
              (name === "Claude" ? "claude auth login" : "codex login") +
              " in your terminal and retry.",
          ),
        );
      else resolve();
    });
  });
}
const trouble =
  /failed to authenticate|not logged in|login required|please (?:sign|log) in|authentication (?:failed|required)|permission denied|approval required|permission required|rate limit exceeded|quota exceeded|out of credits|network error|ECONN\w+|ENOTFOUND|unable to connect|too many requests|waiting for approval|password:|\[y\/n\]/i;

export function run({
  name,
  work = false,
  prompt,
  cwd,
  signal,
  update,
  spec,
  idle = work ? 180000 : 90000,
}) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    if (win && name === "Antigravity" && JSON.stringify(prompt).length > 30000)
      return reject(
        Error(
          "Prompt too long for Windows. Reduce history depth or shorten the request.",
        ),
      );
    const child = launch(spec || agents[name](work, prompt), cwd);
    let final = "",
      problem = "",
      last = "",
      diagnostic = "",
      timer,
      warning,
      finished = false,
      tail = "";
    const abort = () => fail("Cancelled");
    const limit = setTimeout(
      () => fail("Time limit reached"),
      work ? 3600000 : 180000,
    );
    function finish(error) {
      if (finished) return;
      finished = true;
      clearTimeout(limit);
      clearTimeout(timer);
      clearTimeout(warning);
      signal.removeEventListener("abort", abort);
      if (error) reject(Error(clean(error)));
      else resolve(final.trim());
    }
    function fail(msg) {
      if (finished) return;
      stop(child);
      finish(msg);
    }
    function notify(msg, alert = false) {
      if (!finished && msg && last !== msg) {
        last = msg;
        update(clean(msg), alert);
      }
    }
    function heartbeat() {
      clearTimeout(timer);
      clearTimeout(warning);
      warning = setTimeout(
        () =>
          notify(
            "No activity for 30 seconds. Check the agent or cancel.",
            true,
          ),
        30000,
      );
      timer = setTimeout(() => fail("Agent stopped responding"), idle);
    }
    signal.addEventListener("abort", abort, { once: true });
    heartbeat();
    child.once("error", (e) =>
      finish(
        e.code === "ENOENT"
          ? "CLI missing from PATH or working directory unavailable"
          : e.message,
      ),
    );
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (data) => {
      if (finished) return;
      tail = (tail + data).slice(-1600);
      diagnostic = clean(tail.trim().split("\n").at(-1));
      if (trouble.test(tail) || /\bERROR\b/i.test(data))
        notify(diagnostic, true);
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (finished) return;
      let j;
      try {
        j = JSON.parse(line);
      } catch {
        if (trouble.test(line)) notify(line, true);
        return;
      }
      heartbeat();
      const { item, step_update: s } = j;
      if (
        j.type === "error" ||
        j.type === "turn.failed" ||
        j.event === "error" ||
        j.is_error ||
        j.rate_limit_info?.status === "rejected"
      ) {
        problem =
          j.error?.message ||
          j.message?.text ||
          j.result?.error ||
          j.result ||
          j.message ||
          j.error ||
          "Agent request rejected";
        notify(
          typeof problem === "string" ? problem : JSON.stringify(problem),
          true,
        );
      }
      if (item?.type === "agent_message" && j.type === "item.completed") {
        notify(item.text);
        if (item.phase !== "commentary") final = item.text;
      }
      if (j.type === "item.started")
        notify(item?.tool || item?.type || "Working");
      if (item?.exit_code > 0) notify("Command exited " + item.exit_code, true);
      if (j.type === "assistant" && Array.isArray(j.message?.content)) {
        for (const part of j.message.content) {
          if (part.type === "tool_use") notify("Using " + part.name);
          if (part.type === "text")
            notify(part.text, part.text.startsWith("BLOCKED:"));
        }
      }
      if (j.message?.content?.some?.((v) => v.is_error))
        notify("Tool reported an error", true);
      if (s) {
        if (/error|fail|wait.*permission/i.test(s.state))
          notify(s.tool_name + " " + s.state, true);
        else if (s.tool_name) notify("Using " + s.tool_name);
        else if (s.text_delta) notify("Writing response");
      }
      if (j.type === "result") final = j.result || "";
      if (j.event === "result") {
        final = j.result?.response || "";
        if (j.result?.status !== "SUCCESS")
          problem = final || j.result?.error || "Agent did not finish";
      }
      if (/^BLOCKED:/i.test(final)) notify(final, true);
    });
    child.once("close", (code) => {
      if (finished) return;
      if (
        problem ||
        code !== 0 ||
        typeof final !== "string" ||
        !final.trim() ||
        /^BLOCKED:/i.test(final)
      )
        finish(
          problem ||
            final ||
            diagnostic ||
            "No usable response (exit " + code + ")",
        );
      else finish();
    });
  });
}

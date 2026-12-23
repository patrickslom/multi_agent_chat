# Roundtable

A single-owner local chat for Codex, Claude Code and Antigravity.

## Start

Install npm and the CLI agents on the host. Sign in to each agent you want to use from the same OS account that runs the server. The app login is separate.

```sh
npm ci
npm start
```

Open [Roundtable](http://127.0.0.1:4173) and create the owner account on first launch. Run `npm test` for the offline checks. The npm scripts use a project-local Node 24 runtime with SQLite. Stop a foreground server with Ctrl+C.

Use a trusted, disposable OS account or VM. Keep the server on loopback. Anyone who can reach an unclaimed first launch can create the owner account. For a VPS use an SSH tunnel such as `ssh -N -L 4173:127.0.0.1:4173 user@host` and the same local URL. Windows was tested. macOS, Linux and VPS operation still need verification with the relevant native CLIs.

## Use

1. Pick a working directory below the message box. The default is the server's launch directory. Use Settings to select participants, set prior round depth and write preferences.
2. Submit a message. Read-only subprocesses investigate in parallel. Each responding agent estimates the chance of success of every proposal, including its own, from 0 to 100. The highest equally weighted average wins. Only complete evaluations count. Ties or no valid scores leave the choice to you. These estimates are subjective, not measured success rates.
3. Compare responses side by side. Expand Confidence breakdown for individual scores and reasons. Open Investigation or Scoring in each column for timestamps, models, durations and tool activity. Choosing an alternative saves your choice without running anything. You can reject, revise or approve.
4. Green Light shows the workspace and proposal before approval. The selected CLI starts in a separate process with the host account's write and terminal permissions. It can act outside the working directory. There is no app-level sandbox for workers. Review the target and proposal carefully. Cancellation cannot undo completed actions.
5. Start another conversation at any time. History remains available. Prior context is limited to the same chat and workspace, with bounded excerpts and a prompt size cap. Preferences and up to ten recent overrides carry across chats and workspaces and go to the enabled providers. Forgetting an override stops its future use as decision memory. The historic decision remains.

## Agent Manager

Open **Settings → Agents**. Expand an agent to edit, test, duplicate, disable or remove it. Restore defaults resets an original preset. To recover a removed preset, choose it and click **Add agent**. Save applies the entire form. Cancel discards edits.

To compare models, duplicate a preset, name the copy and set its models. Run **Test connection**, enable the copy and save. Each instance proposes and scores independently. Keep 1–26 agents enabled.

Choose **Custom → Add agent** for other compatible CLIs. Sign in on the host. Use a trusted executable, preferably an absolute path. Arguments are JSON arrays of separate strings. A CLI that supports these example flags could use:

```json
["--read-only", "--model", "{model}", "--prompt", "{prompt}"]
```

Configure arguments separately for investigation, scoring and execution. Without a standalone `{prompt}` argument, the prompt goes to stdin. Use `{model}` and `{effort}` for substitutions. The built-in presets already supply flags and prompt handling. Their argument fields accept extras.

Custom output can be plain text, a JSON object with a string `response`, `result` or `text` field, or an event stream matching an existing adapter. In plain text mode the scoring answer is a raw JSON array.

Testing makes two real CLI requests in a temporary folder to verify file reading and scoring. It checks for changes in that folder and never runs the execution command. Equivalent tested configurations can reuse verification.

**Trust boundary** — Custom programs and executable overrides run as the host account, including during tests. A successful test cannot prove isolation. Configure read-only controls for investigation and scoring. Keep credentials out of arguments. Configurations are saved in SQLite and retained in historical rounds.

## Research and models

Investigation starts with the supplied context, existing knowledge and relevant local files. Agents are instructed to search the web only when explicitly requested or needed for accuracy. This is guidance. A provider can still initiate a search. Scoring uses the supplied material only. A detected scoring tool call invalidates that evaluation. Approved execution keeps its normal tools.

Settings supports separate model IDs and effort levels for investigation, scoring and execution. Blank fields keep CLI defaults. Try low effort for scoring first. A model may reject unsupported options. New rounds capture their configurations. Removing or disabling an agent blocks pending executions. Start a fresh round after changing execution settings.

Names without a qualifier are reported by the CLI. A default label indicates the local CLI catalog or settings. A requested label indicates an explicit override that the stream did not confirm. Historical rounds without model data remain unlabeled by model. Model discovery reads the local Codex catalog and Antigravity model list and uses common Claude aliases. Suggestions depend on CLI versions and account access.

## Blockers and recovery

Keep the page open for live in-app alerts. The banner links to the affected conversation. Expand Activity for details. A failed participant drops out. You can also skip a slow participant. A transient read-only failure gets one retry. A new round reruns deliberation. Execution retries require approval and may repeat earlier work.

Codex and Claude have login prechecks. Antigravity and expired sessions that pass status checks rely on live errors. For sign-in failures use `codex login`, `claude auth login` or `agy login` in a terminal, then retry. The application never asks for CLI tokens.

After 30 seconds without recognized activity the app warns you. Read-only calls time out after 90 seconds of inactivity or 3 minutes total. Workers time out after 3 minutes of inactivity or 1 hour total. Detection depends on each CLI's output. Process-tree termination is best effort. After a crash, check for surviving processes and partially applied changes before retrying.

## Storage and adapters

The default database is `~/.roundtable/chat.sqlite`. Set `ROUNDTABLE_HOME` to change the data directory or `PORT` to change the port. Passwords use salted scrypt. Sessions expire after 24 hours or server restart. History and preferences are stored in plain SQLite. Keep the data directory private and outside the project being reviewed. Back it up while stopped.

`agents.js` defines commands, permission flags, event parsing and process control. New event formats require parser support. `registry.js` validates agent configurations and tests connections. `rounds.js` handles deliberation, selection and approval. `server.js` owns authentication, SQLite and server-sent events.

The client uses native HTML, CSS and JavaScript. CLI behavior and access controls can change with updates. The read-only settings are CLI controls, not OS isolation. Antigravity uses [permission deny rules](https://antigravity.google/docs/permissions/) alongside sandbox and plan mode.

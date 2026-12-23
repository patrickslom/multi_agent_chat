const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const btn = (act, label, id = "", cls = "") =>
  `<button type="button" class="${cls}" data-act="${act}" data-id="${esc(id)}">${esc(label)}</button>`;
const time = (n) =>
  new Date(n).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const box = $("textarea"),
  dialog = $("dialog"),
  form = $("#modal");
let state,
  chat = sessionStorage.chat || crypto.randomUUID(),
  cwd,
  events,
  seq = 0,
  alerts = [],
  timer,
  opening = true;
function error(e) {
  const t = $("#toast");
  (dialog.open ? form : document.body).append(t);
  t.textContent = e.message;
  t.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (t.hidden = true), 7000);
}
async function post(path, data = {}, signal) {
  const res = await fetch("/" + path, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (res.status === 401) location.reload();
  if (!res.ok) throw Error((await res.json()).error);
}
function show(title, content, onSubmit, label = "Save") {
  if (form.contains($("#alerts"))) $("header").after($("#alerts"));
  form.innerHTML = `<h2>${title}</h2>${content}<div class="actions">${btn("close", "Cancel")}<button class="primary">${label}</button></div>`;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const b = form.querySelector(".primary");
    b.disabled = true;
    try {
      await onSubmit(new FormData(form));
      dialog.close();
      await refresh();
    } catch (e) {
      error(e);
    } finally {
      b.disabled = false;
    }
  };
  dialog.showModal();
  form.prepend($("#alerts"));
}
dialog.addEventListener("close", () => {
  if ($("#toast")) document.body.append($("#toast"));
  $("header").after($("#alerts"));
});
const phases = {
  Proposal: "Investigation",
  Confidence: "Scoring",
  Execution: "Execution",
};
function editor(a) {
  const custom = a.provider === "Custom";
  const info = state.catalog[a.provider] || {
    efforts: ["none", "low", "medium", "high", "xhigh", "max"],
  };
  const built = state.presets.some((p) => p.id === a.id);
  return `<details class="agent-editor" data-provider="${a.provider}" data-key="${a.id}">
 <summary><strong>${esc(a.name)}</strong> <small>${a.provider} · ${a.enabled ? "Enabled" : "Disabled"}</small></summary>
 <label class="check"><input type="checkbox" name="enabled" ${a.enabled ? "checked" : ""}> Enable for new rounds</label>
 <label>Display name<input name="agent-name" maxlength="48" required value="${esc(a.name)}"></label>
 <label>Executable<input name="path" placeholder="${custom ? "CLI name or absolute path" : "Automatic · " + a.provider}" value="${esc(a.path)}"></label>
 ${
   custom
     ? `<label>Output format<select name="format">${[
         ["text", "Plain text"],
         ["json", "JSON · response, result or text"],
         ["native", "Compatible CLI event stream"],
       ]
         .map(
           ([v, l]) =>
             `<option value="${v}" ${a.format === v ? "selected" : ""}>${l}</option>`,
         )
         .join("")}</select></label>
 <p class="risk">Only use trusted programs. They run as your OS account. Configure read-only arguments for investigation and scoring. A test cannot guarantee isolation.</p>
 <p>Enter arguments as a JSON array, e.g. <code>["--read-only","--model","{model}"]</code>. Prompts use stdin unless one argument is <code>{prompt}</code>. Use <code>{model}</code> and <code>{effort}</code> where required.</p>`
     : `<p>Preset handles login, prompt, output, permissions and model flags. Extra arguments are JSON arrays of strings. Leave blank for defaults.</p>`
 }
 <datalist id="models-${a.id}">${(info.models || []).map((m) => `<option value="${esc(m)}"></option>`).join("")}</datalist>
 ${Object.entries(phases)
   .map(([p, title]) => {
     const profile = a.profiles?.[p] || {};
     return `<fieldset><legend>${title}</legend>
 <label>Model<input name="${p}" list="models-${a.id}" maxlength="100" value="${esc(profile.model)}" placeholder="${esc(info.default || "CLI default")}"></label>
 <label>Effort<select name="${p}-effort"><option value="">Default</option>${info.efforts.map((e) => `<option ${e === profile.effort ? "selected" : ""}>${e}</option>`).join("")}</select></label>
 <label class="arguments">${custom ? "Arguments" : "Extra arguments"}<input name="${p}-args" value="${esc(a.args?.[p]?.length ? JSON.stringify(a.args[p]) : "")}" placeholder="[]"></label></fieldset>`;
   })
   .join("")}
 <div class="actions">${btn("test-agent", "Test connection", a.id, "test")}${btn("duplicate", "Duplicate", a.id)}${built ? btn("restore", "Restore defaults", a.id) : ""}${btn("remove-agent", "Remove", a.id)}</div>
 <output role="status">${a.verified ? "Last saved configuration passed." : ""}</output></details>`;
}
function readEditor(el) {
  const value = (name) =>
    el.querySelector('[name="' + name + '"]').value.trim();
  const args = {},
    profiles = {};
  for (const p of Object.keys(phases)) {
    try {
      args[p] = JSON.parse(value(p + "-args") || "[]");
    } catch {
      throw Error(phases[p] + " arguments must be a JSON array");
    }
    profiles[p] = { model: value(p), effort: value(p + "-effort") };
  }
  return {
    id: el.dataset.key,
    provider: el.dataset.provider,
    name: value("agent-name"),
    path: value("path"),
    format: el.dataset.provider === "Custom" ? value("format") : "native",
    args,
    profiles,
    enabled: el.querySelector('[name="enabled"]').checked,
  };
}
function editors() {
  return [...form.querySelectorAll(".agent-editor")];
}
function addEditor(a) {
  const target = form.querySelector("#agent-list");
  target.insertAdjacentHTML("beforeend", editor(a));
  const el = target.lastElementChild;
  el.open = true;
  el.querySelector('[name="agent-name"]').select();
  el.scrollIntoView({ block: "start" });
}
function changeAgent(act, b) {
  const el = b.closest(".agent-editor");
  const preset = state.presets.find((a) => a.id === el?.dataset.key);
  if (act === "add-agent") {
    const type = form.querySelector("#preset").value;
    const original = state.presets.find((p) => p.provider === type);
    if (original && !editors().some((e) => e.dataset.key === type))
      return addEditor(original);
    return addEditor({
      ...original,
      id: crypto.randomUUID(),
      provider: type,
      enabled: false,
      name: type + " " + (editors().length + 1),
    });
  }
  if (act === "duplicate") {
    const original = readEditor(el);
    return addEditor({
      ...original,
      id: crypto.randomUUID(),
      enabled: false,
      name: original.name.slice(0, 41) + " copy",
    });
  }
  if (act === "remove-agent") return el.remove();
  if (act === "restore") {
    el.outerHTML = editor(preset);
    return;
  }
  if (act === "test-agent") return testAgent(el, b);
}
async function testAgent(el, b) {
  const output = el.querySelector("output");
  const agent = readEditor(el);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  dialog.addEventListener("close", cancel, { once: true });
  b.disabled = true;
  output.textContent = "Testing CLI access, file reading and scoring…";
  try {
    await post("test-agent", { agent }, controller.signal);
    if (el.isConnected)
      output.textContent =
        JSON.stringify(readEditor(el)) === JSON.stringify(agent)
          ? "Passed · File read and scoring verified. Enable and save when ready."
          : "Settings changed. Test again.";
  } catch (e) {
    output.textContent = "Test failed · " + e.message;
  } finally {
    b.disabled = false;
    dialog.removeEventListener("close", cancel);
  }
}
form.addEventListener("input", (e) => {
  const el = e.target.closest(".agent-editor");
  if (!el) return;
  const a = el.querySelector('[name="agent-name"]');
  el.querySelector("strong").textContent = a.value;
  el.querySelector("small").textContent =
    el.dataset.provider +
    " · " +
    (el.querySelector('[name="enabled"]').checked ? "Enabled" : "Disabled");
  if (e.target.name !== "enabled") el.querySelector("output").textContent = "";
});
function preferences() {
  const s = state.settings;
  show(
    "Settings",
    `<h3>Agents</h3>
    <p>Open an agent to edit or duplicate it. Test new agents before enabling them. Tests make two CLI requests in a temporary folder. Never enter credentials here.</p>
    <div id="agent-list">${s.agents.map(editor).join("")}</div>
    <div class="row"><select aria-label="Agent preset" id="preset"><option>Custom</option>${state.presets.map((a) => `<option>${a.provider}</option>`).join("")}</select>${btn("add-agent", "＋ Add agent")}</div>
    ${btn("quick-score", "Set all scoring effort to low")}
    <p>Changes apply when you save. Removing an agent keeps its history. Add a removed preset again to restore it.</p>
    <label>Prior rounds per request (0–20)<input type="number" required min="0" max="20" name="depth" value="${s.depth}"></label>
  <label>Persistent preferences<textarea name="preferences" maxlength="1500">${esc(s.preferences)}</textarea></label>
  <h3>Decision memory</h3><p>The last ten overrides guide future proposals and confidence scores across conversations. Forgetting removes them from future prompts. History stays intact.</p>
  ${s.memory.length ? btn("forget", "Forget all", "all") : ""}
  ${s.memory.map((m) => `<details><summary>${esc(m.request.slice(0, 60))}</summary><p>Winner · ${esc(m.winner)}</p><p>Chosen · ${esc(m.chosen)}</p><p>${esc(m.reason)}</p>${btn("forget", "Forget", m.id)}</details>`).join("")}`,
    (f) =>
      post("settings", {
        depth: f.get("depth"),
        preferences: f.get("preferences"),
        agents: editors().map(readEditor),
        revision: s.revision,
      }),
  );
}
function pct(n) {
  return n == null ? "—" : Number(n.toFixed(1)) + "%";
}
function matrix(r) {
  const rows = r.calls.filter((a) => a.ratings);
  if (!rows.length) return "";
  return `<details class="scores" id="scores-${r.id}"><summary>Confidence breakdown · ${rows.length} of ${r.order.length} evaluations</summary>
    <div class="table-wrap"><table><thead><tr><th scope="col">Evaluator</th>${r.order.map((n) => `<th scope="col">${esc(n)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((a) => `<tr><th scope="row">${esc(a.name)}</th>${a.ratings.map((x) => `<td>${pct(x.score)}</td>`).join("")}</tr>`).join("")}</tbody>
    ${r.averages?.length ? `<tfoot><tr><th scope="row">Average</th>${r.averages.map((n) => `<td>${pct(n)}</td>`).join("")}</tr></tfoot>` : ""}</table></div>
    ${rows.map((a) => `<h3>${esc(a.name)}’s assessment</h3>${a.ratings.map((x) => `<p><b>${esc(x.name)} · ${pct(x.score)}</b> &nbsp;${esc(x.reason)}</p>`).join("")}`).join("")}</details>`;
}
let clockOffset = 0;
function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60
    ? s + "s"
    : Math.floor(s / 60) + "m " + String(s % 60).padStart(2, "0") + "s";
}
function duration(a) {
  if (!a.start) return "";
  if (a.end) return elapsed(a.end - a.start);
  if (a.status !== "Running") return "—";
  return `<time data-start="${Number(a.start)}">${elapsed(Date.now() + clockOffset - a.start)}</time>`;
}
setInterval(() => {
  for (const t of document.querySelectorAll("time[data-start]")) {
    const value = elapsed(Date.now() + clockOffset - Number(t.dataset.start));
    if (t.textContent !== value) t.textContent = value;
  }
}, 250);
function modelName(a) {
  if (a.model) return esc(a.model);
  if (a.profile?.model) return esc(a.profile.model) + " · requested";
  if (a.profile?.defaultModel)
    return esc(a.profile.defaultModel) + " · default";
  return a.profile ? "CLI default" : "Model unrecorded";
}
function metrics(a) {
  return `<div class="metrics"><span>${modelName(a)}${a.profile?.effort ? " · " + esc(a.profile.effort) : ""}</span><b>${duration(a)}</b></div>`;
}
function activity(r, a) {
  return `<details class="activity" id="log-${r.id}-${r.calls.indexOf(a)}"><summary>${phases[a.phase] || a.phase} · ${a.status} · ${duration(a)}</summary>
    ${metrics(a)}${a.log.map((l) => `<p class="${l.alert ? "risk" : ""}"><small>${new Date(l.time).toLocaleTimeString()} · +${elapsed(l.time - a.start)}</small><br>${esc(l.text)}</p>`).join("")}</details>`;
}
function card(r) {
  const review = r.status === "Review",
    selected = r.selected || r.choice,
    primary = selected || r.winner;
  const proposals = r.calls.filter((a) => a.phase === "Proposal");
  const active = ["Investigating", "Scoring", "Voting", "Executing"].includes(
    r.status,
  );
  const progress = (
    a,
  ) => `<p class="${a.status === "Blocked" ? "risk" : ""}">${esc(a.log.at(-1)?.text || a.status)}</p>
  ${a.status === "Running" && a.phase !== "Execution" ? btn("skip", "Continue without " + a.name, r.id + "/" + a.name) : ""}`;
  const columns = proposals
    .map((a) => {
      const won = a.name === r.winner,
        chosen = a.name === selected,
        complete = a.status === "Complete";
      const score = r.averages?.[r.order?.indexOf(a.name)];
      const label = chosen
        ? "Selected"
        : won
          ? r.order.length === 1
            ? "Only response"
            : "Winner"
          : !complete
            ? a.status === "Running"
              ? "Investigating"
              : a.status
            : "";
      const first = a.name === primary;
      const scoring = r.calls.find(
        (c) => c.name === a.name && c.phase === "Confidence",
      );
      return `<section class="plan ${won ? "won" : ""} ${chosen ? "chosen" : ""}">
    <div class="plan-head"><b>${esc(a.name)}</b>${label ? `<span>${label}</span>` : ""}</div>
    ${metrics(a)}
    ${complete ? `<div class="answer">${esc(a.answer)}</div>` : progress(a)}
    <div class="plan-foot">
    ${activity(r, a)}
    ${scoring ? `${scoring.status === "Running" || scoring.status === "Blocked" ? `<b>Scoring</b>${metrics(scoring)}${progress(scoring)}` : ""}${activity(r, scoring)}` : ""}
    ${score != null ? `<div class="confidence"><strong>${pct(score)}</strong> confidence</div>` : ""}
    ${review && complete ? btn(first ? "approve" : "select", first ? "Green Light" : "Choose " + a.name, r.id + "/" + a.name, first ? "primary" : "alternative") : ""}
    </div></section>`;
    })
    .join("");
  const other = r.calls
    .filter((a) => a.phase !== "Proposal" && a.phase !== "Confidence")
    .map((a) => {
      const header = `<div class="row"><b>${esc(a.name)} · ${a.phase} ${a.vote ? "→ " + esc(a.vote) : ""}</b><span class="tag ${a.status}">${a.status}</span></div>`;
      const text = a.answer ? `<div class="answer">${esc(a.answer)}</div>` : "";
      return (
        header +
        metrics(a) +
        (["Running", "Blocked"].includes(a.status) ? progress(a) : "") +
        text +
        activity(r, a)
      );
    })
    .join("");
  return `<article id="r${r.id}"><div class="request">${esc(r.message)}</div>
  <div class="row"><small>${time(r.time)} · ${esc(r.cwd)}</small><span class="tag ${r.status}">${r.status}</span></div>
  ${review && !primary ? `<p>${r.averages?.length ? "Confidence tie." : r.averages ? "No complete scores." : "No clear winner."} Choose a proposal below.</p>` : ""}
  <div class="plans count-${proposals.length}">${columns}</div>
  ${r.reason ? `<p>Selection note · ${esc(r.reason)}</p>` : ""}
  ${r.error ? `<p class="risk">${esc(r.error)}</p>` : ""}
  ${matrix(r)}
  ${other}
  <div class="actions">${review ? (r.calls.some((a) => a.status === "Blocked") ? btn("retry", "Retry round", r.id) : "") + btn("revise", "Request revision", r.id) + btn("reject", "Reject", r.id) : active ? btn("cancel", "Cancel", r.id) : ["Blocked", "Cancelled"].includes(r.status) ? btn("retry", r.selected ? "Retry execution" : "Retry round", r.id) : ""}</div></article>`;
}
function renderAlerts() {
  $("#alerts").innerHTML = alerts
    .map(
      (a, i) =>
        `<div class="row">${btn("jump", a.name + " · " + a.text, i)}${btn("dismiss", "×", i)}</div>`,
    )
    .join("");
}
function render() {
  const list = state.list,
    rounds = state.rounds;
  const threads = new Map();
  for (const r of list) {
    if (!threads.has(r.chat))
      threads.set(r.chat, { title: r.message, count: 0 });
    const t = threads.get(r.chat);
    if (["Investigating", "Scoring", "Voting", "Executing"].includes(r.status))
      t.count++;
    t.last = r.time;
    if (r.status === "Blocked") t.blocked = true;
  }
  $("nav").innerHTML =
    [...threads]
      .sort((a, b) => b[1].last - a[1].last)
      .map(([id, t]) =>
        btn(
          "open",
          (t.count ? "● " : t.blocked ? "! " : "") + t.title,
          id,
          id === chat ? "current" : "",
        ),
      )
      .join("") || "<p>No conversations yet</p>";
  $("#title").textContent = threads.get(chat)?.title || "New conversation";
  $("#logout").textContent = "Sign out · " + state.user;
  cwd ??= rounds.at(-1)?.cwd || state.cwd;
  $("#folder").textContent = "▱  " + cwd;
  $("#folder").title = cwd;
  $("#agents").textContent =
    state.settings.enabled.join("   ·   ") +
    "    /    Read-only until approved";
  const sc = $("#scroll"),
    bottom = opening || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 90;
  const open = [...document.querySelectorAll("#feed details[open]")].map(
    (d) => d.id,
  );
  $("#feed").innerHTML =
    rounds.map(card).join("") ||
    `<div class="welcome"><i class="mark"></i><h1>What shall we work on?</h1><p>Ask once. Compare plans and confidence scores, then choose who executes.</p><div>${state.settings.enabled.map((n) => `<span>${esc(n)}</span>`).join("")}</div></div>`;
  for (const id of open)
    if (document.getElementById(id)) document.getElementById(id).open = true;
  if (bottom) sc.scrollTop = sc.scrollHeight;
  opening = false;
}
async function refresh() {
  const n = ++seq;
  const s = await (
    await fetch("/state?chat=" + encodeURIComponent(chat))
  ).json();
  if (n !== seq) return;
  state = s;
  if (s.serverTime) clockOffset = s.serverTime - Date.now();
  $("#auth").hidden = !!s.user;
  $("#app").hidden = !s.user;
  sessionStorage.chat = chat;
  if (!s.user) {
    if (events) return location.reload();
    $("#heading").textContent = s.setup
      ? "Create your account"
      : "Welcome back";
    $("#subtitle").textContent = s.setup
      ? "Set up the owner of this local workspace."
      : "Sign in to your workspace.";
    $("#login button").textContent = s.setup ? "Create account →" : "Sign in →";
    $("#login input[type=password]").autocomplete = s.setup
      ? "new-password"
      : "current-password";
    return;
  }
  if (!events) {
    events = new EventSource("/events");
    events.onopen = () => ($("#live").textContent = "● Live");
    events.onerror = () => {
      $("#live").textContent = "Disconnected · reconnecting";
      refresh().catch(error);
    };
    events.onmessage = (e) => {
      const a = JSON.parse(e.data);
      if (a) {
        alerts.unshift(a);
        renderAlerts();
      }
      refresh().catch(error);
    };
  }
  render();
}
$("#login").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await post("login", {
      setup: state.setup,
      ...Object.fromEntries(new FormData(e.target)),
    });
    e.target.reset();
    await refresh();
  } catch (e) {
    error(e);
  }
};
async function openChat(id) {
  sessionStorage["draft" + chat] = box.value;
  chat = id;
  sessionStorage.chat = chat;
  box.value = sessionStorage["draft" + id] || "";
  cwd = undefined;
  opening = true;
  $("aside").classList.remove("visible");
  await refresh();
  box.focus();
}
$("#compose").onsubmit = async (e) => {
  e.preventDefault();
  const message = box.value.trim();
  if (!message) return;
  box.value = "";
  opening = true;
  try {
    await post("send", { chat, message, cwd });
    await refresh();
  } catch (e) {
    if (!box.value) box.value = message;
    error(e);
  }
};
box.onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("#compose").requestSubmit();
  }
};
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const { act, id } = b.dataset;
  try {
    if (act === "new") return await openChat(crypto.randomUUID());
    if (act === "menu") return $("aside").classList.toggle("visible");
    if (act === "open") return await openChat(id);
    if (act === "logout") {
      await post("logout");
      sessionStorage.clear();
      location.reload();
      return;
    }
    if (act === "close") return dialog.close();
    if (act === "settings") return preferences();
    if (
      [
        "add-agent",
        "duplicate",
        "restore",
        "remove-agent",
        "test-agent",
      ].includes(act)
    )
      return await changeAgent(act, b);
    if (act === "quick-score") {
      for (const select of form.querySelectorAll(
        'select[name="Confidence-effort"]',
      )) {
        if (
          select.querySelector('option[value="low"]') ||
          [...select.options].some((o) => o.value === "low")
        )
          select.value = "low";
        select.closest("details").open = true;
      }
      return;
    }
    if (act === "forget") {
      await post("forget", { id });
      await refresh();
      dialog.close();
      return;
    }
    if (act === "folder")
      return show(
        "Working directory",
        `<p>Use an absolute path on the server. Agents can inspect this folder. Choose a disposable workspace.</p><input name="cwd" required value="${esc(cwd)}">`,
        (f) => {
          cwd = f.get("cwd");
        },
        "Use folder",
      );
    if (act === "dismiss") {
      alerts.splice(+id, 1);
      renderAlerts();
      return;
    }
    if (act === "jump") {
      const a = alerts[id];
      dialog.close();
      await openChat(a.chat);
      document.getElementById("r" + a.id)?.scrollIntoView();
      return;
    }
    const [rid, name] = id.split("/"),
      r = state.rounds.find((r) => r.id === rid);
    if (act === "select") {
      return show(
        "Choose " + esc(name),
        `<p>This selects the proposal without running it.</p>${r.winner && r.winner !== name ? '<label>Why this override? (optional)<input name="reason" maxlength="500"></label><p>This choice will inform future proposals and confidence scores.</p>' : ""}`,
        (f) =>
          post("action", {
            action: "select",
            id: rid,
            name,
            reason: f.get("reason"),
          }),
        "Select proposal",
      );
    }
    if (act === "approve" || (act === "retry" && r.selected)) {
      const agent = name || r.selected;
      return show(
        "Green Light · " + esc(agent),
        `<p class="risk">This separate worker can write files and run commands with your OS account’s permissions, including outside this folder.</p><p>${esc(r.cwd)}</p><div class="answer">${esc(r.calls.find((a) => a.phase === "Proposal" && a.name === agent).answer)}</div>${name && name !== r.choice && r.winner && name !== r.winner ? '<label>Why this override? (optional)<input maxlength="500" name="reason"></label>' : ""}`,
        (f) =>
          post("action", {
            action: act,
            id: rid,
            name,
            reason: f.get("reason"),
          }),
        "Approve & execute",
      );
    }
    if (act === "revise") {
      box.value =
        "Revise this proposal for “" +
        r.message.slice(0, 900) +
        "”:\n" +
        r.calls
          .filter(
            (a) =>
              a.phase === "Proposal" &&
              a.status === "Complete" &&
              (!(r.choice || r.winner) || a.name === (r.choice || r.winner)),
          )
          .map((a) => a.answer)
          .join("\n")
          .slice(0, 3000) +
        "\nRequested changes: ";
      cwd = r.cwd;
      render();
      box.focus();
      return;
    }
    if (act === "retry")
      await post("send", { chat, message: r.message, cwd: r.cwd });
    else await post("action", { id: rid, name, action: act });
    await refresh();
  } catch (e) {
    error(e);
  }
});
refresh().catch(error);

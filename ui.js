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
async function post(path, data = {}) {
  const res = await fetch("/" + path, {
    method: "POST",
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
function modelFields(name) {
  const info = state.catalog?.[name] || {};
  return `<details class="model-settings"><summary>${esc(name)} models &amp; effort</summary>
    <datalist id="models-${esc(name)}">${(info.models || []).map((m) => `<option value="${esc(m)}"></option>`).join("")}</datalist>
    ${Object.entries(phases)
      .map(([phase, title]) => {
        const current = state.settings.profiles?.[name]?.[phase] || {};
        return `<fieldset><legend>${title}</legend>
        <label>Model<input name="${name}-${phase}" list="models-${name}" maxlength="100" autocomplete="off" value="${esc(current.model)}" placeholder="${esc(info.default || "CLI default")}"></label>
        <label>Effort<select name="${name}-${phase}-effort"><option value="">Default</option>${(info.efforts || []).map((e) => `<option ${e === current.effort ? "selected" : ""}>${esc(e)}</option>`).join("")}</select></label></fieldset>`;
      })
      .join("")}</details>`;
}
function profiles(f) {
  return Object.fromEntries(
    state.names.map((n) => [
      n,
      Object.fromEntries(
        Object.keys(phases).map((p) => [
          p,
          {
            model: f.get(n + "-" + p).trim(),
            effort: f.get(n + "-" + p + "-effort"),
          },
        ]),
      ),
    ]),
  );
}
function preferences() {
  const s = state.settings;
  show(
    "Settings",
    `<label>Prior rounds per request (0–20)<input type="number" required min="0" max="20" name="depth" value="${s.depth}"></label>
  <label>Persistent preferences<textarea name="preferences" maxlength="1500">${esc(s.preferences)}</textarea></label>
  <h3>Agents</h3>${state.names.map((n) => `<label class="check"><input type="checkbox" name="enabled" value="${esc(n)}" ${s.enabled.includes(n) ? "checked" : ""}>${esc(n)}</label>`).join("")}
  <h3>Model preferences</h3><p>Leave blank for CLI defaults. Choose a suggestion or enter a model ID. For faster scoring, try low effort. Available effort levels depend on the model.</p>
  ${btn("quick-score", "Set all scoring effort to low")}
  ${state.names.map(modelFields).join("")}
  <h3>Decision memory</h3><p>The last ten overrides guide future proposals and confidence scores across conversations. Forgetting removes them from future prompts. History stays intact.</p>
  ${s.memory.length ? btn("forget", "Forget all", "all") : ""}
  ${s.memory.map((m) => `<details><summary>${esc(m.request.slice(0, 60))}</summary><p>Winner · ${esc(m.winner)}</p><p>Chosen · ${esc(m.chosen)}</p><p>${esc(m.reason)}</p>${btn("forget", "Forget", m.id)}</details>`).join("")}`,
    (f) =>
      post("settings", {
        depth: f.get("depth"),
        preferences: f.get("preferences"),
        enabled: f.getAll("enabled"),
        profiles: profiles(f),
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
  <div class="plans">${columns}</div>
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
    `<div class="welcome"><i class="mark"></i><h1>What shall we work on?</h1><p>Ask once. Compare proposals, compare confidence scores and choose who executes.</p><div>${state.settings.enabled.map((n) => `<span>${esc(n)}</span>`).join("")}</div></div>`;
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
    if (act === "quick-score") {
      for (const select of form.querySelectorAll(
        'select[name$="-Confidence-effort"]',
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

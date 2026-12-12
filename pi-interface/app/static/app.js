/**
 * Mud Printer Interface — browser client
 *
 * Connects to the server via WebSocket.
 * Handles state rendering, jog interactions, controls, file upload, and console.
 *
 * Jog dead-man mechanism:
 *   On jog button press  → send jog_start, then send jog_heartbeat every 100 ms
 *   On jog button release → send jog_stop, clear heartbeat interval
 *   The server stops the jog loop if heartbeats stop arriving (≤ 300 ms timeout).
 *   This ensures motion stops if this page is closed or the network drops.
 *
 * Stop button:
 *   Must be held for 2.5 seconds. Releases before that cancel the action.
 *   A visual fill animation provides feedback during the hold.
 *
 * Lifts / frame reposition:
 *   A building job is an ordered list of lifts. Between lifts the server stops
 *   in job state "awaiting_reposition"; every connected client (laptop, Pi
 *   touchscreen kiosk, …) shows the reposition panel. The operator confirms by
 *   pressing and holding Confirm (2 s). The message names the lift being
 *   confirmed, so a stale screen or a second tap cannot skip a lift.
 *
 * Print origin / prime (machine setup, never part of the job): Set origin
 *   (hold 1.5 s) = work XY zero here; Set prime here; Prime (hold 1 s) moves
 *   to the prime position at jog speed. A building job needs the origin and
 *   returns to it on Start. While a job awaits a frame reposition the operator
 *   may jog / Set origin / Prime before confirming.
 *
 * One UI for every screen: all clients render the same server-owned state;
 * any client's action is broadcast to all. Touch, mouse and keyboard
 * (Space/Enter held on a focused hold button) all work.
 */

"use strict";

// ------------------------------------------------------------------ //
// WebSocket management                                                 //
// ------------------------------------------------------------------ //

let ws = null;
let reconnectTimer = null;
let wsAlive = false;

function connectWS() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);

  ws.onopen = () => {
    wsAlive = true;
    setWsStatus("connected");
    clearTimeout(reconnectTimer);
    // On reconnect, release any button that was "pressing" when the WS
    // died. The server-side cleanup already dropped any held Z / jog
    // source when the socket closed; this clears the UI's local
    // pointer state so the next deliberate press is accepted. See
    // tenth-pass "Z duty = 1.0 WS close" root-cause note.
    forceReleaseAllHeldButtons();
  };

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === "state") handleState(msg);
      else if (msg.type === "console") appendConsoleLine(msg.direction, msg.line);
      else if (msg.type === "notice") showNotice(msg.message, msg.level);
    } catch (e) {
      console.warn("WS parse error", e);
    }
  };

  ws.onclose = () => {
    wsAlive = false;
    ws = null;
    setWsStatus("reconnecting");
    // Release every held input and reset every held-button's local
    // pointer state. Without this, a WS-death-while-held leaves the
    // button with pointerId !== null; begin() then returns early on
    // the next press and the UI goes unresponsive even though the
    // WS reconnects cleanly. See tenth-pass memory.
    stopAllHeldInputs();
    forceReleaseAllHeldButtons();
    reconnectTimer = setTimeout(connectWS, 1500);
  };

  ws.onerror = () => {
    ws && ws.close();
  };
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function setWsStatus(status) {
  const el = document.getElementById("ws-status");
  if (status === "connected") {
    el.textContent = "● browser connected";
    el.style.color = "#4ade80";
  } else {
    el.textContent = "● reconnecting…";
    el.style.color = "#f87171";
  }
}

// Yellow messages (2026-12-11): stacked at the top under the status bar,
// wrapped to the page width, each with its own ✕. Warnings stay until
// closed; info messages fade after 10 s. At most 4 at once.
function showNotice(message, level) {
  const box = document.getElementById("notices");
  if (!box || !message) return;
  const el = document.createElement("div");
  el.className = "notice" + (level === "info" ? " notice-info" : "");
  const text = document.createElement("span");
  text.textContent = message;
  const x = document.createElement("button");
  x.className = "notice-x";
  x.type = "button";
  x.textContent = "✕";
  x.setAttribute("aria-label", "Close");
  const close = () => { el.remove(); window.dispatchEvent(new Event("resize")); };
  x.addEventListener("click", close);
  el.append(text, x);
  box.prepend(el);
  while (box.children.length > 4) box.lastElementChild.remove();
  if (level === "info") setTimeout(close, 10000);
  window.dispatchEvent(new Event("resize"));   // the scroll bar re-aligns below the messages
}

// ------------------------------------------------------------------ //
// State rendering                                                      //
// ------------------------------------------------------------------ //

const JOB_ACTIVE_STATES = ["running", "held", "awaiting_reposition"];

function jobActive(s) {
  return !!(s.job && JOB_ACTIVE_STATES.includes(s.job.state));
}

let lastState = {};

function handleState(s) {
  // The page files changed on the server (an app update): reload so this
  // computer / phone shows the new page, not a stale saved copy.
  if (s.ui_version) {
    if (window.__uiVersion && window.__uiVersion !== s.ui_version && !jogActive) {
      location.reload();
      return;
    }
    window.__uiVersion = s.ui_version;
  }
  lastState = s;

  // Connection badge
  const connBadge = document.getElementById("conn-badge");
  if (s.connected) {
    connBadge.textContent = "CONNECTED";
    connBadge.className = "badge badge-connected";
  } else {
    connBadge.textContent = "DISCONNECTED";
    connBadge.className = "badge badge-disconnected";
  }

  // GRBL state badge
  const grblState = document.getElementById("grbl-state");
  const rawState = s.grbl_state || "Disconnected";
  const baseState = rawState.split(":")[0].toLowerCase();
  grblState.textContent = baseState === "alarm" ? rawState + " ⓘ" : rawState;
  grblState.className = "state-badge state-" + (
    ["idle", "run", "jog", "hold", "alarm", "disconnected"].includes(baseState)
      ? baseState : "other"
  );
  renderAlarm(s);

  // Position + feed rate. ALWAYS display MPos in inches (converted
  // server-side if GRBL reports mm). The status bar label is "in" so
  // the operator cannot misread GRBL's raw mm as inches — the mistake
  // behind the twelfth-pass incident.
  const connected = s.connected;
  const posX = connected ? (typeof s.x_in === "number" ? s.x_in : s.x / 25.4) : null;
  const posY = connected ? (typeof s.y_in === "number" ? s.y_in : s.y / 25.4) : null;
  document.getElementById("pos-x").textContent = posX == null ? "—" : posX.toFixed(3);
  document.getElementById("pos-y").textContent = posY == null ? "—" : posY.toFixed(3);
  document.getElementById("feed-rate").textContent = connected ? s.feed_rate.toFixed(0) : "—";

  // Jog buttons
  renderJogSection(s);

  // Operational controls
  renderControls(s);

  // Job section
  renderJobSection(s);

  // Lifts + frame reposition panel
  renderLifts(s);

  // Print origin + prime position + outline
  renderSetup(s);

  // Progress / estimates, speeds + feed override, lift height, 2D view, diagnostics
  renderProgress(s);
  renderSpeed(s);
  renderParams(s);
  renderPrinter(s);
  renderPreflight(s);
  renderView(s);
  renderDiagnostics(s);
  renderRemoteStop(s);
  renderStopFault(s);
  renderAutoZ(s);
  renderZ(s);
  renderHardware(s);
}

function latched(s) {
  return !!((s.remote_stop && s.remote_stop.latched) ||
            (s.stop_fault && s.stop_fault.latched));
}

function renderJogSection(s) {
  const warn = document.getElementById("jog-warning");
  const btns = document.querySelectorAll(".jog-btn");
  const awaiting = !!(s.job && s.job.state === "awaiting_reposition");
  const canJog = s.connected
    && s.jog_enabled
    && ["Idle", "Jog"].includes(s.grbl_state)
    && (!jobActive(s) || awaiting)           // jog / re-zero allowed during a frame reposition
    && !(s.setup && s.setup.moving)         // the server applies the same rules
    && !latched(s);

  if (s.jog_warning) {
    warn.textContent = s.jog_warning;
    warn.classList.add("visible");
  } else {
    warn.classList.remove("visible");
  }

  btns.forEach(btn => { btn.disabled = !canJog; });
  renderJogSpeedControl(s);
}

// Jog-speed slider state. The slider is 0-100 (percent of configured ceiling);
// the user never sees the percentage. jogSliderDirty tracks whether the user
// is actively dragging — while dirty, state broadcasts don't overwrite the
// slider position (so the thumb doesn't jump mid-drag).
let jogSliderDirty = false;
const JOG_NUDGE_IN_S = 0.05;

function renderJogSpeedControl(s) {
  const label = document.getElementById("jog-speed-in-s");
  const slider = document.getElementById("jog-speed-slider");
  const meta = document.getElementById("jog-speed-meta");
  if (!label || !slider || !meta) return;

  const maxInS = s.jog_speed_max_in_s || 0;
  const curInS = s.jog_speed_in_s || 0;
  const maxMm = s.jog_speed_max_mm_min || 0;
  const curMm = s.jog_speed_mm_min || 0;
  // Sixteenth-pass floor (0.25 in/s): slider minimum is pinned to the
  // percent that corresponds to the floor so the user can't drag below
  // it. The server also clamps.
  const floorInS = s.jog_speed_floor_in_s || 0;
  const floorPct = (maxInS > 0 && floorInS > 0)
    ? Math.max(0, Math.min(100, Math.round(100 * floorInS / maxInS))) : 0;

  label.textContent = curInS.toFixed(3);

  // Slider shows percent-of-ceiling (0-100 by default, floor-100 when a
  // physical floor is in effect). Enabled only when jogging is
  // configured. Not updated while the user is actively dragging it.
  slider.disabled = !s.jog_enabled;
  slider.min = String(floorPct);
  if (!jogSliderDirty && s.jog_enabled && maxInS > 0) {
    const pct = Math.max(floorPct, Math.min(100, Math.round(100 * curInS / maxInS)));
    slider.value = String(pct);
  }
  const stepButtons = document.querySelectorAll("#jog-speed-minus, #jog-speed-plus");
  stepButtons.forEach(b => { b.disabled = !s.jog_enabled; });

  if (!s.jog_enabled) {
    meta.textContent = "Jog disabled — set JOG_SPEED_MM_MIN in .env";
    meta.classList.add("warn");
  } else {
    const floorNote = floorInS > 0 ? `  (min ${floorInS.toFixed(2)} in/s)` : "";
    meta.textContent =
      `${curMm.toFixed(0)} / ${maxMm.toFixed(0)} mm/min  (max ${maxInS.toFixed(3)} in/s)${floorNote}`;
    meta.classList.remove("warn");
  }
}

function sendJogSpeedInS(inS) {
  const s = lastState || {};
  const maxInS = s.jog_speed_max_in_s || 0;
  const clamped = Math.max(0, Math.min(maxInS, inS));
  send({ type: "jog_set_speed", speed_in_s: clamped });
}

function attachJogSpeedSlider() {
  const slider = document.getElementById("jog-speed-slider");
  if (!slider) return;
  // input: fires continuously while dragging — update the big display and
  // suppress the next broadcast overwrite. change: fires on release — final
  // commit to the server.
  slider.addEventListener("input", () => {
    jogSliderDirty = true;
    const pct = parseFloat(slider.value);
    const maxInS = (lastState || {}).jog_speed_max_in_s || 0;
    const target = (pct / 100) * maxInS;
    const label = document.getElementById("jog-speed-in-s");
    if (label) label.textContent = target.toFixed(3);
  });
  slider.addEventListener("change", () => {
    const pct = parseFloat(slider.value);
    const maxInS = (lastState || {}).jog_speed_max_in_s || 0;
    sendJogSpeedInS((pct / 100) * maxInS);
    // Release ownership so the next state broadcast refreshes the slider.
    jogSliderDirty = false;
  });
  // Make sure a flick / drag-cancel also releases ownership.
  slider.addEventListener("pointerup", () => { jogSliderDirty = false; });
  slider.addEventListener("pointercancel", () => { jogSliderDirty = false; });

  const minus = document.getElementById("jog-speed-minus");
  const plus = document.getElementById("jog-speed-plus");
  const step = (delta) => () => {
    const s = lastState || {};
    const cur = s.jog_speed_in_s || 0;
    const next = Math.round((cur + delta) * 100) / 100;
    sendJogSpeedInS(Math.max(0, next));
  };
  if (minus) minus.addEventListener("click", step(-JOG_NUDGE_IN_S));
  if (plus)  plus.addEventListener("click", step(JOG_NUDGE_IN_S));
}

function renderControls(s) {
  const inActiveState = s.connected
    && ["Run", "Jog", "Hold", "Idle"].includes((s.grbl_state || "").split(":")[0]);
  const inHold = (s.grbl_state || "").startsWith("Hold");
  const inRun = ["Run", "Jog"].includes((s.grbl_state || "").split(":")[0]);

  document.getElementById("btn-hold").disabled = !inRun;
  document.getElementById("btn-resume").disabled = !inHold || latched(s);
  document.getElementById("btn-stop").disabled = !s.connected;
  // Restart buttons: enabled only when a job is loaded, not currently
  // running / held / awaiting_reposition. The backend also refuses.
  const job = s.job;
  const active = job && ["running", "held", "awaiting_reposition"].includes(job.state);
  for (const id of ["btn-restart-lift", "btn-restart-job"]) {
    const btn = document.getElementById(id);
    if (btn) btn.disabled = !job || active || latched(s);
  }
}

function renderJobSection(s) {
  const job = s.job;
  const fileEl = document.getElementById("job-filename");
  const stateBadge = document.getElementById("job-state-badge");
  const metaEl = document.getElementById("job-meta");
  const startBtn = document.getElementById("btn-start");

  if (!job) {
    fileEl.textContent = "No job loaded";
    fileEl.className = "job-filename empty";
    stateBadge.style.display = "none";
    metaEl.textContent = "";
    startBtn.disabled = true;
    startBtn.textContent = "START JOB";
    document.getElementById("start-note").textContent = "Upload a job first.";
    return;
  }

  fileEl.textContent = job.filename;
  fileEl.className = "job-filename";

  // State badge
  const jobState = job.state || "ready";
  stateBadge.textContent = jobState === "awaiting_reposition"
    ? "AWAITING REPOSITION" : jobState.toUpperCase();
  stateBadge.style.display = "inline-block";
  stateBadge.className = "state-badge " + {
    ready:     "state-idle",
    running:   "state-run",
    held:      "state-hold",
    awaiting_reposition: "state-hold",
    stopped:   "state-disconnected",
    completed: "state-idle",
    error:     "state-alarm",
  }[jobState] || "state-other";

  // Identity line: kind, lifts / layers, lines, readiness (progress is in its own panel)
  const layers = (job.lifts || []).reduce((n, l) => n + ((l.layers && l.layers.count) || 0), 0);
  let meta = job.kind === "building"
    ? `Building job · ${job.total_lifts} lifts` + (layers ? ` · ${layers} layers` : "") + ` · ${job.total_lines} lines`
    : `G-code file · ${job.total_lines} lines`;
  if (job.executable === false) meta += " · not executable";
  if (job.error) meta = `Error: ${job.error}`;
  metaEl.textContent = meta;

  // Start button (never for a non-executable job: the server refuses it too).
  // A building job needs the print origin and returns to it first.
  const setup = s.setup || {};
  const building = job.kind === "building";
  const startable = ["ready", "stopped", "completed", "error"].includes(jobState);
  let startWhy = "";
  const pfj = job.preflight;
  if (startable && pfj && pfj.blocking) {
    startWhy = `Does not fit printer "${pfj.profile_name}" — see Current Job. Fix the job or this printer's profile.`;
  } else if (startable && job.executable !== false && building) {
    if (!setup.origin_set) startWhy = "Place the job first: Home & square, or jog to where it should start and hold Start point here.";
    else if (!setup.positioning_enabled) startWhy = "Start moves to the start point at jog speed — jogging is disabled.";
  }
  const canStart = s.connected
    && s.grbl_state === "Idle"
    && job.executable !== false
    && startable
    && !startWhy
    && !setup.moving;
  startBtn.disabled = !canStart;
  startBtn.textContent = building && job.executable !== false ? "START — goes to the start point first" : "START JOB";
  document.getElementById("start-note").textContent = startWhy;

  renderFirstMove(s, job);
}

// ---- Twelfth-pass preflight: show the first commanded XY destination and
// the expected travel distance from the current work position. If > 6 in,
// style amber so the operator sees it clearly before pressing Start.
function renderFirstMove(s, job) {
  const box = document.getElementById("first-move");
  const destEl = document.getElementById("first-move-dest");
  const travelEl = document.getElementById("first-move-travel");
  if (!box || !destEl || !travelEl) return;
  const fm = job && job.first_motion;
  if (!fm || job.executable === false || job.kind !== "building") {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  destEl.textContent = `First ${fm.kind} move → X ${fm.x_in.toFixed(3)} in, Y ${fm.y_in.toFixed(3)} in`;
  const setup = s.setup || {};
  const wx = setup.work_x, wy = setup.work_y;
  if (wx == null || wy == null || !setup.origin_set) {
    travelEl.textContent = "Distance from current position: unavailable (job not placed yet).";
    travelEl.className = "first-move-row warn";
    return;
  }
  // Start goes straight from where the nozzle is to the job's first point
  // (c695112: no detour to work X0 Y0).
  const dx = fm.x_in - wx;
  const dy = fm.y_in - wy;
  const d = Math.sqrt(dx * dx + dy * dy);
  const parts = [];
  parts.push(`Travel from the nozzle to the start point: ${d.toFixed(2)} in`);
  parts.push(`(ΔX ${dx >= 0 ? "+" : ""}${dx.toFixed(2)}, ΔY ${dy >= 0 ? "+" : ""}${dy.toFixed(2)})`);
  travelEl.textContent = parts.join("  ·  ");
  travelEl.className = "first-move-row" + (d > 6 ? " warn" : "");
}

function liftLabel(i, total) {
  return `Lift ${i + 1} of ${total}`;
}

function renderLifts(s) {
  const job = s.job;
  const isBuilding = !!(job && job.kind === "building");
  const badge = document.getElementById("lift-badge");
  const summary = document.getElementById("lift-summary");
  const strip = document.getElementById("lift-strip");
  const panel = document.getElementById("reposition-panel");

  badge.hidden = summary.hidden = strip.hidden = !isBuilding;
  document.getElementById("lift-details").hidden = !isBuilding;
  renderNotExecutable(isBuilding && job.executable === false ? job : null);
  if (isBuilding) renderLiftList(job);
  renderLiftSelection(isBuilding ? job : null);
  const awaiting = isBuilding && job.state === "awaiting_reposition" && job.awaiting_lift != null;
  panel.hidden = !awaiting;
  if (!awaiting) cancelConfirmHold();
  if (!isBuilding) return;

  const total = job.total_lifts;
  const cur = job.current_lift;
  const started = job.state !== "ready";

  // Status-bar badge: visible from anywhere on the screen
  badge.textContent = awaiting
    ? `LIFT ${cur + 1}/${total} DONE`
    : `LIFT ${started ? cur + 1 : 1}/${total}`;
  badge.classList.toggle("awaiting", awaiting);

  // Summary line
  const markEl = document.getElementById("mark-line");
  const mk = job.current_mark;
  markEl.hidden = !(mk && ["running", "held"].includes(job.state));
  if (mk) {
    const u = job.units ? " " + job.units : "";
    markEl.textContent = `Layer ${mk.layer + 1} · nozzle Z ${fmtNum(mk.z)}${u}` +
      (typeof mk.z_in_lift === "number" ? ` (${fmtNum(mk.z_in_lift)}${u} above the frame base)` : "") +
      " — Z is manual";
  }

  if (job.phase === "homing") {
    summary.textContent = "Homing and squaring before this lift…";
  } else if (job.phase === "origin") {
    summary.textContent = "Moving to the start point…";
  } else if (job.executable === false) {
    summary.textContent = `${total} lifts — building structure only (not executable)`;
  } else if (!started) {
    summary.textContent = `${total} lifts — starts with lift 1`;
  } else if (awaiting) {
    summary.textContent = `${liftLabel(cur, total)} complete — waiting for frame reposition before lift ${job.awaiting_lift + 1}`;
  } else if (job.state === "completed") {
    summary.textContent = `All ${total} lifts complete`;
  } else {
    summary.textContent = `${liftLabel(cur, total)}: ${job.lift_line} / ${job.lift_total_lines} lines`;
  }

  // One chip per lift: done / current / next-awaiting / pending
  strip.innerHTML = "";
  job.lifts.forEach((lift, i) => {
    const chip = document.createElement("div");
    let cls = "";
    if (job.state === "completed" || (started && i < cur) || (awaiting && i === cur)) cls = "done";
    else if (awaiting && i === job.awaiting_lift) cls = "next";
    else if (started && i === cur) cls = "current";
    chip.className = "lift-chip " + cls;
    chip.textContent = String(i + 1);
    chip.title = lift.description || liftLabel(i, total);
    strip.appendChild(chip);
  });

  if (!awaiting) return;

  // Reposition panel
  const next = job.awaiting_lift;
  document.getElementById("reposition-text").textContent =
    `${liftLabel(cur, total)} is complete. Reposition the frame for lift ${next + 1}.`;

  const detailEl = document.getElementById("reposition-detail");
  const info = (job.lifts[next] || {}).reposition_before;
  const parts = [];
  if (info && typeof info.rise === "number") {
    parts.push(`Frame rise from job: ${info.rise}${job.units ? " " + job.units : ""}`);
  }
  if (info && info.note) parts.push(String(info.note));
  if ((job.lifts[next] || {}).description) parts.push(`Next: ${job.lifts[next].description}`);
  detailEl.textContent = parts.join(" · ");
  detailEl.hidden = parts.length === 0;

  const btn = document.getElementById("btn-confirm");
  const blockedEl = document.getElementById("reposition-blocked");
  const idle = s.connected && s.grbl_state === "Idle";
  const st = s.setup || {};
  let blocked = "";
  if (!s.connected) blocked = "Not connected to GRBL.";
  else if (!idle) blocked = `GRBL is ${s.grbl_state}; it must be Idle to continue.`;
  else if (st.moving) blocked = "Wait until the machine has stopped moving.";
  else if (!st.origin_set) blocked = "The job is not placed — Home & square or hold Start point here before continuing.";
  btn.disabled = !!blocked;
  btn.dataset.lift = String(next);
  document.getElementById("btn-confirm-label").textContent =
    `Hold to confirm — start lift ${next + 1}`;
  blockedEl.textContent = blocked;
  if (blocked) cancelConfirmHold();
}

function renderOutline(s, ready) {
  const o = s.job && s.job.outline;
  const st = s.setup || {};
  const el = document.getElementById("outline-preview");
  if (!o) {
    el.textContent = "Outline: load an executable job to see the rectangle it would trace.";
  } else {
    const c = o.corners;
    el.textContent = `Outline traces X ${fmtNum(c[0][0])} → ${fmtNum(c[1][0])}, Y ${fmtNum(c[0][1])} → ` +
      `${fmtNum(c[2][1])} in (${fmtNum(o.width)} × ${fmtNum(o.height)} in, from ${o.source}) at jog speed, ` +
      "starting at the first corner. Z is not moved — make sure the nozzle clears everything.";
  }
  document.getElementById("btn-outline").disabled =
    !(ready && o && st.origin_set && st.positioning_enabled);
}

function renderSetup(s) {
  const st = s.setup || {};
  const u = "in";
  const originEl = document.getElementById("origin-status");
  originEl.textContent = st.origin_set ? "Yes" : "Not yet";
  originEl.className = st.origin_set ? "ok" : "missing";
  document.getElementById("work-pos").textContent =
    st.work_x != null ? `${fmtNum(st.work_x)} / ${fmtNum(st.work_y)} ${u}` : "—";
  const primeEl = document.getElementById("prime-status");
  primeEl.textContent = st.prime
    ? `X ${fmtNum(st.prime[0])} Y ${fmtNum(st.prime[1])} ${u} (from the start point)` + (st.origin_set ? "" : " — place the job first")
    : "Not set";
  primeEl.className = st.prime_ready ? "ok" : "missing";

  // same rules as the server: idle machine, no running job (a frame reposition is fine)
  const running = !!(s.job && ["running", "held"].includes(s.job.state));
  const ready = s.connected && s.grbl_state === "Idle" && !running && !st.moving;
  document.getElementById("btn-set-origin").disabled = !ready;
  const homeReady = s.connected && !running && !st.moving &&
    (s.grbl_state === "Idle" || String(s.grbl_state || "").startsWith("Alarm"));
  const homeBtn = document.getElementById("btn-home");
  if (homeBtn) homeBtn.disabled = !homeReady;
  document.getElementById("btn-set-prime").disabled = !(ready && st.origin_set);
  document.getElementById("btn-prime").disabled = !(ready && st.prime_ready && st.positioning_enabled);
  renderOutline(s, ready);

  let note = st.note || "";
  if (st.moving === "home") note = "Homing and squaring…";
  else if (st.moving === "prime") note = "Moving to the prime position… (HOLD / STOP available)";
  else if (st.moving === "outline") note = "Tracing the outline… (HOLD / STOP available)";
  else if (!note && st.prime_ready && !st.positioning_enabled) note = "Prime uses the jog speed — jogging is disabled.";
  else if (!note && s.job && s.job.state === "awaiting_reposition")
    note = "Frame reposition: you may jog and hold Start point here again before confirming.";
  document.getElementById("setup-note").textContent = note;
}

function renderNotExecutable(job) {
  const box = document.getElementById("job-blocked");
  box.hidden = !job;
  if (!job) return;
  const list = document.getElementById("job-unresolved");
  list.innerHTML = "";
  (job.unresolved || []).forEach(u => {
    const li = document.createElement("li");
    li.textContent = u.summary;
    li.title = u.id;
    list.appendChild(li);
  });
}

function fmtNum(v) {
  return typeof v === "number" ? String(Math.round(v * 1000) / 1000) : "";
}

// Seventeenth-pass: lift selection panel. One clickable row per lift
// with a status badge. Click → send `select_lift` (no motion). The
// backend's `job.selected_lift` is the single source of truth.
function renderLiftSelection(job) {
  const panel = document.getElementById("lift-selection");
  if (!panel) return;
  if (!job || !job.total_lifts) { panel.hidden = true; return; }
  panel.hidden = false;
  const sel = (job.selected_lift != null) ? job.selected_lift : 0;
  const statuses = job.lift_statuses || [];
  const active = job.state && !["ready", "stopped", "error", "completed"].includes(job.state);
  document.getElementById("lift-selection-count").textContent =
    `${sel + 1} of ${job.total_lifts} selected · current execution: ${(job.current_lift || 0) + 1}`;
  const rows = document.getElementById("lift-rows");
  rows.innerHTML = "";
  for (let i = 0; i < job.total_lifts; i++) {
    const row = document.createElement("button");
    const status = statuses[i] || "not_started";
    row.className = "lift-row " + status;
    if (i === sel) row.classList.add("selected");
    row.setAttribute("type", "button");
    row.setAttribute("data-lift", String(i));
    row.disabled = active;                     // no changing the selection mid-run
    const label = document.createElement("span");
    label.className = "lift-row-label";
    label.textContent = `Lift ${i + 1}`;
    const badge = document.createElement("span");
    badge.className = "lift-row-badge";
    badge.textContent = status.replace(/_/g, " ");
    row.appendChild(label);
    row.appendChild(badge);
    row.addEventListener("click", () => send({ type: "select_lift", index: i }));
    rows.appendChild(row);
  }
}

// Two-click confirm pattern for Restart Lift / Restart Job.
// First click: button flips to data-stage="confirm" (styled red + "Confirm ..." prefix).
// Second click within the timeout: sends the restart with confirm:true.
// Timeout or any other interaction: reverts to idle.
function attachRestartButtons() {
  const CONFIRM_WINDOW_MS = 4000;
  const wire = (id, type) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    let timer = null;
    const toIdle = () => {
      btn.dataset.stage = "idle";
      if (timer) { clearTimeout(timer); timer = null; }
    };
    btn.addEventListener("click", () => {
      if (btn.dataset.stage === "idle") {
        btn.dataset.stage = "confirm";
        timer = setTimeout(toIdle, CONFIRM_WINDOW_MS);
      } else {
        send({ type, confirm: true });
        toIdle();
      }
    });
    btn.addEventListener("blur", toIdle);
  };
  wire("btn-restart-lift", "restart_lift");
  wire("btn-restart-job", "restart_job");
}

// One row per lift, exactly as the job file defines it (display only)
function renderLiftList(job) {
  const list = document.getElementById("lift-list");
  const unit = job.units ? " " + job.units : "";
  list.innerHTML = "";
  job.lifts.forEach((lift, i) => {
    const parts = [`Lift ${i + 1}`];
    if (lift.layers) parts.push(`layers ${lift.layers.first + 1}–${lift.layers.last + 1}`);
    if (typeof lift.z_bottom === "number" && typeof lift.z_top === "number")
      parts.push(`Z ${fmtNum(lift.z_bottom)}–${fmtNum(lift.z_top)}${unit}`);
    const r = lift.reposition_before;
    if (r) parts.push(typeof r.rise === "number" ? `frame +${fmtNum(r.rise)}${unit} before` : "frame reposition before");
    if (job.executable !== false) parts.push(`${lift.total_lines} lines`);
    const row = document.createElement("div");
    row.className = "lift-row";
    row.textContent = parts.join(" · ");
    if (lift.description) row.title = lift.description;
    list.appendChild(row);
  });
}

function fmtTime(secs) {
  if (secs == null || !isFinite(secs)) return "—";
  secs = Math.max(0, Math.round(secs));
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), sec = secs % 60;
  return h ? `${h} h ${String(m).padStart(2, "0")} min` : (m ? `${m} min ${String(sec).padStart(2, "0")} s` : `${sec} s`);
}

function kvGrid(el, rows) {
  el.innerHTML = "";
  rows.filter(r => r && r[1] != null && r[1] !== "").forEach(([k, v]) => {
    const a = document.createElement("div"); a.className = "k"; a.textContent = k;
    const b = document.createElement("div"); b.className = "v"; b.textContent = v;
    el.appendChild(a); el.appendChild(b);
  });
}

function feedOverride(s) {
  return s.grbl && s.grbl.overrides ? s.grbl.overrides.feed : null;
}

// ---- Print progress: whole job + current lift (estimates from the job's G-code)
function renderProgress(s) {
  const job = s.job;
  const sec = document.getElementById("progress-section");
  sec.hidden = !(job && job.executable !== false && job.progress);
  if (sec.hidden) return;
  const p = job.progress, lf = p.lift || {};
  const ov = feedOverride(s);
  const atOv = (t) => (ov && ov !== 100 && t != null) ? ` (≈ ${fmtTime(t * 100 / ov)} at ${ov}%)` : "";
  const unk = p.unknown_lines ? ` — ${p.unknown_lines} move(s) without a known speed are not included` : "";
  document.getElementById("prog-job-pct").textContent = Math.round(p.fraction * 100) + "%";
  document.getElementById("prog-job-bar").style.width = (p.fraction * 100) + "%";
  const inch = (v) => v == null ? null : `${fmtNum(v)} in`;
  kvGrid(document.getElementById("prog-job"), [
    ["Estimated total", fmtTime(p.total_s) + unk],
    ["Elapsed", p.elapsed_s != null ? fmtTime(p.elapsed_s) +
      (p.waiting_s ? ` (of which ${fmtTime(p.waiting_s)} waiting at frame repositions)` : "") : "—"],
    ["Estimated remaining", fmtTime(p.remaining_s) + atOv(p.remaining_s)],
    ["Print path", `${inch(p.print_done_in)} of ${inch(p.print_in)}` + (p.classified ? "" : " (feed moves)")],
    ["Lifts", `${job.current_lift + 1} of ${job.total_lifts}` + (job.lifts_adjusted ? " (adjusted)" : "")],
  ]);
  const building = job.kind === "building";
  document.getElementById("prog-lift-block").hidden = !building;
  if (!building) return;
  document.getElementById("prog-lift-title").textContent =
    `Lift ${job.current_lift + 1} of ${job.total_lifts}`;
  document.getElementById("prog-lift-pct").textContent = Math.round(p.lift_fraction * 100) + "%";
  document.getElementById("prog-lift-bar").style.width = (p.lift_fraction * 100) + "%";
  const u = " in";
  kvGrid(document.getElementById("prog-lift"), [
    ["Layer", lf.layer_in_lift != null ? `${lf.layer_in_lift} of ${lf.layers} in this lift (building layer ${lf.layer + 1})`
      : (lf.layers ? `${lf.layers} layers in this lift` : null)],
    ["Expected nozzle Z", lf.z != null ? `${fmtNum(lf.z)}${u} building · ${fmtNum(lf.z_in_lift)}${u} above the frame base` : null],
    ["Lift estimate", `${fmtTime(p.lift_total_s)} · remaining ${fmtTime(p.lift_remaining_s)}${atOv(p.lift_remaining_s)}`],
    ["Lift print path", `${inch(p.lift_print_done_in)} of ${inch(p.lift_print_in)}`],
    ["Layer thickness", lf.nominal_layer != null ? `${fmtNum(lf.nominal_layer)}${u} nominal (Slicer)` +
      (lf.observed_layer ? ` · ${fmtNum(lf.observed_layer)}${u} observed` : "") : null],
    ["Target lift height", lf.target_lift_height != null ? `${fmtNum(lf.target_lift_height)}${u}` +
      (lf.max_z_travel != null ? ` (Z travel ${fmtNum(lf.max_z_travel)}${u})` : "") : null],
  ]);
  // physical progress toward the target lift height
  const meter = document.getElementById("height-meter");
  const target = lf.target_lift_height, maxz = lf.max_z_travel || target;
  meter.hidden = !(target && lf.layers);
  if (!meter.hidden) {
    const scale = Math.max(maxz || 0, lf.physical_lift_estimate || 0, target);
    const done = lf.physical_done_estimate || 0, plan = lf.physical_lift_estimate || 0;
    document.getElementById("height-done").style.width = (100 * done / scale) + "%";
    document.getElementById("height-plan").style.left = (100 * Math.min(plan, scale) / scale) + "%";
    document.getElementById("height-labels").textContent =
      `≈ ${fmtNum(done)}${u} done (${lf.completed_layers} layers) · this lift ≈ ${fmtNum(plan)}${u} at ` +
      `${fmtNum(lf.observed_layer || lf.nominal_layer)}${u}/layer · target ${fmtNum(target)}${u}`;
  }
}

// ---- Print speed (in/s primary, feed-override % secondary)
// GRBL feed override is 10 % – 200 %. The slider spans that range; the big
// display is the effective print speed in in/s (planned × override). ± fine
// buttons = ±1 %, lower-row buttons = ±10 % and "100 %" reset. Slider commit
// on release sends the minimum number of GRBL real-time bytes to reach the
// target. Multi-feed-rate jobs: the big display is based on the PRINT feed
// (print_in/60) so the number corresponds to the single most relevant speed;
// the secondary line names it as the print feed.
let printSliderDirty = false;

function _planned_print_in_s(s) {
  const feeds = s.job && s.job.machine && s.job.machine.feeds_in_min;
  if (!feeds || !feeds.print) return null;
  return feeds.print / 60.0;
}

function renderSpeed(s) {
  const bigNum = document.getElementById("print-speed-value");
  const slider = document.getElementById("print-speed-slider");
  const meta = document.getElementById("print-speed-meta");
  const minusBtn = document.getElementById("print-speed-minus");
  const plusBtn = document.getElementById("print-speed-plus");
  if (!bigNum || !slider || !meta) return;

  const planned = _planned_print_in_s(s);
  const ov = feedOverride(s);
  const feeds = s.job && s.job.machine && s.job.machine.feeds_in_min;

  // Primary big number
  if (planned == null) {
    bigNum.textContent = "—";
    slider.disabled = true;
    if (minusBtn) minusBtn.disabled = true;
    if (plusBtn)  plusBtn.disabled  = true;
    document.querySelectorAll(".btn-ovr").forEach(b => { b.disabled = true; });
    meta.textContent = s.job ? "This job has no planned print speed in its G-code."
                             : "Load a job for speed control.";
    meta.classList.remove("ovr-changed");
    return;
  }
  slider.disabled = !s.connected;
  if (minusBtn) minusBtn.disabled = !s.connected;
  if (plusBtn)  plusBtn.disabled  = !s.connected;
  document.querySelectorAll(".btn-ovr").forEach(b => { b.disabled = !s.connected; });

  // Slider position = GRBL-reported override, unless we're mid-drag.
  if (!printSliderDirty) {
    slider.value = String(ov != null ? ov : 100);
  }
  // During a drag, show the preview-at-slider effective speed; otherwise
  // show the actual effective (GRBL-override-applied) speed.
  const sliderOv = parseFloat(slider.value);
  const liveOv = printSliderDirty ? sliderOv : (ov != null ? ov : 100);
  const effective = planned * liveOv / 100;
  bigNum.textContent = effective.toFixed(2);

  // Secondary line: planned-at-100% + current override + a hint when more
  // than one feed rate is present in the job (so the single number here is
  // clearly the print feed, not every move's feed).
  const differentTravel = feeds && Math.abs((feeds.travel || 0) - (feeds.print || 0)) > 1e-3;
  let secondary = `planned ${planned.toFixed(2)} in/s at 100 %`;
  secondary += ov == null && s.connected
    ? "  ·  GRBL has not yet reported its override"
    : `  ·  override ${Math.round(liveOv)} %`;
  if (differentTravel) {
    secondary += `  ·  travel moves use ${(feeds.travel / 60).toFixed(2)} in/s at 100 %`;
  }
  meta.textContent = secondary;
  meta.classList.toggle("ovr-changed", liveOv !== 100);

  const note = document.getElementById("ovr-note");
  if (note) {
    note.textContent = ov == null && s.connected
      ? "GRBL has not reported its override yet (it reports after a change or every few status reports)."
      : "Print speed slider = GRBL feed override (10–200 %). Applies to feed moves at once; estimates stay at 100 %.";
  }
}

// Send the sequence of GRBL feed-override real-time bytes to move the current
// override to `targetPct`. GRBL has ±10 (0x91 / 0x92) and ±1 (0x93 / 0x94)
// steps + reset (0x90). We use the minimum number of 10-steps first then
// 1-steps.
function sendFeedOverrideTo(targetPct) {
  const s = lastState || {};
  const cur = feedOverride(s);
  if (cur == null) {
    // Fast path when GRBL hasn't reported yet: reset to 100 % then step.
    send({ type: "feed_override", step: "reset" });
    if (targetPct === 100) return;
  }
  const start = cur != null ? cur : 100;
  const clamped = Math.max(10, Math.min(200, Math.round(targetPct)));
  let delta = clamped - start;
  const sendStep = (step) => send({ type: "feed_override", step });
  while (delta >= 10) { sendStep(10); delta -= 10; }
  while (delta <= -10) { sendStep(-10); delta += 10; }
  while (delta >= 1) { sendStep(1); delta -= 1; }
  while (delta <= -1) { sendStep(-1); delta += 1; }
}

function attachPrintSpeedSlider() {
  const slider = document.getElementById("print-speed-slider");
  if (!slider) return;
  slider.addEventListener("input", () => {
    printSliderDirty = true;
    renderSpeed(lastState);
  });
  slider.addEventListener("change", () => {
    const target = parseFloat(slider.value);
    sendFeedOverrideTo(target);
    // Give GRBL a tick to report back, then release ownership.
    setTimeout(() => { printSliderDirty = false; renderSpeed(lastState); }, 250);
  });
  slider.addEventListener("pointerup", () => { setTimeout(() => { printSliderDirty = false; }, 250); });
  slider.addEventListener("pointercancel", () => { printSliderDirty = false; });

  const minus = document.getElementById("print-speed-minus");
  const plus = document.getElementById("print-speed-plus");
  if (minus) minus.addEventListener("click", () => send({ type: "feed_override", step: -1 }));
  if (plus)  plus.addEventListener("click",  () => send({ type: "feed_override", step: 1 }));
}

// ---- Print parameters: target lift height + layer thickness → the lift's layer count.
// The operator edits physical VARIABLES; the Pi turns them into the safe end of
// the current lift — only whole-layer clean cuts of the exported order (never
// new layers). Edits stay local until "Hold to apply"; the server re-checks.
const params = { key: null, target: null, thickness: null };
const TARGET_STEP = 0.5, THICK_STEP = 0.1;

// Same rule as CurrentJob.propose_lift_end (server): layers needed =
// floor(target / thickness); the clean-cut end with the most layers not above
// that, else the earliest end still available.
function proposeLiftEnd(cands, target, t, maxZ) {
  const needed = Math.max(1, Math.floor(target / t + 1e-9));
  const ok = cands.filter(c => maxZ == null || c.layers * t <= maxZ + 1e-9);
  if (!ok.length) return { needed, choice: null, reason: "No safe whole-layer end is available for this lift." };
  const below = ok.filter(c => c.layers <= needed);
  const choice = below.length ? below.reduce((a, b) => (b.layers > a.layers ? b : a))
                              : ok.reduce((a, b) => (b.layers < a.layers ? b : a));
  let reason = null;
  if (choice.layers > needed) {
    reason = `This lift already has ${choice.layers - 1} or more layers under way — ` +
             `the earliest end still possible is after ${choice.layers} layers.`;
  } else if (choice.layers < needed) {
    if (choice.end_of_job) reason = `Only ${choice.layers} layers remain in the job.`;
    else if (ok.some(c => c.layers > choice.layers))
      reason = `No safe whole-layer end at ${needed} layers here (layers of different islands interleave) — ` +
               `nearest below: ${choice.layers}.`;
    else reason = `${needed} layers × ${t} in would exceed the machine's Z travel — limited to ${choice.layers}.`;
  }
  return { needed, choice, reason };
}

function approx(a, b) { return a != null && b != null && Math.abs(a - b) < 1e-6; }

function renderParams(s) {
  const job = s.job;
  const box = document.getElementById("lift-params");
  const lf = (job && job.progress && job.progress.lift) || {};
  box.hidden = !(job && job.kind === "building" && job.executable !== false && lf.layers);
  if (box.hidden) { params.key = null; return; }
  const adj = job.adjust && job.adjust.lift != null ? job.adjust : null;
  const appliedTarget = lf.target_lift_height, appliedT = lf.observed_layer || lf.nominal_layer;
  const key = `${job.job_id}:${adj ? adj.lift : "-"}`;
  if (params.key !== key || params.target == null || params.thickness == null) {
    params.key = key; params.target = appliedTarget; params.thickness = appliedT;     // start from the applied values
  }
  const maxZ = lf.max_z_travel;
  const tv = document.getElementById("p-target-value"), hv = document.getElementById("p-thick-value");
  tv.textContent = params.target != null ? `${fmtNum(params.target)} in` : "—";
  hv.textContent = params.thickness != null ? `${fmtNum(params.thickness)} in` : "—";
  tv.className = "param-value" + (approx(params.target, appliedTarget) ? "" : " changed");
  hv.className = "param-value" + (approx(params.thickness, appliedT) ? "" : " changed");
  document.getElementById("p-target-note").textContent =
    lf.planned_target_lift_height != null ? `planned ${fmtNum(lf.planned_target_lift_height)} in` +
    (maxZ != null ? ` · Z travel ${fmtNum(maxZ)} in` : "") : "";
  document.getElementById("p-thick-note").textContent =
    lf.nominal_layer != null ? `Slicer nominal ${fmtNum(lf.nominal_layer)} in` : "";
  document.querySelectorAll(".step-btn").forEach(b => { b.disabled = !adj; });

  const res = document.getElementById("p-result"), why = document.getElementById("p-reason");
  const applyBtn = document.getElementById("btn-apply-params");
  const k = adj ? adj.lift : job.current_lift;
  const planned = adj ? adj.candidates.find(c => c.planned) : null;
  const plannedLayers = planned ? planned.layers : lf.layers;
  if (!adj) {
    res.innerHTML = "";
    res.append(`Lift ${k + 1}: ${lf.layers} layers planned.`);
    why.textContent = "";
    applyBtn.disabled = true;
    document.getElementById("params-note").textContent = (lf.adjustable === false)
      ? "This job has no re-entry layer marks, so lift ends cannot be adjusted (re-export it from the Designer)."
      : "Lift parameters can be applied before or while a lift prints, or while it awaits its reposition.";
  } else {
    const prop = (params.target && params.thickness) ? proposeLiftEnd(adj.candidates, params.target, params.thickness, maxZ) : null;
    const c = prop && prop.choice;
    res.innerHTML = "";
    const b1 = document.createElement("b");
    b1.textContent = prop ? `${prop.needed} layers` : "—";
    res.append(`${fmtNum(params.target)} ÷ ${fmtNum(params.thickness)} in → `, b1, " needed. ");
    if (c) {
      const b2 = document.createElement("b");
      b2.textContent = c.planned ? `${c.layers} layers (unchanged)` : `${c.layers} layers`;
      res.append(`Lift ${k + 1}: planned ${plannedLayers} → `, b2,
        c.planned ? "" : `, ending after building layer ${c.end_layer + 1} (≈ ${fmtNum(c.layers * params.thickness)} in).`);
    }
    why.textContent = prop ? (prop.reason || "") : "";
    const changes = c && (!c.planned || !approx(params.target, appliedTarget) || !approx(params.thickness, appliedT));
    applyBtn.disabled = !changes;
    applyBtn.dataset.lift = String(k);
    document.getElementById("btn-apply-label").textContent =
      job.state === "awaiting_reposition" && c && !c.planned ? `Hold to continue lift ${k + 1}` : "Hold to apply";
    document.getElementById("params-note").textContent =
      "Applies to the current lift only. The Pi re-uses the exported layers in their exact order — it never adds layers.";
  }
  document.getElementById("btn-restore-lifts").disabled =
    !job.lifts_adjusted || ["running", "held", "awaiting_reposition"].includes(job.state);
}

// ---- Machine / Printer: THIS controller's profile (authoritative) and job preflight
// Fourteenth-pass: the editor now lives inside the Hardware/Commissioning
// section. The status-bar chip opens that section and scrolls to the
// editor; the WS backend is unchanged.
function renderPrinter(s) {
  const m = s.machine || {}, p = m.profile || {};
  const chip = document.getElementById("printer-chip");
  const unset = !(p.x_extent && p.y_extent);
  chip.textContent = `Printer: ${p.name || "—"}${unset ? " (extents not set)" : ""}`;
  chip.className = "printer-chip" + (unset ? " unset" : "");
  // Fields are always rendered (the sub-panel inside hw-body is always
  // present; it's hidden only when hw-body is collapsed, which doesn't
  // need a special guard — update is cheap).
  const set = (id, v) => {
    const f = document.getElementById(id);
    if (f && document.activeElement !== f) f.value = v == null ? "" : v;
  };
  set("pp-name", p.name); set("pp-x", p.x_extent); set("pp-y", p.y_extent);
  set("pp-zmax", p.max_build_z); set("pp-zframe", p.z_travel_per_frame);
  const env = document.getElementById("pp-envelope-current");
  if (env) {
    env.textContent = (p.x_extent && p.y_extent)
      ? `${(+p.x_extent).toFixed(2)} × ${(+p.y_extent).toFixed(2)} in`
      : "not set";
  }
  const busy = !!(s.job && ["running", "held", "awaiting_reposition"].includes(s.job.state));
  const saveBtn = document.getElementById("printer-save");
  if (saveBtn) saveBtn.disabled = busy;
  const noteEl = document.getElementById("printer-note");
  if (noteEl) noteEl.textContent = m.problem ||
    (busy ? "The printer profile cannot change while a job is running, held or awaiting a reposition." : "");
}

function renderPreflight(s) {
  const job = s.job, box = document.getElementById("job-preflight");
  const pf = job && job.preflight;
  box.hidden = !pf || job.executable === false;
  renderEnvelopeMismatch(pf);
  if (box.hidden) return;
  const fails = pf.checks.filter(c => c.status === "fail"), warns = pf.checks.filter(c => c.status === "warn");
  const unchecked = pf.checks.filter(c => c.status === "unchecked");
  box.className = "job-preflight " + (pf.blocking ? "block" : (fails.length || warns.length || pf.notes.length ? "warn" : "ok"));
  document.getElementById("preflight-title").textContent = pf.blocking
    ? `Incompatible with printer "${pf.profile_name}" — cannot start`
    : fails.length ? `Exceeds printer "${pf.profile_name}" (external G-code: informational)`
    : `Fits printer "${pf.profile_name}"` + (warns.length ? " — with warnings" : "") +
      (unchecked.length ? ` · not checked: ${unchecked.map(c => c.id).join(", ")}` : "");
  const list = document.getElementById("preflight-list");
  list.innerHTML = "";
  const add = (cls, text) => { const li = document.createElement("li"); li.className = cls; li.textContent = text; list.appendChild(li); };
  fails.forEach(c => add("fail", c.message));
  warns.forEach(c => add("warn", c.message));
  pf.notes.forEach(n => add("note", n));
}

// Fourteenth-pass: prominent envelope-mismatch panel. Shown ONLY when
// the job's `prepared_for` extents differ from this controller's own
// extents by more than preflight.MISMATCH_IN (0.5 in). The actual
// toolpath is still checked against the controller's envelope by
// `preflight.checks`; this panel surfaces WHICH assumption the job
// carried in from the Designer.
function renderEnvelopeMismatch(pf) {
  const panel = document.getElementById("envelope-mismatch");
  if (!panel) return;
  const m = pf && pf.prepared_for_mismatch;
  if (!m || !m.diffs || !m.diffs.length) { panel.hidden = true; return; }
  const fmt = (v) => v == null ? "—" : `${(+v).toFixed(2)} in`;
  const dim = (which) => {
    const d = m.diffs.map(d => `${d.label} ${fmt(d[which])}`).join(" · ");
    return d || "—";
  };
  document.getElementById("em-designer").textContent =
    `${m.designer_name || "(unnamed)"}  ·  ${dim("designer")}`;
  document.getElementById("em-controller").textContent =
    `${m.controller_name || "(unnamed)"}  ·  ${dim("controller")}`;
  panel.hidden = false;
}

function attachPrinter() {
  // Fourteenth-pass: the editor lives inside hw-section. The status-bar
  // chip opens that section (if collapsed) and scrolls to the editor
  // so operators can edit printer dimensions without hunting for them.
  const chip = document.getElementById("printer-chip");
  const sub  = document.getElementById("printer-section");
  const body = document.getElementById("hw-body");
  const btn  = document.getElementById("hw-toggle");
  const openAndScroll = () => {
    if (body && body.style.display === "none") {
      body.style.display = "";
      if (btn) btn.textContent = btn.textContent.replace("▾", "▴");
    }
    if (sub) sub.scrollIntoView({ behavior: "smooth", block: "center" });
    renderPrinter(lastState);
  };
  chip.addEventListener("click", openAndScroll);
  document.getElementById("printer-save").addEventListener("click", () => {
    const num = (id) => { const v = document.getElementById(id).value.trim(); return v === "" ? null : parseFloat(v); };
    const cur = (lastState.machine && lastState.machine.profile) || {};
    send({ type: "set_machine_profile", profile: { ...cur, name: document.getElementById("pp-name").value,
      x_extent: num("pp-x"), y_extent: num("pp-y"), max_build_z: num("pp-zmax"), z_travel_per_frame: num("pp-zframe"),
      units: "in" } });
  });
}

function stepParam(name, delta) {
  const lf = (lastState.job && lastState.job.progress && lastState.job.progress.lift) || {};
  const maxZ = lf.max_z_travel || 1000;
  const round = (v) => Math.round(v * 1000) / 1000;
  if (name === "target") params.target = round(Math.min(maxZ, Math.max(TARGET_STEP, (params.target || 0) + delta)));
  else params.thickness = round(Math.min(24, Math.max(THICK_STEP, (params.thickness || 0) + delta)));
  renderParams(lastState);
}

// ---- Diagnostics (Advanced): GRBL state, alarms / errors, read-only queries
function renderDiagnostics(s) {
  if (document.getElementById("console-body").style.display === "none") return;
  const g = s.grbl || {}, d = s.diag || {};
  kvGrid(document.getElementById("diag-status"), [
    ["Connection", s.connected ? "connected" : "disconnected"],
    ["GRBL", `${s.grbl_version || "?"} · ${s.grbl_state}`],
    ["Feed override", g.overrides ? `${g.overrides.feed}% (rapid ${g.overrides.rapid}%)` : "not reported yet"],
    ["Input pins", g.pins_named && g.pins_named.length ? g.pins_named.join(", ") : "none triggered"],
    ["Planner / RX buffer", g.buffer ? `${g.buffer[0]} blocks / ${g.buffer[1]} bytes free` : "not reported ($10)"],
    ["Work offset (WCO)", g.wco ? `${g.wco[0]}, ${g.wco[1]} ${g.report_units || ""}` : "—"],
    ["Report units ($13)", g.report_units || "unknown (read settings)"],
  ]);
  const ev = document.getElementById("diag-events");
  ev.innerHTML = "";
  (d.events || []).slice().reverse().forEach(e => {
    const row = document.createElement("div");
    row.className = "ev-" + e.kind;
    row.textContent = `${new Date(e.t * 1000).toLocaleTimeString()} ${e.text}${e.detail ? " — " + e.detail : ""}`;
    ev.appendChild(row);
  });
  if (!(d.events || []).length) ev.textContent = "none";
  const bi = d.build_info || {};
  document.getElementById("diag-build").textContent = Object.keys(bi).length
    ? Object.entries(bi).map(([k, v]) => `${k}: ${v}`).join("\n") : "";
  document.getElementById("diag-parser").textContent = d.parser_state ? "Parser state: " + d.parser_state : "";
  document.getElementById("diag-offsets").textContent = d.offsets && Object.keys(d.offsets).length
    ? Object.entries(d.offsets).map(([k, v]) => `${k}: ${v}`).join("\n") : "";
  const tbl = document.getElementById("diag-settings");
  tbl.innerHTML = "";
  (d.settings || []).forEach(r => {
    const tr = document.createElement("tr");
    [`$${r.n}`, r.value, r.name].forEach(t => { const td = document.createElement("td"); td.textContent = t; tr.appendChild(td); });
    tbl.appendChild(tr);
  });
  const idle = s.connected && s.grbl_state === "Idle" && !(s.job && ["running", "held"].includes(s.job.state));
  document.querySelectorAll("[data-read]").forEach(b => { b.disabled = !idle; });
}

function attachFeatureControls() {
  document.querySelectorAll(".btn-ovr").forEach(btn => {
    btn.addEventListener("click", () => {
      const step = btn.dataset.step === "reset" ? "reset" : parseInt(btn.dataset.step, 10);
      send({ type: "feed_override", step });
    });
  });
  attachHoldButton(document.getElementById("btn-outline"), 1000, () => send({ type: "outline" }));
  // the values shown when the hold BEGAN are applied; the server re-checks them
  attachHoldButton(document.getElementById("btn-apply-params"), 1500,
    (v) => send({ type: "apply_lift_parameters", lift: v.lift, target: v.target, thickness: v.thickness }),
    () => ({ lift: parseInt(document.getElementById("btn-apply-params").dataset.lift, 10),
             target: params.target, thickness: params.thickness }));
  document.querySelectorAll(".step-btn").forEach(b =>
    b.addEventListener("click", () => stepParam(b.dataset.param, parseFloat(b.dataset.delta))));
  document.getElementById("btn-restore-lifts").addEventListener("click", () => send({ type: "restore_planned_lifts" }));
  document.querySelectorAll("[data-read]").forEach(b =>
    b.addEventListener("click", () => send({ type: "read_grbl", what: b.dataset.read })));
}

// ---- Sixteenth-pass: automatic Z between layers (status panel + calibration)
function renderAutoZ(s) {
  const az = s.auto_z || {};
  const cal = az.calibration || {};
  const job = s.job || null;
  const fmt = (v, u = "in") => v == null ? "—" : `${Number(v).toFixed(3)} ${u}`;

  // Mode selector — don't clobber while the operator is editing.
  const sel = document.getElementById("z-mode-select");
  if (sel && document.activeElement !== sel) sel.value = az.mode || "manual";

  // Origin + estimate (always visible).
  document.getElementById("z-origin-status").textContent =
    az.origin_set ? "set — estimate 0.00 in at origin" : "NOT set (operator must establish)";
  document.getElementById("z-estimate").textContent =
    az.estimate_in == null ? "unknown" : fmt(az.estimate_in);

  // Current / next layer from the job's layout. Not every job carries
  // layer metadata — fall back to "—".
  let curZ = null, nextZ = null;
  if (job && job.preflight) {
    const lift = (job.progress && job.progress.lift) || {};
    // Prefer the operator's observed layer thickness × current line's
    // layer index; otherwise fall back to layout.layer_top at the
    // current line from the preflight. Best-effort: the backend's
    // segments[] isn't fully exposed, so we show whatever we have.
    const liftIdx = (job.current_lift != null) ? job.current_lift : null;
    if (lift && lift.z_bottom != null) curZ = lift.z_bottom;
    if (lift && lift.z_top != null) nextZ = lift.z_top;
  }
  document.getElementById("z-layer-current").textContent =
    curZ == null ? "—" : fmt(curZ);
  document.getElementById("z-layer-next").textContent =
    nextZ == null ? "—" : fmt(nextZ);

  // Plan: delta = next - estimate.
  const plan = document.getElementById("z-plan");
  if (nextZ != null && az.estimate_in != null) {
    const delta = nextZ - az.estimate_in;
    if (Math.abs(delta) < 0.0001) plan.textContent = "at target";
    else if (delta > 0) plan.textContent = `UP ${fmt(delta)} (need calibration)`;
    else plan.textContent = `Z above target by ${fmt(-delta)} — operator must intervene`;
  } else {
    plan.textContent = "—";
  }

  // Calibration readout.
  const calEl = document.getElementById("z-cal-status");
  if (cal.up_in_per_s != null && cal.down_in_per_s != null && cal.pwm_duty != null) {
    calEl.textContent = `UP ${cal.up_in_per_s} in/s · DOWN ${cal.down_in_per_s} in/s @ duty ${(cal.pwm_duty * 100).toFixed(0)}%`;
  } else {
    calEl.textContent = "not calibrated";
  }

  // HW/Commissioning Z calibration form.
  const z = (s.hardware || {}).z;
  const duty = z ? z.duty_config : null;
  const zcDuty = document.getElementById("zc-duty");
  if (zcDuty) zcDuty.textContent = duty == null ? "—" : `${(duty * 100).toFixed(0)}%`;
  const setField = (id, v) => {
    const f = document.getElementById(id);
    if (f && document.activeElement !== f) f.value = v == null ? "" : v;
  };
  setField("zc-up", cal.up_in_per_s);
  setField("zc-down", cal.down_in_per_s);
  const zcAt = document.getElementById("zc-at");
  if (zcAt) zcAt.textContent = cal.calibrated_at
    ? new Date(cal.calibrated_at * 1000).toLocaleString() : "—";

  // Z fault.
  const fault = az.fault || {};
  const faultEl = document.getElementById("auto-z-fault");
  if (faultEl) {
    faultEl.hidden = !fault.latched;
    if (fault.latched) {
      document.getElementById("z-fault-cause").textContent = fault.cause || "unknown";
    }
  }
}

function attachAutoZ() {
  const sel = document.getElementById("z-mode-select");
  if (sel) sel.addEventListener("change", () => send({ type: "set_z_mode", mode: sel.value }));
  const btn = (id, msg) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", msg);
  };
  btn("btn-z-origin-set",   () => send({ type: "set_z_origin" }));
  btn("btn-z-origin-clear", () => send({ type: "clear_z_origin" }));
  btn("btn-z-fault-clear",  () => send({ type: "clear_z_fault" }));
  btn("btn-z-cal-save", () => {
    const n = (id) => { const v = document.getElementById(id).value.trim(); return v === "" ? null : parseFloat(v); };
    send({ type: "set_z_calibration",
           calibration: { up_in_per_s: n("zc-up"), down_in_per_s: n("zc-down") } });
  });
}

// ---- STOP fault (fifteenth-pass): motion-stopped confirmation timeout
function renderStopFault(s) {
  const sf = s.stop_fault || {};
  const panel = document.getElementById("stop-fault-panel");
  if (!panel) return;
  panel.hidden = !sf.latched;
  if (!sf.latched) return;
  const when = sf.since ? new Date(sf.since * 1000).toLocaleTimeString() : "";
  document.getElementById("stop-fault-text").textContent =
    `Latched at ${when} — ${sf.cause || ""}`;
  const btn = document.getElementById("btn-stop-fault-clear");
  const idle = s.grbl_state === "Idle" || s.grbl_state === "Hold:0";
  btn.disabled = !idle;
  btn.title = idle
    ? "Clear only once the gantry is at rest"
    : `GRBL state is ${s.grbl_state} — wait until it reports Idle or Hold:0`;
}

function attachStopFault() {
  const btn = document.getElementById("btn-stop-fault-clear");
  if (btn) btn.addEventListener("click", () => send({ type: "stop_fault_clear" }));
}

// ---- REMOTE STOP (Kaleinavi CH1): latched operational stop — never called an E-stop
function renderRemoteStop(s) {
  const rs = s.remote_stop || {};
  const panel = document.getElementById("rstop-panel");
  document.getElementById("rstop-badge").hidden = !rs.latched;
  panel.hidden = !rs.latched;
  if (!rs.latched) return;
  const when = rs.since ? new Date(rs.since * 1000).toLocaleTimeString() : "";
  document.getElementById("rstop-text").textContent = `Latched at ${when} — ${rs.cause || ""}.`;
  const ul = document.getElementById("rstop-actions");
  ul.innerHTML = "";
  (rs.actions || []).forEach(a => { const li = document.createElement("li"); li.textContent = a; ul.appendChild(li); });
  const ch = ((s.hardware || {}).remote || []).find(c => c.key === "remote_stop");
  const held = ch && ch.state !== "released";
  document.getElementById("btn-rstop-clear").disabled = !!held;
  document.getElementById("rstop-blocked").textContent = held
    ? "The REMOTE STOP input still reads " + (ch.state === "pressed" ? "PRESSED" : "unknown") + " — release the remote button first."
    : "";
}

// ---- Manual Z: one dead-man controller on the server (same as the remote's Z UP / Z DOWN)
let zSpeedSliderDirty = false;

function renderZ(s) {
  const z = (s.hardware || {}).z;
  const warn = document.getElementById("z-warning");
  const remoteWarn = document.getElementById("z-remote-warning");
  const status = document.getElementById("z-status");
  const reason = !z ? "No Z hardware." : (z.blocked || z.refusal);
  warn.textContent = reason || "";
  warn.classList.toggle("visible", !!reason && !(z && z.blocked));

  // Diagnostic: if the handheld's Z UP or Z DOWN channel is not armed
  // (closed-at-startup — the service refuses to act on a channel first
  // seen pressed), say so prominently near the Z controls. The operator
  // likely won't open the Hardware / Commissioning panel to diagnose a
  // dead remote button.
  if (remoteWarn) {
    const remote = (s.hardware || {}).remote || [];
    const zUp   = remote.find(c => c.key === "z_up");
    const zDown = remote.find(c => c.key === "z_down");
    const unarmed = [];
    if (zUp && !zUp.armed && zUp.held_at_startup)
      unarmed.push(`CH${zUp.channel} Z UP (handheld button looks stuck pressed — release it to arm)`);
    if (zDown && !zDown.armed && zDown.held_at_startup)
      unarmed.push(`CH${zDown.channel} Z DOWN (handheld button looks stuck pressed — release it to arm)`);
    if (unarmed.length) {
      remoteWarn.textContent = "Handheld remote: " + unarmed.join("; ");
      remoteWarn.classList.add("visible");
    } else {
      remoteWarn.textContent = "";
      remoteWarn.classList.remove("visible");
    }
  }

  const usable = !!(z && z.available && !z.refusal);
  document.querySelectorAll(".z-btn").forEach(b => { b.disabled = !usable && !zActive; });

  // Z speed slider (operator-adjustable PWM duty). The slider sends
  // percent-of-max to the server; the server clamps + persists and
  // reports back in `z.duty_config`.
  const dutyPct = z && typeof z.duty_config === "number" ? Math.round(z.duty_config * 100) : null;
  const label = document.getElementById("z-speed-value");
  const slider = document.getElementById("z-speed-slider");
  const minus = document.getElementById("z-speed-minus");
  const plus = document.getElementById("z-speed-plus");
  if (label && slider && minus && plus) {
    const canChange = usable && (!z || z.command === "STOP");
    slider.disabled = !canChange;
    minus.disabled  = !canChange;
    plus.disabled   = !canChange;
    if (dutyPct == null) {
      label.textContent = "—";
    } else {
      label.textContent = String(dutyPct);
      if (!zSpeedSliderDirty) slider.value = String(dutyPct);
    }
  }

  if (!z) { status.textContent = "—"; status.className = "z-status"; return; }
  const moving = z.command !== "STOP";
  status.className = "z-status" + (moving ? " moving" : "");
  status.textContent = moving
    ? `Z ${z.command} — ${z.source} · duty ${Math.round(z.duty_config * 100)} %`
    : (z.blocked ? z.blocked : `Z STOP · fixed duty ${z.duty_config > 0 ? Math.round(z.duty_config * 100) + " %" : "not set"}`);
}

function sendZDuty(pct) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct / 5) * 5));
  send({ type: "set_z_duty", duty: clamped / 100 });
}

function attachZSpeedSlider() {
  const slider = document.getElementById("z-speed-slider");
  if (!slider) return;
  slider.addEventListener("input", () => {
    zSpeedSliderDirty = true;
    const label = document.getElementById("z-speed-value");
    if (label) label.textContent = slider.value;
  });
  slider.addEventListener("change", () => {
    sendZDuty(parseInt(slider.value, 10));
    setTimeout(() => { zSpeedSliderDirty = false; }, 300);
  });
  slider.addEventListener("pointercancel", () => { zSpeedSliderDirty = false; });

  const minus = document.getElementById("z-speed-minus");
  const plus  = document.getElementById("z-speed-plus");
  const step = (delta) => () => {
    const z = (lastState && lastState.hardware && lastState.hardware.z) || null;
    const current = z && typeof z.duty_config === "number" ? Math.round(z.duty_config * 100) : 50;
    sendZDuty(current + delta);
  };
  if (minus) minus.addEventListener("click", step(-5));
  if (plus)  plus.addEventListener("click",  step(5));
}

// ---- Hardware / commissioning panel
function renderHardware(s) {
  if (document.getElementById("hw-body").style.display === "none") return;
  const hw = s.hardware || {};
  const lastRemoteT = hw.remote_last_activity_wall_t;
  let lastRemoteText = "never since this boot — the handheld transmitter may be asleep";
  if (lastRemoteT) {
    const nowSec = Date.now() / 1000;
    const dt = Math.max(0, nowSec - lastRemoteT);
    if (dt < 60) lastRemoteText = `${Math.round(dt)} s ago`;
    else if (dt < 3600) lastRemoteText = `${Math.round(dt / 60)} min ago`;
    else lastRemoteText = `${(dt / 3600).toFixed(1)} h ago — handheld may be asleep (press any handheld button to wake)`;
  }
  kvGrid(document.getElementById("hw-status"), [
    ["GPIO backend", hw.backend + (hw.gpio ? "" : " (no GPIO: remote inputs not read)")
                     + (hw.backend_error ? " — " + hw.backend_error : "")],
    ["Poll loop", hw.loop_error ? "ERROR: " + hw.loop_error : "running"],
    ["Debounce", hw.debounce_ms != null ? hw.debounce_ms + " ms" : "—"],
    ["Handheld last activity", lastRemoteText],
    ["GRBL", s.connected ? `connected · ${s.grbl_version || "version not yet reported"} · ${s.grbl_state}`
                         : "disconnected"],
    ["GRBL build ($I)", (s.diag && s.diag.build_info && s.diag.build_info.VER) || "not read (Advanced → Build info)"],
    ["REMOTE STOP", latched(s) ? "LATCHED" : "clear"],
  ]);
  const tbl = document.getElementById("hw-remote");
  tbl.innerHTML = "";
  const head = document.createElement("tr");
  ["CH", "Function", "GPIO (BCM)", "Pin", "Level", "Software", "Armed"].forEach(t => {
    const td = document.createElement("td"); td.textContent = t; td.className = "k"; head.appendChild(td);
  });
  tbl.appendChild(head);
  (hw.remote || []).forEach(c => {
    const tr = document.createElement("tr");
    if (c.state === "pressed") tr.className = "pressed";
    [`CH${c.channel}`, c.label, `GPIO${c.bcm}`, `${c.physical}`, c.level || "—", c.state.toUpperCase(),
     c.armed ? "yes" : (c.held_at_startup ? "no — held at startup, release to arm" : "no")
    ].forEach(t => { const td = document.createElement("td"); td.textContent = t; tr.appendChild(td); });
    tbl.appendChild(tr);
  });
  const z = hw.z, p = hw.z_pins || {};
  kvGrid(document.getElementById("hw-z"), z ? [
    ["Command", z.command + (z.source ? ` (${z.source})` : "")],
    ["PWM output", `${Math.round(z.pwm_duty * 100)} % on GPIO${p.pwm_bcm} (pin ${p.pwm_physical})`],
    ["DIR output", `${z.dir_level} on GPIO${p.dir_bcm} (pin ${p.dir_physical})${z.dir_invert ? " · inverted" : ""}`],
    ["Configured duty", z.duty_config > 0 ? Math.round(z.duty_config * 100) + " % (fixed)" : "0 — manual Z disabled"],
    ["Dead-man / max run", `${z.timeout_s} s / ${z.max_run_s} s`],
    ["Blocked / refused", z.blocked || z.refusal || "—"],
    ["Fault", z.fault || "none"],
    ["Last stop", z.last_stop || "—"],
  ] : [["Z", "unavailable"]]);
  const ev = document.getElementById("hw-events");
  ev.innerHTML = "";
  (hw.events || []).slice().reverse().forEach(e => {
    const row = document.createElement("div");
    row.className = "ev-" + e.kind;
    row.textContent = `${new Date(e.t * 1000).toLocaleTimeString()} ${e.text}`;
    ev.appendChild(row);
  });
  if (!(hw.events || []).length) ev.textContent = "none";
}

// ---- Bed and toolpath view (2026-12-11, Charlie) ----------------------------
// Drawn from the loaded job's G-code only (GET /api/job/path). Once the machine
// is homed the view is the BED: inches from the home corner, a 6 in grid, the
// job where it is placed. Tap for a position; drag the job to move it, turn it
// with two fingers or the buttons, then "Place job here" puts the start point there
// (POST /api/job/place). Mouse, touch and pen all use pointer events.
const view = { jobId: null, path: null, wb: null, scale: 1, cx: 0, cy: 0, fitted: false, drawnAt: 0,
               ptrs: new Map(), g: null, pend: null, tap: null, keepView: false, cw: 0, ch: 0 };
const GRID_IN = 6;
const PLACEHOLDER_BED_IN = 120;   // only drawn (labelled) until the machine size is set

async function loadPath(jobId) {
  view.jobId = jobId; view.path = null; view.wb = null;
  if (!view.keepView) view.fitted = false;
  view.keepView = false;
  try {
    const r = await fetch("/api/job/path");
    const data = await r.json();
    if (data.job_id === jobId) {
      view.path = data;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < data.x.length; i++) {
        x0 = Math.min(x0, data.x[i]); x1 = Math.max(x1, data.x[i]); y0 = Math.min(y0, data.y[i]); y1 = Math.max(y1, data.y[i]);
      }
      if (isFinite(x0)) view.wb = { x0, y0, x1, y1 };
    }
  } catch (e) { /* the next state broadcast retries */ view.jobId = null; }
}

function viewRange(s) {
  const job = s.job;
  if (!job || document.getElementById("view-all").checked) return [0, Infinity];
  const L = job.lifts[Math.min(job.current_lift, job.lifts.length - 1)];
  return L && L.start_line != null ? [L.start_line, L.end_line] : [0, Infinity];
}

// The bed (inches from home), or null when positions from home aren't known yet.
function bedInfo(s) {
  const st = s.setup || {};
  if (!st.bed_origin_in) return null;
  const p = (s.machine && s.machine.profile) || {};
  const known = !!(p.x_extent && p.y_extent);
  return { w: known ? +p.x_extent : PLACEHOLDER_BED_IN, h: known ? +p.y_extent : PLACEHOLDER_BED_IN, known };
}

function appliedPlacement(s) {
  const o = (s.setup && s.setup.bed_origin_in) || [0, 0];
  return { ox: o[0], oy: o[1], rot: (s.job && s.job.rotation_deg) || 0 };
}
function currentPlacement(s) { return view.pend || appliedPlacement(s); }
function normDeg(d) { d = d % 360; return d < 0 ? d + 360 : d; }

// work point (as the server has it, already turned by the applied rotation) -> frame point
function placer(s) {
  const a = appliedPlacement(s), c = currentPlacement(s);
  const d = (c.rot - a.rot) * Math.PI / 180, cs = Math.cos(d), sn = Math.sin(d);
  return (x, y) => [c.ox + cs * x - sn * y, c.oy + sn * x + cs * y];
}

// the job's footprint in the frame: polygon (turned bounds) and its axis-aligned box
function footprint(s) {
  if (!view.wb) return null;
  const T = placer(s), b = view.wb;
  const poly = [T(b.x0, b.y0), T(b.x1, b.y0), T(b.x1, b.y1), T(b.x0, b.y1)];
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  return { poly, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys),
           cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2 };
}

function canPlace(s) {
  const job = s.job;
  return !!(job && bedInfo(s) && view.wb && ["ready", "stopped", "completed"].includes(job.state) && !(job.current_line > 0));
}

// where the job's start point (its first move) sits in the frame: inches from home once homed
function startPos(s) {
  const fm = s && s.job && s.job.first_motion;
  if (!fm || typeof fm.x_in !== "number" || typeof fm.y_in !== "number") return null;
  return placer(s)(fm.x_in, fm.y_in);
}

// turn the job to `rot` degrees about its start point (the start stays put;
// without one, about the middle of its footprint)
function setRotation(s, rot) {
  const sp = startPos(s), fp = footprint(s);
  const cur = { ...currentPlacement(s) };
  cur.rot = rot;
  view.pend = cur;
  if (sp) {
    const after = startPos(s);
    view.pend = { ...cur, ox: cur.ox + sp[0] - after[0], oy: cur.oy + sp[1] - after[1] };
  } else if (fp) {
    const after = footprint(s);
    view.pend = { ...cur, ox: cur.ox + fp.cx - after.cx, oy: cur.oy + fp.cy - after.cy };
  }
}

function fitView(s) {
  const canvas = document.getElementById("path-canvas");
  const bed = bedInfo(s);
  let x0, y0, x1, y1;
  if (bed) {
    [x0, y0, x1, y1] = [0, 0, bed.w, bed.h];
    const fp = footprint(s);
    if (fp) { x0 = Math.min(x0, fp.x0); y0 = Math.min(y0, fp.y0); x1 = Math.max(x1, fp.x1); y1 = Math.max(y1, fp.y1); }
  } else {
    const P = view.path;
    if (!P || !P.x.length) return;
    const [a, b] = viewRange(s);
    x0 = Infinity; y0 = Infinity; x1 = -Infinity; y1 = -Infinity;
    for (let i = 0; i < P.x.length; i++) {
      if (P.line[i] < a || P.line[i] >= b) continue;
      x0 = Math.min(x0, P.x[i]); x1 = Math.max(x1, P.x[i]); y0 = Math.min(y0, P.y[i]); y1 = Math.max(y1, P.y[i]);
    }
    if (!isFinite(x0)) return;
    const env = s.machine && s.machine.envelope;
    if (env) { x0 = Math.min(x0, env.min_x); y0 = Math.min(y0, env.min_y); x1 = Math.max(x1, env.max_x); y1 = Math.max(y1, env.max_y); }
  }
  const w = Math.max(x1 - x0, 1), h = Math.max(y1 - y0, 1);
  const pad = 34;                                         // room for the grid labels
  view.scale = Math.min((view.cw - 2 * pad) / w, (view.ch - 2 * pad) / h);
  view.cx = (x0 + x1) / 2; view.cy = (y0 + y1) / 2; view.fitted = true;
}

function sizeCanvas(canvas) {
  const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const w = Math.max(50, Math.round(r.width)), h = Math.max(50, Math.round(r.height));
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  view.cw = w; view.ch = h;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

const toPx = (x, y) => [view.cw / 2 + (x - view.cx) * view.scale, view.ch / 2 - (y - view.cy) * view.scale];
const toFrame = (px, py) => [view.cx + (px - view.cw / 2) / view.scale, view.cy - (py - view.ch / 2) / view.scale];
const f2 = (v) => (Math.abs(v) < 0.005 ? 0 : v).toFixed(2);

function renderView(s, force) {
  if (!s) return;
  const job = s.job;
  const sec = document.getElementById("view-section");
  const bed = bedInfo(s);
  sec.hidden = !((job && job.executable !== false) || bed);
  if (sec.hidden) return;
  if (job && job.job_id !== view.jobId) { loadPath(job.job_id).then(() => renderView(lastState, true)); return; }
  if (!job && view.jobId) { view.jobId = null; view.path = null; view.wb = null; view.pend = null; }
  const now = Date.now();
  if (!force && now - view.drawnAt < 400) return;          // ~2.5 Hz: light on the tablet
  view.drawnAt = now;
  const canvas = document.getElementById("path-canvas"), ctx = sizeCanvas(canvas);
  ctx.fillStyle = "#0b0b0b"; ctx.fillRect(0, 0, view.cw, view.ch);
  if (!view.fitted) fitView(s);
  if (!view.fitted && bed) fitView(s);
  const P = view.path, st = s.setup || {};

  // ---- bed, 6 in grid, labels
  if (bed) {
    const [bx0, by1] = toPx(0, bed.h), [bx1, by0] = toPx(bed.w, 0);
    ctx.fillStyle = "#121417"; ctx.fillRect(bx0, by1, bx1 - bx0, by0 - by1);
    const stepPx = GRID_IN * view.scale;
    const every = stepPx >= 30 ? 1 : stepPx >= 15 ? 2 : stepPx >= 7 ? 4 : 8;
    ctx.lineWidth = 1; ctx.font = "11px monospace";
    for (let k = 0; k * GRID_IN <= bed.w + 1e-6; k++) {
      const [x] = toPx(k * GRID_IN, 0);
      ctx.strokeStyle = k % (2 * every) === 0 ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.07)";
      ctx.beginPath(); ctx.moveTo(x, by1); ctx.lineTo(x, by0); ctx.stroke();
      if (k % every === 0) { ctx.fillStyle = "#8b95a3"; ctx.textAlign = "center"; ctx.fillText(String(k * GRID_IN), x, by1 - 6); }
    }
    for (let k = 0; k * GRID_IN <= bed.h + 1e-6; k++) {
      const [, y] = toPx(0, k * GRID_IN);
      ctx.strokeStyle = k % (2 * every) === 0 ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.07)";
      ctx.beginPath(); ctx.moveTo(bx0, y); ctx.lineTo(bx1, y); ctx.stroke();
      if (k % every === 0) { ctx.fillStyle = "#8b95a3"; ctx.textAlign = "right"; ctx.fillText(String(k * GRID_IN), bx0 - 5, y + 4); }
    }
    ctx.textAlign = "left";
    ctx.strokeStyle = bed.known ? "rgba(200,206,216,0.85)" : "rgba(251,191,36,0.7)"; ctx.lineWidth = 1.5;
    ctx.setLineDash(bed.known ? [] : [6, 5]);
    ctx.strokeRect(bx0, by1, bx1 - bx0, by0 - by1); ctx.setLineDash([]);
    // home corner
    ctx.fillStyle = "#60a5fa"; ctx.beginPath(); ctx.arc(bx0, by0, 4, 0, 2 * Math.PI); ctx.fill();
    ctx.font = "11px monospace"; ctx.fillText("home", bx0 + 6, by0 - 6);
  }

  // ---- job path
  const T = bed ? placer(s) : (x, y) => [x, y];
  const fp = bed ? footprint(s) : null;
  const pending = !!view.pend;
  if (P && job) {
    const [a, b] = viewRange(s);
    const done = job.current_line;
    const styles = [
      { test: (i) => P.kind[i] === 0 && P.line[i] >= done, color: pending ? "#9a8a5a" : "#666", width: 2, dash: [] },
      { test: (i) => P.kind[i] === 1, color: "#a855f7", width: 1, dash: [6, 6] },
      { test: (i) => P.kind[i] === 0 && P.line[i] < done, color: "#4ade80", width: 2.5, dash: [] },
    ];
    for (const sty of styles) {
      ctx.beginPath(); ctx.strokeStyle = sty.color; ctx.lineWidth = sty.width; ctx.setLineDash(sty.dash);
      for (let i = 1; i < P.x.length; i++) {
        if (P.line[i] < a || P.line[i] >= b || P.line[i - 1] < a || !sty.test(i)) continue;
        const p0 = toPx(...T(P.x[i - 1], P.y[i - 1])), p1 = toPx(...T(P.x[i], P.y[i]));
        ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  // ---- footprint (bed view): amber while not yet placed, red when off the bed
  let off = false;
  if (fp) {
    off = fp.x0 < -1e-4 || fp.y0 < -1e-4 || fp.x1 > bed.w + 1e-4 || fp.y1 > bed.h + 1e-4;
    ctx.strokeStyle = off ? "#f87171" : pending ? "#fbbf24" : "rgba(96,165,250,0.6)";
    ctx.lineWidth = off || pending ? 2 : 1; ctx.setLineDash([7, 5]);
    ctx.beginPath();
    fp.poly.forEach((p, i) => { const q = toPx(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
    ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
    if (off) {
      const [lx, ly] = toPx(fp.x0, fp.y1);
      ctx.fillStyle = "#f87171"; ctx.font = "bold 12px monospace"; ctx.fillText("OFF THE BED", lx + 4, ly - 8);
    }
  } else if (!bed && job) {
    // not homed: the printer envelope from the print origin, as before
    const env = s.machine && s.machine.envelope;
    if (env) {
      const [ex0, ey1] = toPx(env.min_x, env.max_y), [ex1, ey0] = toPx(env.max_x, env.min_y);
      ctx.strokeStyle = "rgba(170,176,186,0.7)"; ctx.lineWidth = 1; ctx.setLineDash([4, 6]);
      ctx.strokeRect(ex0, ey1, ex1 - ex0, ey0 - ey1); ctx.setLineDash([]);
    }
  }

  // ---- start point (the design's own 0, 0 isn't drawn: it can sit off the bed and means nothing here)
  if (job) {
    const fm = job.first_motion;
    if (fm && typeof fm.x_in === "number" && typeof fm.y_in === "number") {
      const [sx, sy] = toPx(...T(fm.x_in, fm.y_in));
      ctx.strokeStyle = "#fbbf24"; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(sx, sy, 9, 0, 2 * Math.PI); ctx.stroke();
      ctx.beginPath(); ctx.arc(sx, sy, 3.5, 0, 2 * Math.PI); ctx.fillStyle = "#fbbf24"; ctx.fill();
      ctx.font = "bold 11px monospace";
      ctx.fillText("start", sx + 13, sy + 4);
    }
  }

  // ---- nozzle
  if (bed && st.homed) {
    const [nx, ny] = toPx(s.x_in, s.y_in);
    ctx.fillStyle = "#f87171"; ctx.beginPath(); ctx.arc(nx, ny, 6, 0, 2 * Math.PI); ctx.fill();
  } else if (!bed && st.work_x != null) {
    const [nx, ny] = toPx(st.work_x, st.work_y);
    ctx.fillStyle = "#f87171"; ctx.beginPath(); ctx.arc(nx, ny, 6, 0, 2 * Math.PI); ctx.fill();
  }

  // ---- tapped point
  if (view.tap) {
    const [tx, ty] = toPx(view.tap[0], view.tap[1]);
    ctx.strokeStyle = "#e5e7eb"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(tx - 10, ty); ctx.lineTo(tx + 10, ty); ctx.moveTo(tx, ty - 10); ctx.lineTo(tx, ty + 10); ctx.stroke();
    const label = `X ${f2(view.tap[0])}  Y ${f2(view.tap[1])} in` + (bed ? "" : " (from the start point)");
    ctx.font = "bold 13px monospace";
    const w = ctx.measureText(label).width + 12;
    const lx = Math.min(tx + 12, view.cw - w - 4), ly = Math.max(ty - 28, 4);
    ctx.fillStyle = "rgba(17,24,39,0.92)"; ctx.fillRect(lx, ly, w, 22);
    ctx.fillStyle = "#e5e7eb"; ctx.fillText(label, lx + 6, ly + 15);
  }

  updatePlaceControls(s, fp, off);
  const note = [];
  if (bed && !bed.known) note.push(`Machine size not set: the bed is a ${PLACEHOLDER_BED_IN} × ${PLACEHOLDER_BED_IN} in placeholder (set it in ESP32 settings > Machine size).`);
  if (bed && st.placement_pending) note.push("Not homed yet: the placement shown is applied at Home & square." +
    (st.origin_set ? " Until then the job prints from the start point you set by hand." : ""));
  if (P && P.decimated) note.push(`Simplified view (${P.points} moves).`);
  if (!job) note.push("Load a job to place it on the bed.");
  note.push("Tap anywhere for its position.");
  document.getElementById("view-note").textContent = note.join(" ");
}

function updatePlaceControls(s, fp, off) {
  const row = document.getElementById("place-row"), note = document.getElementById("place-note");
  const bed = bedInfo(s), job = s.job;
  row.hidden = !(bed && job);
  if (row.hidden) { note.textContent = ""; return; }
  const can = canPlace(s), cur = currentPlacement(s);
  const setv = (id, v) => { const el = document.getElementById(id); if (document.activeElement !== el) el.value = v; el.disabled = !can; };
  const sp = startPos(s) || (fp && [fp.x0, fp.y0]);
  if (sp) { setv("place-x", f2(sp[0])); setv("place-y", f2(sp[1])); }
  setv("place-rot", String(Math.round(normDeg(cur.rot) * 100) / 100));
  for (const id of ["place-ccw", "place-cw", "place-90"]) document.getElementById(id).disabled = !can;
  const apply = document.getElementById("place-apply");
  apply.disabled = !can || !view.pend;
  apply.classList.toggle("pending", !!view.pend);
  document.getElementById("place-undo").disabled = !view.pend;
  note.className = off ? "warn" : "";
  if (!can && job.current_line > 0) note.textContent = "This job has started, so its place on the bed is locked.";
  else if (!can && job.state !== "ready") note.textContent = "Placement is locked while the job is running.";
  else if (view.pend) note.textContent = (off ? "Part of the job is off the bed. " : "") +
    (s.setup && s.setup.placement_pending
      ? "Not placed yet: tap \"Place job here\". It takes effect at Home & square."
      : "Not placed yet: tap \"Place job here\" to put the job there (the machine doesn't move).");
  else note.textContent = (off ? "Part of the job is off the bed. " : "") +
    "Drag the job to move it, turn it with two fingers or the buttons (it turns about its start). Start X / Y = where the job starts, in inches from home.";
}

async function applyPlacement() {
  const s = lastState, cur = currentPlacement(s), note = document.getElementById("place-note");
  note.className = ""; note.textContent = "Placing…";
  try {
    const r = await fetch("/api/job/place", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ x_in: cur.ox, y_in: cur.oy, rotation_deg: normDeg(cur.rot) }),
    });
    const d = await r.json();
    if (d.success) { view.pend = null; view.keepView = true; note.textContent = d.pending ? "Placement saved: Home & square to apply it." : "Placed."; }
    else { note.className = "warn"; note.textContent = d.error || "Couldn't place the job."; }
  } catch (e) {
    note.className = "warn"; note.textContent = `Couldn't place the job: ${e}`;
  }
  renderView(lastState, true);
}

function attachView() {
  const canvas = document.getElementById("path-canvas");
  const main = document.getElementById("main-content");
  const setMainH = () => {
    document.documentElement.style.setProperty("--main-h", main.clientHeight + "px");
    renderView(lastState, true);
  };
  try { new ResizeObserver(setMainH).observe(main); } catch (_) { window.addEventListener("resize", setMainH); }
  try { new ResizeObserver(() => renderView(lastState, true)).observe(canvas); } catch (_) { /* resize event above */ }
  setMainH();

  const zoom = (f) => { view.scale *= f; renderView(lastState, true); };
  document.getElementById("view-zoom-in").addEventListener("click", () => zoom(1.4));
  document.getElementById("view-zoom-out").addEventListener("click", () => zoom(1 / 1.4));
  document.getElementById("view-fit").addEventListener("click", () => { view.fitted = false; renderView(lastState, true); });
  document.getElementById("view-all").addEventListener("change", () => { view.fitted = false; renderView(lastState, true); });

  // placement controls
  const turn = (d) => { if (canPlace(lastState)) { setRotation(lastState, currentPlacement(lastState).rot + d); renderView(lastState, true); } };
  document.getElementById("place-ccw").addEventListener("click", () => turn(15));
  document.getElementById("place-cw").addEventListener("click", () => turn(-15));
  document.getElementById("place-90").addEventListener("click", () => turn(90));
  document.getElementById("place-apply").addEventListener("click", applyPlacement);
  document.getElementById("place-undo").addEventListener("click", () => { view.pend = null; renderView(lastState, true); });
  const fieldMove = (axis) => (e) => {
    const s = lastState, fp = footprint(s), v = parseFloat(e.target.value);
    const sp = startPos(s) || (fp && [fp.x0, fp.y0]);
    if (!sp || !isFinite(v) || !canPlace(s)) return;
    const cur = { ...currentPlacement(s) };
    if (axis === "x") cur.ox += v - sp[0]; else cur.oy += v - sp[1];
    view.pend = cur; renderView(s, true);
  };
  document.getElementById("place-x").addEventListener("change", fieldMove("x"));
  document.getElementById("place-y").addEventListener("change", fieldMove("y"));
  document.getElementById("place-rot").addEventListener("change", (e) => {
    const v = parseFloat(e.target.value);
    if (isFinite(v) && canPlace(lastState)) { setRotation(lastState, v); renderView(lastState, true); }
  });

  // pointer gestures: one finger drags the job (or pans), two fingers turn the job (or zoom), a tap reads a position
  const local = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const inside = (pt, poly) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const onJob = (px, py) => {
    const s = lastState, fp = s && bedInfo(s) && footprint(s);
    if (!fp || !canPlace(s)) return false;
    const pt = toFrame(px, py), m = 6 / view.scale;      // a little slack around the outline
    const grown = fp.poly.map(([x, y]) => [x + Math.sign(x - fp.cx) * m, y + Math.sign(y - fp.cy) * m]);
    return inside(pt, grown);
  };
  const two = () => { const [a, b] = [...view.ptrs.values()]; return { a, b,
    ang: Math.atan2(b[1] - a[1], b[0] - a[0]), dist: Math.hypot(b[0] - a[0], b[1] - a[1]) }; };

  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    const p = local(e);
    view.ptrs.set(e.pointerId, p);
    if (view.ptrs.size === 1) {
      const job = onJob(p[0], p[1]);
      view.g = { kind: job ? "move" : "pan", start: p, last: p, moved: false,
                 startPl: { ...currentPlacement(lastState) }, startFrame: toFrame(p[0], p[1]) };
    } else if (view.ptrs.size === 2) {
      const t = two(), mid = [(t.a[0] + t.b[0]) / 2, (t.a[1] + t.b[1]) / 2];
      const job = (view.g && view.g.kind === "move") || onJob(mid[0], mid[1]);
      view.g = { kind: job ? "turn" : "pinch", ang: t.ang, dist: t.dist, moved: true,
                 rot0: currentPlacement(lastState).rot };
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!view.ptrs.has(e.pointerId) || !view.g) return;
    const p = local(e);
    view.ptrs.set(e.pointerId, p);
    const g = view.g;
    if ((g.kind === "move" || g.kind === "pan") && view.ptrs.size === 1) {
      if (Math.hypot(p[0] - g.start[0], p[1] - g.start[1]) > 6) g.moved = true;
      if (!g.moved) return;
      if (g.kind === "move") {
        const f = toFrame(p[0], p[1]);
        view.pend = { ...g.startPl, ox: g.startPl.ox + f[0] - g.startFrame[0], oy: g.startPl.oy + f[1] - g.startFrame[1] };
      } else {
        view.cx -= (p[0] - g.last[0]) / view.scale;
        view.cy += (p[1] - g.last[1]) / view.scale;
      }
      g.last = p;
      renderView(lastState, true);
    } else if (view.ptrs.size === 2 && (g.kind === "turn" || g.kind === "pinch")) {
      const t = two();
      if (g.kind === "turn") {
        let d = -(t.ang - g.ang) * 180 / Math.PI;          // screen Y points down
        d = Math.round(d);                                  // whole degrees
        setRotation(lastState, g.rot0 + d);
      } else if (g.dist > 0) {
        view.scale *= t.dist / g.dist; g.dist = t.dist;
      }
      renderView(lastState, true);
    }
  });
  const end = (e) => {
    if (!view.ptrs.has(e.pointerId)) return;
    const g = view.g;
    if (g && !g.moved && view.ptrs.size === 1 && e.type === "pointerup") {
      const p = view.ptrs.get(e.pointerId);
      view.tap = toFrame(p[0], p[1]);
      renderView(lastState, true);
    }
    view.ptrs.delete(e.pointerId);
    if (view.ptrs.size === 0) view.g = null;
    else if (view.ptrs.size === 1 && g && (g.kind === "turn" || g.kind === "pinch")) view.g = { kind: "done", moved: true };
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
}

function fmtDuration(secs) {
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

// ------------------------------------------------------------------ //
// Held-input (jog + Z) release safety                                 //
// --------------------------------------------------------------------
// Design (eighth-pass hardening, 2026-10-25):
//
//  * One Pointer Events implementation for BOTH jog and Z buttons.
//    Pointer events unify mouse + touch + pen; `setPointerCapture`
//    on pointerdown guarantees the SAME button receives pointerup /
//    pointercancel / lostpointercapture even if the finger / cursor
//    is dragged off, over another element, or past the window edge.
//
//  * Global `visibilitychange`, `blur`, `pagehide` handlers call
//    `stopAllHeldInputs()`. If the tab is backgrounded or the
//    browser loses focus, both held jog AND held Z are released
//    immediately — the UI never relies on the server's dead-man
//    timeout as the primary stop mechanism.
//
//  * `window.onbeforeunload` is implicit: closing the tab closes
//    the WS, the server's websocket_endpoint `finally` releases
//    every held source for that WS.
//
//  * Client-side belt-and-braces: an INPUT_MAX_HOLD_MS timer stops
//    the input even if every event path above fails. The number
//    matches the server's `Z_MAX_RUN_S` so client and server agree
//    on the ceiling.
//
// The server-side `Z_TIMEOUT_S=0.3` dead-man and `Z_MAX_RUN_S=30`
// run ceiling are the ultimate safety net below all of this; they
// remain unchanged.
// ------------------------------------------------------------------ //

// Hard client-side ceiling for any held input. Matches server
// Z_MAX_RUN_S / jog usage patterns. If this timer fires something
// has gone wrong — log and release.
const INPUT_MAX_HOLD_MS = 30 * 1000;

let jogHeartbeatInterval = null;
let jogActive = false;
let jogMaxHoldTimer = null;

function startJog(axis, dir) {
  if (jogActive) stopJog();
  jogActive = true;
  send({ type: "jog_start", axis, direction: dir });
  // Send heartbeat every 100 ms to keep jog alive on the server
  jogHeartbeatInterval = setInterval(() => {
    send({ type: "jog_heartbeat" });
  }, 100);
  clearTimeout(jogMaxHoldTimer);
  jogMaxHoldTimer = setTimeout(() => {
    if (jogActive) {
      console.warn("Jog client max-hold ceiling reached — stopping");
      stopJog();
    }
  }, INPUT_MAX_HOLD_MS);
}

function stopJog() {
  if (!jogActive) return;
  jogActive = false;
  clearInterval(jogHeartbeatInterval);
  jogHeartbeatInterval = null;
  clearTimeout(jogMaxHoldTimer);
  jogMaxHoldTimer = null;
  send({ type: "jog_stop" });
}

let zHeartbeatInterval = null;
let zActive = false;
let zMaxHoldTimer = null;

function startZ(direction) {
  if (zActive) stopZ();
  zActive = true;
  send({ type: "z_start", direction });
  zHeartbeatInterval = setInterval(() => send({ type: "z_heartbeat" }), 100);
  clearTimeout(zMaxHoldTimer);
  zMaxHoldTimer = setTimeout(() => {
    if (zActive) {
      console.warn("Z client max-hold ceiling reached — stopping");
      stopZ();
    }
  }, INPUT_MAX_HOLD_MS);
}

function stopZ() {
  if (!zActive) return;
  zActive = false;
  clearInterval(zHeartbeatInterval);
  zHeartbeatInterval = null;
  clearTimeout(zMaxHoldTimer);
  zMaxHoldTimer = null;
  send({ type: "z_stop" });
}

// Any time the browser loses visibility / focus / is being
// backgrounded, stop every held input. Belt-and-braces for the
// case where OS-level focus loss means no pointerup fires.
function stopAllHeldInputs() {
  if (jogActive) stopJog();
  if (zActive) stopZ();
}

// Attach once. Idempotent — safe to call from the DOMContentLoaded block
// AND from any future test harness.
let _globalReleaseHandlersAttached = false;
function attachGlobalReleaseHandlers() {
  if (_globalReleaseHandlersAttached) return;
  _globalReleaseHandlersAttached = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") stopAllHeldInputs();
  });
  window.addEventListener("blur", stopAllHeldInputs);
  window.addEventListener("pagehide", stopAllHeldInputs);
  window.addEventListener("beforeunload", stopAllHeldInputs);
}

// Shared Pointer Events wiring for a press-and-hold button that
// starts/stops some held action. Callers provide `onStart()` and
// `onStop()`. Guarantees release on EVERY release path: pointerup
// (same spot), pointercancel (OS cancel), lostpointercapture (DOM
// re-render / capture released), pointerleave (cursor exits while
// not captured — rare fallback). Also calls `onStop()` if the
// button becomes disabled while pressed.

// Module-level list of every held button's force-release function. On
// WS disconnect / reconnect, call `forceReleaseAllHeldButtons()` so no
// stale pointerId / "pressing" state can block the next deliberate press.
const _heldButtonResetters = [];
function forceReleaseAllHeldButtons() {
  for (const r of _heldButtonResetters) {
    try { r(); } catch (_) {}
  }
}

function attachHeldButton(btn, onStart, onStop, {skipFn} = {}) {
  let pointerId = null;

  const begin = (e) => {
    if (btn.disabled) return;
    if (skipFn && skipFn()) return;
    if (pointerId !== null) return;
    pointerId = e.pointerId;
    try { btn.setPointerCapture(pointerId); } catch (_) { /* older browsers */ }
    btn.classList.add("pressing");
    onStart();
  };

  const end = (e) => {
    if (e && e.pointerId != null && pointerId != null && e.pointerId !== pointerId) return;
    if (pointerId !== null) {
      try { btn.releasePointerCapture(pointerId); } catch (_) {}
    }
    pointerId = null;
    btn.classList.remove("pressing");
    onStop();
  };

  // Force-release path for the WS disconnect / reconnect handler.
  // Resets local pointer state WITHOUT re-sending a stop (the server-
  // side cleanup already released any held source when the WS died;
  // we just need the UI to be clean so the next press works).
  const forceReset = () => {
    if (pointerId !== null) {
      try { btn.releasePointerCapture(pointerId); } catch (_) {}
      pointerId = null;
    }
    btn.classList.remove("pressing");
  };
  _heldButtonResetters.push(forceReset);

  btn.addEventListener("pointerdown", begin);
  btn.addEventListener("pointerup", end);
  btn.addEventListener("pointercancel", end);
  btn.addEventListener("lostpointercapture", end);
  // Pointerleave is a last-resort for the case where no pointer
  // capture was granted (older browsers). It is ignored if we
  // released capture ourselves on pointerup.
  btn.addEventListener("pointerleave", (e) => {
    if (pointerId !== null) end(e);
  });
  // If the button is disabled mid-press, no further pointer events
  // reach it. Watch for disabled -> true via MutationObserver so we
  // can stop immediately.
  const mo = new MutationObserver(() => {
    if (btn.disabled && pointerId !== null) end({pointerId});
  });
  mo.observe(btn, {attributes: true, attributeFilter: ["disabled"]});
  return () => mo.disconnect();
}

function attachJogButton(btn) {
  const axis = btn.dataset.axis;
  const dir  = parseInt(btn.dataset.dir, 10);
  // Belt-and-braces: Z buttons used to share the .jog-btn class and were
  // wired here by mistake, firing a jog_start with axis=null direction=null
  // (JSON converts NaN to null) that threw TypeError server-side. The
  // Z buttons no longer carry .jog-btn, and if any new unlabelled button
  // slips in with the class, skip it rather than send a malformed message.
  if (!axis || !["X", "Y"].includes(axis) || !Number.isFinite(dir)) {
    return;
  }
  attachHeldButton(btn, () => startJog(axis, dir), () => stopJog());
}

function attachZButton(btn) {
  const dir = btn.dataset.zdir;
  if (!dir || !["up", "down"].includes(dir)) return;
  attachHeldButton(btn, () => startZ(dir), () => stopZ());
}

// ------------------------------------------------------------------ //
// Press-and-hold buttons (Stop 2.5 s, Confirm reposition 2 s)          //
// ------------------------------------------------------------------ //

const STOP_HOLD_MS = 2500;
const CONFIRM_HOLD_MS = 2000;

/**
 * Run onComplete only after the button has been held for `ms`. Releasing,
 * leaving the button, or the button becoming disabled cancels it.
 * Works with touch, mouse, and keyboard (Space / Enter held).
 * onBegin (optional) captures a value at the start of the hold, passed to
 * onComplete. Returns a cancel function.
 */
function attachHoldButton(btn, ms, onComplete, onBegin = () => undefined) {
  let timer = null;
  let touchId = null;
  btn.style.setProperty("--hold-ms", ms + "ms");

  function beginHold() {
    if (btn.disabled || timer !== null) return;
    btn.classList.add("holding");
    const captured = onBegin();
    timer = setTimeout(() => {
      endHold();
      if (!btn.disabled) onComplete(captured);
    }, ms);
  }

  function endHold() {
    btn.classList.remove("holding");
    clearTimeout(timer);
    timer = null;
  }

  btn.addEventListener("touchstart", (e) => {
    e.preventDefault();
    if (touchId !== null) return;
    touchId = e.changedTouches[0].identifier;
    beginHold();
  }, { passive: false });

  const touchEnd = (e) => {
    const t = Array.from(e.changedTouches).find(t => t.identifier === touchId);
    if (!t) return;
    touchId = null;
    endHold();
  };
  btn.addEventListener("touchend", touchEnd);
  btn.addEventListener("touchcancel", touchEnd);

  btn.addEventListener("mousedown", () => beginHold());
  btn.addEventListener("mouseup",   () => endHold());
  btn.addEventListener("mouseleave",() => endHold());

  btn.addEventListener("keydown", (e) => {
    if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); beginHold(); }
  });
  btn.addEventListener("keyup", (e) => {
    if (e.key === " " || e.key === "Enter") endHold();
  });
  btn.addEventListener("blur", () => endHold());

  return endHold;
}

const SET_ORIGIN_HOLD_MS = 1500;
const PRIME_HOLD_MS = 1000;

function attachSetupButtons() {
  const homeBtn = document.getElementById("btn-home");
  if (homeBtn) attachHoldButton(homeBtn, SET_ORIGIN_HOLD_MS, () => send({ type: "home" }));
  attachHoldButton(document.getElementById("btn-set-origin"), SET_ORIGIN_HOLD_MS,
    () => send({ type: "set_origin" }));
  attachHoldButton(document.getElementById("btn-prime"), PRIME_HOLD_MS,
    () => send({ type: "prime" }));
  document.getElementById("btn-set-prime").addEventListener("click", () => send({ type: "set_prime" }));
}

let cancelConfirmHold = () => {};

// STOP button: SINGLE-TAP, IMMEDIATE. No hold-to-confirm, no dialog.
// Fires on `pointerdown` (not `click`) so the operator doesn't have to
// wait for pointerup → click synthesis on touchscreens. The physical
// hardwired E-stop remains the primary emergency device.
function attachStopButton() {
  const btn = document.getElementById("btn-stop");
  if (!btn) return;
  const fire = (e) => {
    if (e) e.preventDefault();
    if (btn.disabled) return;
    btn.classList.add("pressing");
    setTimeout(() => btn.classList.remove("pressing"), 150);
    send({ type: "stop" });
  };
  btn.addEventListener("pointerdown", fire);
  // Keyboard accessibility (Space / Enter when focused) also fires once.
  btn.addEventListener("keydown", (e) => {
    if ((e.key === " " || e.key === "Enter") && !e.repeat) fire(e);
  });
}

const RSTOP_CLEAR_HOLD_MS = 2000;

function attachRemoteStopClear() {
  attachHoldButton(document.getElementById("btn-rstop-clear"), RSTOP_CLEAR_HOLD_MS,
    () => send({ type: "remote_stop_clear" }));
}

// ---- Exit kiosk (hold 1.5 s) — closes Chromium kiosk; backend keeps running
const EXIT_KIOSK_HOLD_MS = 1500;

// ------------------------------------------------------------------ //
// Industrial touchscreen scrollbar — only wires up when the custom     //
// scrollbar DOM is present (it's CSS-hidden on desktop; the elements   //
// exist but their event handlers are harmless there).                  //
// ------------------------------------------------------------------ //

function attachTouchScrollbar() {
  const main  = document.getElementById("main-content");
  const bar   = document.getElementById("touch-scrollbar");
  const track = document.getElementById("ts-track");
  const thumb = document.getElementById("ts-thumb");
  const up    = document.getElementById("ts-up");
  const down  = document.getElementById("ts-down");
  if (!main || !bar || !track || !thumb || !up || !down) return;

  // The minimum thumb height so a finger can always grab it, even on a
  // page with very long content. Must match the CSS min-height.
  const MIN_THUMB_PX = 80;

  // Sync the thumb's size + position to the current scroll state. Called on
  // scroll, resize, and any DOM mutation inside #main-content.
  function sync() {
    // The bar starts where the page content starts: below the status bar
    // and any yellow messages, never on top of them (2026-12-11).
    bar.style.top = Math.max(0, Math.round(main.getBoundingClientRect().top)) + "px";
    const trackH = track.clientHeight;
    const scrollH = main.scrollHeight;
    const clientH = main.clientHeight;
    if (scrollH <= clientH || trackH <= 0) {
      // Content fits — no scrolling needed. Show a disabled full-height thumb
      // so the control still reads as "scrollbar" rather than vanishing.
      thumb.style.height = trackH + "px";
      thumb.style.top = "0";
      thumb.classList.add("disabled");
      return;
    }
    thumb.classList.remove("disabled");
    const rawThumbH = trackH * (clientH / scrollH);
    const thumbH = Math.max(MIN_THUMB_PX, Math.round(rawThumbH));
    const maxThumbTop = Math.max(0, trackH - thumbH);
    const scrollRatio = main.scrollTop / (scrollH - clientH);
    const thumbTop = Math.round(scrollRatio * maxThumbTop);
    thumb.style.height = thumbH + "px";
    thumb.style.top = thumbTop + "px";
  }

  main.addEventListener("scroll", sync, { passive: true });
  window.addEventListener("resize", sync);
  // Sections appear / disappear (printer settings, hw panel, console) —
  // observe mutations so the thumb size tracks the real content height.
  try {
    const mo = new MutationObserver(sync);
    mo.observe(main, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["hidden", "style", "class"],
    });
  } catch (_) { /* no MutationObserver (very old browser): sync on scroll only */ }
  try { new ResizeObserver(sync).observe(main); } catch (_) { /* older browser: resize event only */ }
  // Initial sync when fonts / layout settle.
  requestAnimationFrame(sync);

  // ---- Thumb drag ---------------------------------------------------
  let dragPointerId = null;
  let dragStartClientY = 0;
  let dragStartScrollTop = 0;
  let dragTrackH = 0;
  let dragThumbH = 0;
  let dragMaxScrollTop = 0;

  thumb.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    dragPointerId = e.pointerId;
    dragStartClientY = e.clientY;
    dragStartScrollTop = main.scrollTop;
    dragTrackH = track.clientHeight;
    dragThumbH = thumb.offsetHeight;
    dragMaxScrollTop = Math.max(1, main.scrollHeight - main.clientHeight);
    try { thumb.setPointerCapture(e.pointerId); } catch (_) {}
    thumb.classList.add("pressing");
  });
  thumb.addEventListener("pointermove", (e) => {
    if (e.pointerId !== dragPointerId) return;
    const dy = e.clientY - dragStartClientY;
    const maxThumbTop = Math.max(1, dragTrackH - dragThumbH);
    const trackRatio = dy / maxThumbTop;
    main.scrollTop = dragStartScrollTop + trackRatio * dragMaxScrollTop;
  });
  const dragEnd = (e) => {
    if (e && e.pointerId != null && dragPointerId != null && e.pointerId !== dragPointerId) return;
    if (dragPointerId !== null) {
      try { thumb.releasePointerCapture(dragPointerId); } catch (_) {}
    }
    dragPointerId = null;
    thumb.classList.remove("pressing");
  };
  thumb.addEventListener("pointerup", dragEnd);
  thumb.addEventListener("pointercancel", dragEnd);
  thumb.addEventListener("lostpointercapture", dragEnd);

  // ---- Track tap: page up / down ------------------------------------
  // Tap above the thumb → page up; below → page down. 85 % of a viewport
  // per tap, smooth-scrolled, matches native pager behaviour.
  track.addEventListener("pointerdown", (e) => {
    if (e.target === thumb || e.target.closest(".ts-thumb")) return;
    const trackRect = track.getBoundingClientRect();
    const thumbRect = thumb.getBoundingClientRect();
    const clickY = e.clientY;
    const pageAmount = Math.max(60, Math.round(main.clientHeight * 0.85));
    const dir = clickY < thumbRect.top ? -1 : 1;
    main.scrollBy({ top: dir * pageAmount, behavior: "smooth" });
  });

  // ---- Arrow buttons: press-and-hold continuous scroll --------------
  // The first step fires immediately; a setInterval then repeats every
  // 50 ms while held. Release stops scrolling at once.
  function arrowHold(button, pxPerStep) {
    let pointerId = null;
    let timer = null;
    const start = (e) => {
      if (pointerId !== null) return;
      pointerId = e.pointerId;
      try { button.setPointerCapture(e.pointerId); } catch (_) {}
      button.classList.add("pressing");
      main.scrollBy({ top: pxPerStep });
      timer = setInterval(() => {
        main.scrollBy({ top: pxPerStep });
      }, 50);
    };
    const stop = (e) => {
      if (e && e.pointerId != null && pointerId != null && e.pointerId !== pointerId) return;
      if (pointerId !== null) {
        try { button.releasePointerCapture(pointerId); } catch (_) {}
      }
      pointerId = null;
      if (timer !== null) { clearInterval(timer); timer = null; }
      button.classList.remove("pressing");
    };
    button.addEventListener("pointerdown", start);
    button.addEventListener("pointerup", stop);
    button.addEventListener("pointercancel", stop);
    button.addEventListener("lostpointercapture", stop);
  }
  arrowHold(up,   -40);
  arrowHold(down,  40);
}

function attachExitKiosk() {
  const btn = document.getElementById("btn-exit-kiosk");
  if (!btn) return;
  attachHoldButton(btn, EXIT_KIOSK_HOLD_MS, async () => {
    try {
      const resp = await fetch("/api/exit_kiosk", { method: "POST" });
      const data = await resp.json();
      if (!data.ok) {
        showNotice(data.error || "Exit kiosk failed.");
      }
      // On success Chromium is closing right now; nothing more to do.
    } catch (e) {
      showNotice("Exit kiosk request failed: " + e);
    }
  });
}

function attachHardwarePanel() {
  const toggle = document.getElementById("hw-toggle");
  const body = document.getElementById("hw-body");
  toggle.addEventListener("click", () => {
    const open = body.style.display === "none";
    body.style.display = open ? "block" : "none";
    toggle.textContent = "Hardware / Commissioning " + (open ? "▴" : "▾");
    if (open) renderHardware(lastState);
  });
}

function attachConfirmButton() {
  const btn = document.getElementById("btn-confirm");
  cancelConfirmHold = attachHoldButton(btn, CONFIRM_HOLD_MS,
    // Send the lift that was shown when the hold began; the server refuses it if stale.
    (lift) => send({ type: "confirm_reposition", lift }),
    () => parseInt(btn.dataset.lift, 10));
}

// ------------------------------------------------------------------ //
// Other controls                                                       //
// ------------------------------------------------------------------ //

function attachControls() {
  document.getElementById("btn-hold").addEventListener("click", () => {
    send({ type: "hold" });
  });
  document.getElementById("btn-resume").addEventListener("click", () => {
    send({ type: "resume" });
  });
  document.getElementById("btn-start").addEventListener("click", () => {
    send({ type: "job_start" });
  });

}

// ------------------------------------------------------------------ //
// File upload                                                          //
// ------------------------------------------------------------------ //

function attachFileUpload() {
  const input = document.getElementById("file-input");
  const statusEl = document.getElementById("upload-status");

  input.addEventListener("change", async () => {
    const file = input.files[0];
    if (!file) return;

    statusEl.textContent = `Uploading ${file.name}…`;
    statusEl.className = "";
    input.value = "";

    const form = new FormData();
    form.append("file", file);

    try {
      const resp = await fetch("/upload", { method: "POST", body: form });
      const data = await resp.json();
      if (data.success && data.saved_only) {
        statusEl.textContent = data.message;
        statusEl.className = "upload-ok";
      } else if (data.success) {
        statusEl.textContent = data.kind !== "building"
          ? `Uploaded: ${data.filename} (${data.total_lines} lines)`
          : data.executable === false
            ? `Uploaded: ${data.filename} (${data.total_lifts} lifts) — not executable: structure only`
            : `Uploaded: ${data.filename} (${data.total_lifts} lifts, ${data.total_lines} lines)`;
        statusEl.className = "upload-ok";
      } else {
        statusEl.textContent = `Upload failed: ${data.error}`;
        statusEl.className = "upload-err";
      }
    } catch (e) {
      statusEl.textContent = `Upload error: ${e}`;
      statusEl.className = "upload-err";
    }
    refreshSavedJobs();
  });
}

// ------------------------------------------------------------------ //
// Jobs saved on the tablet                                             //
// ------------------------------------------------------------------ //

async function refreshSavedJobs() {
  const listEl = document.getElementById("saved-jobs-list");
  const countEl = document.getElementById("saved-jobs-count");
  if (!listEl) return;
  let data;
  try {
    data = await (await fetch("/api/jobs")).json();
  } catch (e) {
    return;
  }
  const jobs = data.jobs || [];
  countEl.textContent = "(" + jobs.length + ")";
  listEl.replaceChildren();
  if (jobs.length === 0) {
    const p = document.createElement("p");
    p.className = "saved-jobs-note";
    p.textContent = "No jobs yet.";
    listEl.appendChild(p);
    return;
  }
  for (const j of jobs) {
    const row = document.createElement("div");
    row.className = "saved-job" + (j.name === data.current ? " current" : "");
    const name = document.createElement("div");
    name.className = "saved-job-name";
    name.textContent = j.name;
    const meta = document.createElement("small");
    const when = new Date(j.modified * 1000);
    meta.textContent = when.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
      + " \u00b7 " + (j.bytes >= 1048576 ? (j.bytes / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(j.bytes / 1024)) + " KB")
      + (j.name === data.current ? " \u00b7 loaded" : "");
    name.appendChild(meta);
    const load = document.createElement("button");
    load.className = "ctrl-btn";
    load.textContent = "Load";
    load.addEventListener("click", () => loadSavedJob(j.name));
    const del = document.createElement("button");
    del.className = "ctrl-btn saved-job-delete";
    del.textContent = "Delete";
    del.addEventListener("click", () => deleteSavedJob(j.name));
    row.append(name, load, del);
    listEl.appendChild(row);
  }
}

async function loadSavedJob(name) {
  const statusEl = document.getElementById("upload-status");
  statusEl.textContent = `Loading ${name}…`;
  statusEl.className = "";
  try {
    const resp = await fetch("/api/jobs/load", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
    });
    const data = await resp.json();
    if (data.success) {
      statusEl.textContent = `Loaded: ${data.filename}`;
      statusEl.className = "upload-ok";
    } else {
      statusEl.textContent = `Could not load: ${data.error}`;
      statusEl.className = "upload-err";
    }
  } catch (e) {
    statusEl.textContent = `Could not load: ${e}`;
    statusEl.className = "upload-err";
  }
  refreshSavedJobs();
}

async function deleteSavedJob(name) {
  if (!window.confirm(`Delete ${name} from this tablet? This can't be undone.`)) return;
  const statusEl = document.getElementById("upload-status");
  try {
    const resp = await fetch("/api/jobs/delete", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
    });
    const data = await resp.json();
    statusEl.textContent = data.success ? `Deleted ${name}.` : `Could not delete: ${data.error}`;
    statusEl.className = data.success ? "upload-ok" : "upload-err";
  } catch (e) {
    statusEl.textContent = `Could not delete: ${e}`;
    statusEl.className = "upload-err";
  }
  refreshSavedJobs();
}

function attachSavedJobs() {
  const box = document.getElementById("saved-jobs");
  if (!box) return;
  box.addEventListener("toggle", () => { if (box.open) refreshSavedJobs(); });
  refreshSavedJobs();
  // jobs sent from the computer or a phone show up without reloading the page
  setInterval(() => { if (!document.hidden) refreshSavedJobs(); }, 10000);
}

// ------------------------------------------------------------------ //
// QR codes: join the Wi-Fi, open this controller (2026-12-11)          //
// ------------------------------------------------------------------ //

function qrSvg(text) {
  /* global qrcode */
  if (typeof qrcode !== "function") return null;
  const q = qrcode(0, "M");
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 6, margin: 0, scalable: true });
}

let shareInfo = null;

async function openShare() {
  document.getElementById("share-box").hidden = false;
  try {
    shareInfo = await (await fetch("/api/share")).json();
  } catch (e) {
    shareInfo = { controller_urls: [], wifi: null };
  }
  renderShare();
}

function renderShare() {
  const info = shareInfo || { controller_urls: [] };
  // code 2: this controller (the tablet's own address; prefer the one this page came from)
  const pick = document.getElementById("share-url-pick");
  let urls = info.controller_urls || [];
  const here = location.hostname && !["localhost", "127.0.0.1"].includes(location.hostname)
    ? `${location.protocol}//${location.host}/` : null;
  if (here && !urls.includes(here)) urls = [here, ...urls];
  if (pick.options.length !== urls.length) {
    pick.replaceChildren(...urls.map((u) => { const o = document.createElement("option"); o.value = u; o.textContent = u; return o; }));
  }
  pick.hidden = urls.length < 2;
  const url = pick.value || urls[0];
  const urlBox = document.getElementById("share-url-qr");
  const svg = url && qrSvg(url);
  urlBox.className = "share-qr" + (svg ? "" : " empty");
  urlBox.innerHTML = svg || "This device's Wi-Fi address wasn't found. Is it on Wi-Fi or running its hotspot?";
  document.getElementById("share-url-text").textContent = url || "";
  // code 1: the Wi-Fi
  const w = info.wifi, wBox = document.getElementById("share-wifi-qr");
  const wsvg = w && qrSvg(w.qr);
  wBox.className = "share-qr" + (wsvg ? "" : " empty");
  wBox.innerHTML = wsvg || "Set the Wi-Fi name and password once (below) to show this code.";
  document.getElementById("share-wifi-text").textContent = w ? `Wi-Fi: ${w.ssid}` + (w.has_password ? "" : " (no password)") : "";
  document.getElementById("share-wifi-edit").textContent = w ? "Change Wi-Fi" : "Set Wi-Fi name and password";
}

function attachShare() {
  const box = document.getElementById("share-box");
  if (!box) return;
  document.getElementById("btn-share").addEventListener("click", openShare);
  document.getElementById("share-close").addEventListener("click", () => { box.hidden = true; });
  box.addEventListener("click", (e) => { if (e.target === box) box.hidden = true; });
  document.getElementById("share-url-pick").addEventListener("change", renderShare);
  document.getElementById("share-wifi-edit").addEventListener("click", () => {
    const f = document.getElementById("share-wifi-form");
    f.hidden = !f.hidden;
    if (!f.hidden && shareInfo && shareInfo.wifi) document.getElementById("share-ssid").value = shareInfo.wifi.ssid;
  });
  document.getElementById("share-wifi-save").addEventListener("click", async () => {
    const ssid = document.getElementById("share-ssid").value, pass = document.getElementById("share-pass");
    try {
      const r = await fetch("/api/share/wifi", { method: "POST", headers: { "Content-Type": "application/json" },
                                                  body: JSON.stringify({ ssid, password: pass.value }) });
      if (!r.ok) { showNotice((await r.json()).detail || "Couldn't save the Wi-Fi.", "warning"); return; }
    } catch (e) { showNotice(`Couldn't save the Wi-Fi: ${e}`, "warning"); return; }
    pass.value = "";
    document.getElementById("share-wifi-form").hidden = true;
    openShare();
  });
}

// ------------------------------------------------------------------ //
// Console                                                              //
// ------------------------------------------------------------------ //

const MAX_CONSOLE_LINES = 200;
let consoleLineCount = 0;

function appendConsoleLine(direction, line) {
  const log = document.getElementById("console-log");
  const div = document.createElement("div");
  const isOk = line === "ok";
  const isErr = line.startsWith("error:") || line.startsWith("ALARM:");
  div.className = "console-line " + direction
    + (isOk ? " ok" : "")
    + (isErr ? " err" : "");
  div.textContent = (direction === "tx" ? "> " : "< ") + line;
  log.appendChild(div);

  consoleLineCount++;
  while (consoleLineCount > MAX_CONSOLE_LINES) {
    log.removeChild(log.firstChild);
    consoleLineCount--;
  }

  log.scrollTop = log.scrollHeight;
}

function attachConsole() {
  const toggle = document.getElementById("console-toggle");
  const body   = document.getElementById("console-body");
  let open = false;

  toggle.addEventListener("click", () => {
    open = !open;
    body.style.display = open ? "block" : "none";
    toggle.textContent = "Advanced / Diagnostics / Console " + (open ? "▴" : "▾");
  });

  const input = document.getElementById("console-cmd");
  const sendBtn = document.getElementById("console-send-btn");

  const doSend = () => {
    const cmd = input.value.trim();
    if (!cmd) return;
    send({ type: "console_send", command: cmd });
    input.value = "";
  };

  sendBtn.addEventListener("click", doSend);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") doSend();
  });
}

// ------------------------------------------------------------------ //
// Init                                                                 //
// ------------------------------------------------------------------ //

document.addEventListener("DOMContentLoaded", () => {
  // Global release handlers (visibilitychange / blur / pagehide /
  // beforeunload) stop every held input immediately. Attach ONCE,
  // before any button handlers that depend on them.
  attachGlobalReleaseHandlers();

  // Attach jog buttons
  document.querySelectorAll(".jog-btn").forEach(attachJogButton);

  // Attach stop and reposition-confirm press-and-hold buttons
  attachStopButton();
  attachConfirmButton();
  attachSetupButtons();
  attachRestartButtons();
  attachFeatureControls();
  document.querySelectorAll(".z-btn").forEach(attachZButton);
  attachRemoteStopClear();
  attachStopFault();
  attachAutoZ();
  attachHardwarePanel();
  attachExitKiosk();
  attachView();
  attachPrinter();
  attachJogSpeedSlider();
  attachPrintSpeedSlider();
  attachZSpeedSlider();
  attachTouchScrollbar();

  // Attach other controls
  attachControls();

  // Attach file upload
  attachFileUpload();
  attachSavedJobs();
  attachShare();

  // Attach console
  attachConsole();

  // Start WebSocket
  connectWS();
});

// ---------------------------------------------------------------------------
// Long press = tap (Charlie, 2026-12-11). On the tablet, holding a button a
// little too long makes Android cancel the click (it starts a long-press /
// selection gesture instead), so the button lights up but nothing happens.
// For ordinary tap buttons, a press of any length that is released on the
// same button now counts as a tap. Hold-to-move / hold-to-confirm buttons
// (they mark themselves "pressing" / "holding" / "held" on pointerdown) are
// left alone.
(function longPressIsTap() {
  let down = null;
  document.addEventListener("pointerdown", (e) => {
    const b = e.target.closest && e.target.closest("button");
    down = null;
    if (!b || b.disabled) return;
    if (b.classList.contains("pressing") || b.classList.contains("holding") || b.classList.contains("held")) return;
    const d = { b, clicked: false };
    down = d;
    b.addEventListener("click", () => { d.clicked = true; }, { once: true, capture: true });
  });
  document.addEventListener("pointerup", (e) => {
    const d = down;
    down = null;
    if (!d) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || !d.b.contains(el) || d.b.disabled) return;
    // give the browser's own click a moment; fire one only if it never came
    setTimeout(() => { if (!d.clicked) d.b.click(); }, 80);
  });
  document.addEventListener("contextmenu", (e) => {
    if (e.target.closest && e.target.closest("button")) e.preventDefault();
  });
})();


// ---------------------------------------------------------------------------
// Alarm details: tap the Alarm badge to see what it is and clear it
// (Charlie, 2026-12-11).
let alarmBoxOpen = false;
function renderAlarm(s) {
  const box = document.getElementById("alarm-box");
  const a = s && s.alarm;
  if (!a) { box.hidden = true; alarmBoxOpen = false; return; }
  document.getElementById("alarm-line").textContent = a.line + (a.code != null ? "" : "");
  document.getElementById("alarm-detail").textContent = a.detail || "";
  const res = document.getElementById("alarm-result");
  res.textContent = a.unlock_note || "";
  res.hidden = !a.unlock_note;
  box.hidden = !alarmBoxOpen;
}
document.getElementById("grbl-state").addEventListener("click", () => {
  if (!(lastState && lastState.alarm)) return;
  alarmBoxOpen = !alarmBoxOpen;
  renderAlarm(lastState);
});
document.getElementById("alarm-close").addEventListener("click", () => { alarmBoxOpen = false; renderAlarm(lastState); });
document.getElementById("alarm-unlock").addEventListener("click", () => send({ type: "unlock" }));
document.getElementById("alarm-reset").addEventListener("click", () => send({ type: "controller_reset" }));

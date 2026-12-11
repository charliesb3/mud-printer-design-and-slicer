// ESP32 (FluidNC) panel: address, Find, Wi-Fi join, over-the-air updates.
// Shown only when the controller talks to FluidNC over Wi-Fi (tablet setup).
(function () {
  const $ = (id) => document.getElementById(id);
  const msg = (t, bad) => { const el = $("esp32-msg"); el.textContent = t || ""; el.style.color = bad ? "#c0392b" : ""; };

  async function call(path, body) {
    const r = await fetch(path, { method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = {};
    try { data = await r.json(); } catch (e) { /* empty */ }
    if (!r.ok) throw new Error(data.detail || r.statusText);
    return data;
  }

  async function refresh() {
    try {
      const s = await call("/api/esp32");
      $("esp32-panel").hidden = s.link !== "tcp";
      $("esp32-host").textContent = s.host;
      $("esp32-release").href = s.release;
      const st = (typeof lastState !== "undefined" && lastState) ? lastState : {};
      $("esp32-link").textContent = st.connected ? "connected" : "not connected";
      if (s.busy) msg(s.busy[0].toUpperCase() + s.busy.slice(1) + "…");
    } catch (e) { /* server restarting */ }
  }

  function wire(id, fn, confirmText) {
    $(id).addEventListener("click", async () => {
      if (confirmText && !window.confirm(confirmText)) return;
      $(id).disabled = true;
      try { msg((await fn()) || ""); } catch (e) { msg(e.message, true); }
      $(id).disabled = false;
      refresh();
    });
  }

  wire("esp32-find", async () => {
    msg("Searching this Wi-Fi for the ESP32 (up to 30 seconds)…");
    const r = await call("/api/esp32/find", {});
    if (r.found.length === 0) return "No ESP32 found on this Wi-Fi. Is it powered, and on the same network as this device?";
    if (r.found.length === 1) return "Found the ESP32 at " + r.found[0] + ".";
    return "Found more than one: " + r.found.join(", ") + ". Type the right one and press Use address.";
  });
  wire("esp32-host-save", async () => {
    const r = await call("/api/esp32/host", { host: $("esp32-host-input").value });
    return "Using " + r.host + ".";
  });
  wire("esp32-update-settings", async () => (await call("/api/esp32/update", { what: "settings" })).message,
       "Install the newest ESP32 settings from GitHub? The ESP32 restarts (about 10 seconds).");
  wire("esp32-update-firmware", async () => {
    msg("Downloading and sending the firmware (about a minute)…");
    return (await call("/api/esp32/update", { what: "firmware" })).message;
  }, "Install the newest ESP32 firmware from GitHub? The ESP32 restarts. Don't power it off during the update.");
  wire("esp32-wifi", async () => {
    const r = await call("/api/esp32/wifi", { ssid: $("esp32-ssid").value, password: $("esp32-pass").value });
    $("esp32-pass").value = "";
    return r.message;
  }, "Move the ESP32 onto this Wi-Fi network? It restarts.");

  // ---- machine size and limits
  function showLimits(r) {
    const l = r.live || {};
    if (r.error) { $("lim-live").textContent = r.error; return; }
    $("lim-live").textContent = (l.x_in == null) ? "—" :
      `X ${l.x_in} in, Y ${l.y_in} in; switches ${l.hard ? "on" : "OFF"}; size limit ${l.soft ? "on" : "off"}`;
    const src = r.saved || l;
    if (src.x_in != null && !$("lim-x").value) $("lim-x").value = src.x_in;
    if (src.y_in != null && !$("lim-y").value) $("lim-y").value = src.y_in;
    if (src.soft != null) $("lim-soft").checked = !!src.soft;
  }
  async function readLimits() {
    try { showLimits(await call("/api/esp32/limits")); } catch (e) { $("lim-live").textContent = e.message; }
  }
  function useCurrent(axis) {
    const st = (typeof lastState !== "undefined" && lastState) ? lastState : {};
    const v = st[axis + "_in"];
    if (typeof v !== "number") { msg("The machine position is not known yet.", true); return; }
    $("lim-" + axis).value = Math.abs(v).toFixed(2);
    msg(`${axis.toUpperCase()} travel set to ${Math.abs(v).toFixed(2)} in from the current position. ` +
        "This is only right if the machine was homed first. Press Save to keep it.");
  }
  $("lim-x-here").addEventListener("click", () => useCurrent("x"));
  $("lim-y-here").addEventListener("click", () => useCurrent("y"));
  wire("lim-read", async () => { await readLimits(); return ""; });
  wire("lim-save", async () => {
    const r = await call("/api/esp32/limits", { x_in: $("lim-x").value, y_in: $("lim-y").value,
      soft: $("lim-soft").checked });
    await readLimits();
    return r.message;
  });

  // ---- limit switches (off by default; Charlie turns them on)
  async function readSwitches() {
    try {
      const r = await call("/api/esp32/limit-switches");
      $("sw-state").textContent = r.on ? "ON (homes before every lift)" : "OFF (set the origin by hand)";
      switchesOn = !!(r.on || r.live);
      $("sw-diag").hidden = !switchesOn;
      $("sw-diag-note").hidden = !switchesOn;
      $("sw-live").textContent = r.error ? r.error : (r.live == null ? "—" : (r.live ? "switches on" : "switches off"));
    } catch (e) { $("sw-live").textContent = e.message; }
  }
  wire("sw-on", async () => { const r = await call("/api/esp32/limit-switches", { on: true }); await readSwitches(); return r.message; },
       "Turn the limit switches ON? Only do this once all three are wired and tested by hand.");
  wire("sw-off", async () => { const r = await call("/api/esp32/limit-switches", { on: false }); await readSwitches(); return r.message; },
       "Turn the limit switches OFF? The machine will not stop at the ends of the frame and cannot home.");
  let switchesOn = false;
  async function readSwitchStates() {
    if (!switchesOn || $("esp32-panel").hidden) return;
    try {
      const r = await call("/api/esp32/switch-states");
      const sw = r.switches;
      for (const k of ["x", "y1", "y2"]) {
        const el = $("sw-" + k);
        el.classList.remove("ok", "open", "unknown");
        if (!sw) { el.querySelector("span").textContent = "—"; continue; }
        if (r.merged_y && k !== "x") {
          // old firmware can't tell Y1 from Y2: don't pretend it can
          el.classList.add(sw[k] ? "open" : "ok", "unknown");
          el.querySelector("span").textContent = sw[k] ? "Y1 or Y2 OPEN" : "closed";
          continue;
        }
        el.classList.remove("unknown");
        el.classList.add(sw[k] ? "open" : "ok");
        el.querySelector("span").textContent = sw[k] ? "OPEN" : "closed";
      }
      $("sw-diag-note").classList.toggle("sw-diag-warn", !!(r.merged_y || r.mismatch));
      $("sw-diag-note").textContent = r.error ? r.error :
        (r.mismatch ? "WARNING: " + r.mismatch + " " : "") +
        (r.guard ? r.guard + " " : "") +
        (r.merged_y ? "The ESP32 still has old firmware, so Y1 and Y2 can't be told apart. Tap Update ESP32 firmware (not settings) above to see each Y switch on its own. " : "") +
        (r.source === "controller" ? "Older ESP32 firmware: this is the controller's view, not a direct pin reading. Install the newest firmware. " : "") +
        "Green = closed (ready). Red = open: pressed, or a broken wire or loose connection. Display only; the ESP32 does the stopping.";
    } catch (e) { /* ignore */ }
  }
  setInterval(readSwitchStates, 300);   // display only; the ESP32 itself checks the pins every few ms

  async function readPhone() {
    try {
      const r = await call("/api/phone-remote");
      $("phone-url").textContent = r.urls.length ? r.urls.join("  or  ") : "Not on a Wi-Fi network.";
    } catch (e) { /* ignore */ }
  }

  refresh();
  setTimeout(readSwitches, 1200);
  setTimeout(readPhone, 1000);
  setInterval(readPhone, 30000);
  setTimeout(readLimits, 1500);
  setInterval(refresh, 3000);
})();

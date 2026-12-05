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

  refresh();
  setInterval(refresh, 3000);
})();

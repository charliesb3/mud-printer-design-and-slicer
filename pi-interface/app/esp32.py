"""
ESP32 (FluidNC) management from the controller's own page: where the ESP32
is, joining it to the shop Wi-Fi, and updating it over Wi-Fi.

Only used when CONTROLLER_LINK=tcp (the tablet setup). Everything here needs
a person to press a button on the page, and every action that restarts the
ESP32 is refused while a job is running or the machine is moving.

Updates come from the repository's fixed pre-release `esp32-firmware-latest`
(built by .github/workflows/esp32-firmware.yml):
  settings -> config.yaml uploaded to the ESP32's flash (/files), then $Bye
  firmware -> firmware.bin uploaded to /updatefw (FluidNC's OTA), it reboots
The Wi-Fi password is sent straight to the ESP32 and never stored here.
"""
from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import re
import socket
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Request

from . import config

log = logging.getLogger(__name__)

router = APIRouter()

RELEASE = "https://github.com/charliesb3/mud-printer-design-and-slicer/releases/download/esp32-firmware-latest/"
HOST_FILE = Path("esp32.json")          # relative to the data dir (cwd), like the other settings

_communicator = None
_state = None
_job_active = lambda: False             # noqa: E731
_busy: Optional[str] = None             # what is running now (one action at a time)
_last: dict = {}


def init(communicator, state, job_active) -> None:
    global _communicator, _state, _job_active
    _communicator, _state, _job_active = communicator, state, job_active
    try:
        saved = json.loads(HOST_FILE.read_text()).get("host")
        if saved:
            config.FLUIDNC_HOST = saved
    except (OSError, ValueError):
        pass


def _read_saved() -> dict:
    try:
        d = json.loads(HOST_FILE.read_text())
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_saved(**changes) -> None:
    d = _read_saved()
    d.update(changes, version=1)
    HOST_FILE.write_text(json.dumps(d))


def _save_host(host: str) -> None:
    config.FLUIDNC_HOST = host
    _write_saved(host=host)


# --------------------------------------------------------------------- travel + limits
MM_PER_IN = 25.4
# FluidNC runtime settings ($/path=value): change the running machine at once;
# $CD=config.yaml then writes the whole running config back to the ESP32's
# flash so it survives a restart.
_TRAVEL = {"x": "/axes/x/max_travel_mm", "y": "/axes/y/max_travel_mm"}
_SOFT = {"x": "/axes/x/soft_limits", "y": "/axes/y/soft_limits"}
_HARD = ["/axes/x/motor0/hard_limits", "/axes/y/motor0/hard_limits", "/axes/y/motor1/hard_limits"]


_CHECK = "/start/check_limits"


def limit_switches_on() -> bool:
    """Charlie, 2026-12-11: limit switches are a tablet setting, OFF until he
    turns them on. Off = no hard limits, no homing (origin set by hand)."""
    return bool(_read_saved().get("switches", False))


def _switch_commands(on: bool) -> list[str]:
    b = "true" if on else "false"
    return [f"${p}={b}" for p in _HARD]


def _limits_from_body(body: dict) -> dict:
    out = {}
    for axis in ("x", "y"):
        try:
            v = float(body.get(f"{axis}_in"))
        except (TypeError, ValueError):
            raise HTTPException(400, f"Enter the {axis.upper()} travel in inches.")
        if not (1.0 <= v <= 1000.0):
            raise HTTPException(400, f"{axis.upper()} travel must be between 1 and 1000 inches.")
        out[f"{axis}_in"] = round(v, 3)
    out["soft"] = bool(body.get("soft"))
    out["hard"] = limit_switches_on()          # set only by the limit-switch toggle
    return out


def _limit_commands(lim: dict) -> list[str]:
    b = lambda v: "true" if v else "false"   # noqa: E731
    cmds = [f"${_TRAVEL[a]}={lim[a + '_in'] * MM_PER_IN:.3f}" for a in ("x", "y")]
    cmds += [f"${_SOFT[a]}={b(lim['soft'])}" for a in ("x", "y")]
    cmds += [f"${p}={b(lim['hard'])}" for p in _HARD]
    return cmds


def patch_config(text: str, lim: dict) -> str:
    """config.yaml with the tablet's travel and limit choices written in (so an
    "Update ESP32" from GitHub keeps them)."""
    b = "true" if lim["soft"] else "false"
    h = "true" if lim["hard"] else "false"
    axis = None
    out = []
    for line in text.splitlines(keepends=True):
        m = re.match(r"^  ([a-z]):\s*(#.*)?$", line)
        if m:
            axis = m.group(1)
        elif re.match(r"^\S", line):
            axis = None
        if axis in ("x", "y"):
            nl = "\n" if line.endswith("\n") else ""
            m = re.match(r"^(\s+)max_travel_mm:", line)
            if m:
                line = f"{m.group(1)}max_travel_mm: {lim[axis + '_in'] * MM_PER_IN:.3f}   # set from the tablet{nl}"
            m = re.match(r"^(\s+)soft_limits:", line)
            if m:
                line = f"{m.group(1)}soft_limits: {b}   # set from the tablet{nl}"
            m = re.match(r"^(\s+)hard_limits:", line)
            if m:
                line = f"{m.group(1)}hard_limits: {h}   # set from the tablet{nl}"
        out.append(line)
    return "".join(out)


def patch_switches(text: str, on: bool) -> str:
    """config.yaml with the tablet's limit-switch choice (hard limits and the
    power-on switch check) written in."""
    v = "true" if on else "false"
    text = re.sub(r"(?m)^(\s+)hard_limits:.*$", lambda m: f"{m.group(1)}hard_limits: {v}   # set from the tablet", text)
    # The power-on switch check stays OFF even with switches on (2026-12-11:
    # it raised an alarm at every power-up); the tablet checks the switches
    # itself before homing.
    return re.sub(r"(?m)^(\s+)check_limits:.*$", lambda m: f"{m.group(1)}check_limits: false   # tablet checks before homing", text)


def _read_setting(path: str) -> Optional[str]:
    reply = _command("$" + path)
    m = re.search(re.escape(path) + r"\s*[=:]\s*([^\s]+)", reply)
    return m.group(1) if m else None


async def _drop_link() -> None:
    """Close the current link; the connection loop reconnects to config.FLUIDNC_HOST."""
    if _communicator is not None:
        try:
            await _communicator.stop()
        except Exception as exc:          # pragma: no cover - best effort
            log.warning("closing the link: %s", exc)


def _refuse_if_busy(what: str) -> None:
    if _busy:
        raise HTTPException(409, f"Busy: {_busy}. Wait for it to finish.")
    if _job_active():
        raise HTTPException(409, f"A job is running. Stop it before you {what}.")
    gs = (getattr(_state, "grbl_state", "") or "").split(":")[0]
    if gs in ("Run", "Jog", "Home", "Hold"):
        raise HTTPException(409, f"The machine is {gs}. Wait until it is Idle, then {what}.")


# --------------------------------------------------------------------- HTTP to the ESP32
def _esp_url(path: str, host: Optional[str] = None) -> str:
    return f"http://{host or config.FLUIDNC_HOST}{path}"


def _command(cmd: str, host: Optional[str] = None, timeout: float = 5.0) -> str:
    url = _esp_url("/command?plain=" + urllib.parse.quote(cmd, safe=""), host)
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def _upload(path: str, field_filename: str, data: bytes, timeout: float = 120.0) -> str:
    boundary = uuid.uuid4().hex
    size_key = field_filename + "S"         # FluidNC reads the size from "<filename>S"
    head = (f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="myfile[]"; filename="{field_filename}"\r\n'
            f"Content-Type: application/octet-stream\r\n\r\n").encode()
    body = head + data + f"\r\n--{boundary}--\r\n".encode()
    q = "?" + urllib.parse.urlencode({"path": "/", size_key: len(data)})
    req = urllib.request.Request(_esp_url(path + q), data=body, method="POST",
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def _download(name: str) -> bytes:
    with urllib.request.urlopen(RELEASE + name, timeout=60) as r:
        return r.read()


def _is_fluidnc(host: str) -> bool:
    try:
        return "FluidNC" in _command("$I", host=host, timeout=1.5)
    except Exception:
        return False


def _local_ipv4() -> list[str]:
    """Every private IPv4 address of this device, on every interface.

    On the tablet that includes the Samsung's own hotspot (its default route
    is 4G then, so the "connect a UDP socket" trick alone would miss it); on
    Android, Chaquopy lets Python read Java's interface list.
    """
    ips: set[str] = set()
    try:                                       # Android (Chaquopy)
        from java.net import NetworkInterface, Inet4Address   # type: ignore
        for nif in NetworkInterface.getNetworkInterfaces() or []:
            if not nif.isUp() or nif.isLoopback():
                continue
            for a in nif.getInetAddresses() or []:
                if isinstance(a, Inet4Address):
                    ips.add(str(a.getHostAddress()))
    except Exception:
        pass
    for probe in ("10.255.255.255", "192.168.255.255", "172.31.255.255"):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect((probe, 1))              # picks a route; no packet is sent
            ips.add(s.getsockname()[0])
        except OSError:
            pass
        finally:
            s.close()
    return sorted(ip for ip in ips if ipaddress.ip_address(ip).is_private and not ip.startswith("127."))


def _subnet_hosts() -> list[str]:
    mine = _local_ipv4()
    hosts: list[str] = []
    for net in {ipaddress.ip_network(ip + "/24", strict=False) for ip in mine}:
        hosts += [str(h) for h in net.hosts() if str(h) not in mine]
    return hosts


async def _port_open(host: str, port: int = 80, timeout: float = 0.6) -> bool:
    try:
        _, w = await asyncio.wait_for(asyncio.open_connection(host, port), timeout)
        w.close()
        return True
    except Exception:
        return False


# --------------------------------------------------------------------- routes
@router.get("/api/esp32")
async def esp32_status():
    return {"host": config.FLUIDNC_HOST, "link": config.CONTROLLER_LINK, "busy": _busy, "last": _last,
            "release": RELEASE.rsplit("/download/", 1)[0] + "/tag/esp32-firmware-latest"}


@router.post("/api/esp32/host")
async def esp32_set_host(request: Request):
    host = str((await request.json()).get("host", "")).strip()
    if not host:
        raise HTTPException(400, "Enter an address.")
    _refuse_if_busy("change the ESP32 address")
    _save_host(host)
    await _drop_link()
    return {"host": host}


@router.post("/api/esp32/find")
async def esp32_find():
    """Look for FluidNC on this Wi-Fi (the tablet's /24 network)."""
    global _busy
    _refuse_if_busy("search for the ESP32")
    _busy = "searching for the ESP32"
    try:
        if await asyncio.to_thread(_is_fluidnc, "192.168.0.1"):
            found = ["192.168.0.1"]
        else:
            hosts = _subnet_hosts()
            sem = asyncio.Semaphore(64)

            async def probe(h):
                async with sem:
                    return h if await _port_open(h) else None
            open_hosts = [h for h in await asyncio.gather(*(probe(h) for h in hosts)) if h]
            checks = await asyncio.gather(*(asyncio.to_thread(_is_fluidnc, h) for h in open_hosts))
            found = [h for h, ok in zip(open_hosts, checks) if ok]
        if len(found) == 1 and found[0] != config.FLUIDNC_HOST:
            _save_host(found[0])
            await _drop_link()
        return {"found": found, "host": config.FLUIDNC_HOST}
    finally:
        _busy = None


@router.post("/api/esp32/wifi")
async def esp32_join_wifi(request: Request):
    """Put the ESP32 on a shared Wi-Fi (falls back to its own FluidNC network if that fails)."""
    global _busy, _last
    body = await request.json()
    ssid, password = str(body.get("ssid", "")).strip(), str(body.get("password", ""))
    if not ssid:
        raise HTTPException(400, "Enter the Wi-Fi name.")
    _refuse_if_busy("change the ESP32's Wi-Fi")
    _busy = "joining the ESP32 to " + ssid
    try:
        for cmd in (f"$Sta/SSID={ssid}", f"$Sta/Password={password}", "$Sta/IPMode=DHCP", "$WiFi/Mode=STA>AP"):
            await asyncio.to_thread(_command, cmd)
        try:
            await asyncio.to_thread(_command, "$Bye", None, 2.0)
        except Exception:
            pass                               # it restarts before answering
        _last = {"action": "wifi", "ok": True,
                 "message": f"The ESP32 is restarting onto '{ssid}'. Put this tablet on '{ssid}' too, "
                            f"then press Find ESP32. If it can't join, it comes back as its own "
                            f"'FluidNC' network."}
        await _drop_link()
        return _last
    except Exception as exc:
        _last = {"action": "wifi", "ok": False, "message": f"Could not reach the ESP32: {exc}"}
        raise HTTPException(502, _last["message"])
    finally:
        _busy = None


def _settings_for_upload(data: bytes) -> bytes:
    """The published config.yaml with the tablet's travel, limits and switch choice written in."""
    lim = _read_saved().get("limits")
    text = data.decode("utf-8")
    if lim:                         # keep the travel and limits set on the tablet
        text = patch_config(text, dict(lim, hard=limit_switches_on()))
    text = patch_switches(text, limit_switches_on())
    return text.encode("utf-8")


@router.post("/api/esp32/update")
async def esp32_update(request: Request):
    """Install the newest ESP32 build from GitHub over Wi-Fi.

    what = "all" (the one Update ESP32 button): settings (config.yaml) and firmware
    together, so they can't drift apart; the firmware install restarts it once.
    "settings" / "firmware" alone are kept for the API."""
    global _busy, _last
    what = str((await request.json()).get("what", "all"))
    if what not in ("all", "settings", "firmware"):
        raise HTTPException(400, "what must be all, settings or firmware")
    _refuse_if_busy("update the ESP32")
    _busy = "updating the ESP32" if what == "all" else f"updating the ESP32 {what}"
    try:
        try:
            cfg = await asyncio.to_thread(_download, "config.yaml") if what in ("all", "settings") else None
            fw = await asyncio.to_thread(_download, "firmware.bin") if what in ("all", "firmware") else None
        except Exception as exc:
            raise HTTPException(502, f"Could not download the update (is this device on the internet?): {exc}")
        try:
            if cfg is not None:
                cfg = _settings_for_upload(cfg)
                await asyncio.to_thread(_upload, "/files", "/config.yaml", cfg)
            if fw is not None:
                try:
                    await asyncio.to_thread(_upload, "/updatefw", "firmware.bin", fw, 300.0)
                except Exception as exc:
                    if cfg is not None:   # settings are in; restart so they take effect anyway
                        try:
                            await asyncio.to_thread(_command, "$Bye", None, 2.0)
                        except Exception:
                            pass
                        await _drop_link()
                        raise HTTPException(502, f"The settings were installed, but the firmware didn't go: {exc}. "
                                                 f"Tap Update ESP32 again.")
                    raise
            else:
                try:
                    await asyncio.to_thread(_command, "$Bye", None, 2.0)
                except Exception:
                    pass
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(502, f"Could not send the update to the ESP32 at {config.FLUIDNC_HOST}: {exc}")
        size = len(cfg or b"") + len(fw or b"")
        label = {"all": "firmware and settings", "settings": "settings", "firmware": "firmware"}[what]
        _last = {"action": what, "ok": True, "bytes": size,
                 "message": f"ESP32 {label} updated (your limit switch and size choices kept). It is restarting; "
                            f"the link comes back in about 10 seconds."}
        await _drop_link()
        return _last
    except HTTPException as exc:
        _last = {"action": what, "ok": False, "message": exc.detail}
        raise
    finally:
        _busy = None


@router.get("/api/phone-remote")
async def phone_remote(request: Request):
    """Addresses a phone on the same Wi-Fi can open to use as a remote."""
    port = request.url.port or 8000
    ips = await asyncio.to_thread(_local_ipv4)
    return {"urls": [f"http://{ip}:{port}/remote.html" for ip in ips]}


# ------------------------------------------------------------------ share (QR codes)
# Charlie, 2026-12-11: a QR button in the top bar. Code 1 joins the Wi-Fi,
# code 2 opens this controller. The Wi-Fi name and password are typed once on
# the tablet and kept only in its data dir (share.json): never in git or logs.
SHARE_FILE = Path("share.json")


def _read_share() -> dict:
    try:
        d = json.loads(SHARE_FILE.read_text())
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def _wifi_qr_text(ssid: str, password: str) -> str:
    """The standard Wi-Fi QR payload (phones offer "Join network")."""
    esc = lambda v: re.sub(r'([\\;,:"])', r"\\\1", v)
    if password:
        return f"WIFI:T:WPA;S:{esc(ssid)};P:{esc(password)};;"
    return f"WIFI:T:nopass;S:{esc(ssid)};;"


@router.get("/api/share")
async def share_info(request: Request):
    port = request.url.port or 8000
    ips = await asyncio.to_thread(_local_ipv4)
    w = _read_share().get("wifi") or {}
    wifi = None
    if w.get("ssid"):
        wifi = {"ssid": w["ssid"], "has_password": bool(w.get("password")),
                "qr": _wifi_qr_text(w["ssid"], w.get("password", ""))}
    return {"controller_urls": [f"http://{ip}:{port}/" for ip in ips],
            "remote_urls": [f"http://{ip}:{port}/remote.html" for ip in ips],
            "wifi": wifi}


@router.post("/api/share/wifi")
async def share_set_wifi(request: Request):
    body = await request.json()
    ssid = str(body.get("ssid", "")).strip()
    password = str(body.get("password", ""))
    if len(ssid) > 32 or len(password) > 63:
        raise HTTPException(400, "Wi-Fi names are at most 32 characters and passwords at most 63.")
    d = _read_share()
    if ssid:
        d["wifi"] = {"ssid": ssid, "password": password}
    else:
        d.pop("wifi", None)                     # empty name = forget it
    SHARE_FILE.write_text(json.dumps(d))
    try:
        SHARE_FILE.chmod(0o600)
    except Exception:
        pass
    return {"ok": True, "saved": bool(ssid)}


@router.get("/api/esp32/limit-switches")
async def esp32_get_switches():
    """The tablet's switch setting, and what the ESP32 is actually using."""
    live = None
    error = None
    try:
        v = await asyncio.to_thread(_read_setting, _HARD[0])
        live = None if v is None else v.lower() == "true"
    except Exception as exc:
        error = f"Could not read the ESP32 at {config.FLUIDNC_HOST}: {exc}"
    return {"on": limit_switches_on(), "live": live, "error": error}


def _parse_switch_states(reply: str) -> Optional[dict]:
    m = re.search(r"MUDLIM:X=([01])\|Y1=([01])\|Y2=([01])", reply)
    if not m:
        return None
    return {"x": m.group(1) == "1", "y1": m.group(2) == "1", "y2": m.group(3) == "1"}


def _parse_controller_view(reply: str) -> Optional[dict]:
    """Firmware from 2026-12-11 (2nd build) adds what FluidNC itself believes
    (CX/CY1/CY2) next to the live pin levels (X/Y1/Y2)."""
    m = re.search(r"CX=([01])\|CY1=([01])\|CY2=([01])", reply)
    if not m:
        return None
    return {"x": m.group(1) == "1", "y1": m.group(2) == "1", "y2": m.group(3) == "1"}


_NAMES = {"x": "X", "y1": "Y1", "y2": "Y2"}


@router.get("/api/esp32/switch-states")
async def esp32_switch_states():
    """Live reading of each limit switch (True = open: pressed, or a broken
    wire). Display only (Charlie, 2026-12-11); the ESP32 does the stopping."""
    try:
        reply = await asyncio.to_thread(_command, "$Mud/Limits", None, 2.0)
    except Exception as exc:
        if "503" not in str(exc):
            return {"switches": None, "error": f"Could not read the ESP32: {exc}"}
        # 503 "Try again when not moving": firmware older than 2026-12-11 refuses
        # reads during motion. Show the status report's switches (Y1/Y2 merged) instead of blanks.
        reply = ""
    st = _parse_switch_states(reply)
    if st is not None:
        ctl = _parse_controller_view(reply)
        out = {"switches": st, "source": "pins" if ctl is not None else "controller", "error": None}
        if ctl is not None:
            out["controller"] = ctl
            g = re.search(r"\|G=(\d+)/(\d+)(?:/(\d+)/(\d+))?", reply)
            if g:
                reg, rst, rsy, gl = (int(x or 0) for x in g.groups())
                parts = []
                if reg or rst:
                    parts.append(f"caught {reg} switch(es) the controller missed during homing and stopped the "
                                 f"machine {rst} time(s)")
                if rsy:
                    parts.append(f"fixed a stale switch reading {rsy} time(s)")
                if gl:
                    by = re.search(r"\|GL=(\d+),(\d+),(\d+)", reply)
                    where = (f" (X {by.group(1)}, Y1 {by.group(2)}, Y2 {by.group(3)})" if by else "")
                    parts.append(f"saw {gl} switch glitch(es) shorter than 5 ms{where}: electrical noise on the "
                                 "switch wires (fix: 0.1 µF capacitor and 2.2 kΩ pull-up to 3V3 on each switch pin)")
                if parts:
                    out["guard"] = "Safety guard, since the ESP32 started: " + "; ".join(parts) + "."
            bad = [_NAMES[k] for k in st if st[k] != ctl[k]]
            if bad:
                out["mismatch"] = (f"The controller's own view of {', '.join(bad)} disagrees with the pin: "
                                   "it may not stop on that switch. Restart the ESP32 before homing.")
        return out
    # older firmware: only FluidNC's Pn field, which merges Y1 and Y2
    from .api import http as http_module
    pins = getattr(http_module._state, "pins", "") or ""
    out = {"switches": {"x": "X" in pins, "y1": "Y" in pins, "y2": "Y" in pins}, "merged_y": True,
           "source": "status", "error": None}
    if reply == "":
        out["moving_fallback"] = True
    return out


@router.post("/api/esp32/limit-switches")
async def esp32_set_switches(request: Request):
    """Turn the limit switches on or off on the ESP32 (saved in its flash).
    On: hard limits, and Home & square before every lift. Off: no hard limits,
    no homing; the origin is set by hand."""
    global _busy, _last
    on = bool((await request.json()).get("on"))
    _refuse_if_busy("turn the limit switches " + ("on" if on else "off"))
    _busy = "turning the limit switches " + ("on" if on else "off")
    try:
        try:
            for cmd in _switch_commands(on):
                reply = await asyncio.to_thread(_command, cmd)
                if "error" in reply.lower():
                    raise HTTPException(502, f"The ESP32 refused {cmd}: {reply.strip()}")
            try:                                    # best effort: no switch check at power-on when off
                await asyncio.to_thread(_command, f"${_CHECK}=false")   # never alarm at power-on
            except Exception:
                pass
            await asyncio.to_thread(_command, "$CD=config.yaml", None, 10.0)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(502, f"Could not reach the ESP32 at {config.FLUIDNC_HOST}: {exc}")
        saved = _read_saved()
        lim = saved.get("limits")
        if lim:
            lim["hard"] = on
            _write_saved(switches=on, limits=lim)
        else:
            _write_saved(switches=on)
        _last = {"action": "switches", "ok": True, "on": on,
                 "message": ("Limit switches ON. The machine homes and squares before every lift."
                             if on else
                             "Limit switches OFF. No homing: jog to where the job should start and hold Start point here.")}
        return _last
    finally:
        _busy = None


@router.get("/api/esp32/limits")
async def esp32_get_limits():
    """What the ESP32 is using now (read back from it), plus what the tablet saved."""
    saved = _read_saved().get("limits")
    live: dict = {}
    try:
        for a in ("x", "y"):
            v = await asyncio.to_thread(_read_setting, _TRAVEL[a])
            live[f"{a}_in"] = round(float(v) / MM_PER_IN, 3) if v is not None else None
        soft = await asyncio.to_thread(_read_setting, _SOFT["x"])
        hard = await asyncio.to_thread(_read_setting, _HARD[0])
        live["soft"] = None if soft is None else soft.lower() == "true"
        live["hard"] = None if hard is None else hard.lower() == "true"
        error = None
    except Exception as exc:
        live, error = {}, f"Could not read the ESP32 at {config.FLUIDNC_HOST}: {exc}"
    return {"live": live, "saved": saved, "error": error}


@router.post("/api/esp32/limits")
async def esp32_set_limits(request: Request):
    """Set X/Y travel and hard/soft limits on the ESP32, save them in its flash,
    and use the same size for the job pre-check (the printer profile)."""
    global _busy, _last
    lim = _limits_from_body(await request.json())
    _refuse_if_busy("change the machine size or limits")
    _busy = "setting the machine size and limits"
    try:
        try:
            for cmd in _limit_commands(lim):
                reply = await asyncio.to_thread(_command, cmd)
                if "error" in reply.lower():
                    raise HTTPException(502, f"The ESP32 refused {cmd}: {reply.strip()}")
            await asyncio.to_thread(_command, "$CD=config.yaml", None, 10.0)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(502, f"Could not reach the ESP32 at {config.FLUIDNC_HOST}: {exc}")
        _write_saved(limits=lim)
        note = ""
        try:                                    # same size for the job pre-check
            from .api import http as http_module
            from . import machine_profile as mp
            st = http_module._state
            if st is not None:
                prof = dict(st.machine_profile or mp.default_profile())
                prof.update(x_extent=lim["x_in"], y_extent=lim["y_in"])
                refusal = http_module._set_machine_profile(prof)
                if refusal:
                    note = f" The printer profile was not updated: {refusal}"
        except Exception as exc:                # pragma: no cover - best effort
            note = f" The printer profile was not updated: {exc}"
        _last = {"action": "limits", "ok": True, "limits": lim,
                 "message": (f"Saved on the ESP32: X {lim['x_in']:g} in, Y {lim['y_in']:g} in; "
                             f"size limit {'on' if lim['soft'] else 'off'}.") + note}
        return _last
    except HTTPException as exc:
        _last = {"action": "limits", "ok": False, "message": exc.detail}
        raise
    finally:
        _busy = None

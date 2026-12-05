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


def _save_host(host: str) -> None:
    config.FLUIDNC_HOST = host
    HOST_FILE.write_text(json.dumps({"version": 1, "host": host}))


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


@router.post("/api/esp32/update")
async def esp32_update(request: Request):
    """Install the newest settings (config.yaml) or firmware from GitHub over Wi-Fi."""
    global _busy, _last
    what = str((await request.json()).get("what", "settings"))
    if what not in ("settings", "firmware"):
        raise HTTPException(400, "what must be settings or firmware")
    _refuse_if_busy("update the ESP32")
    _busy = f"updating the ESP32 {what}"
    try:
        try:
            data = await asyncio.to_thread(_download, "config.yaml" if what == "settings" else "firmware.bin")
        except Exception as exc:
            raise HTTPException(502, f"Could not download the update (is this device on the internet?): {exc}")
        try:
            if what == "settings":
                await asyncio.to_thread(_upload, "/files", "/config.yaml", data)
                try:
                    await asyncio.to_thread(_command, "$Bye", None, 2.0)
                except Exception:
                    pass
            else:
                await asyncio.to_thread(_upload, "/updatefw", "firmware.bin", data, 300.0)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(502, f"Could not send the update to the ESP32 at {config.FLUIDNC_HOST}: {exc}")
        _last = {"action": what, "ok": True, "bytes": len(data),
                 "message": f"ESP32 {what} updated ({len(data):,} bytes). It is restarting; "
                            f"the link comes back in about 10 seconds."}
        await _drop_link()
        return _last
    except HTTPException as exc:
        _last = {"action": what, "ok": False, "message": exc.detail}
        raise
    finally:
        _busy = None

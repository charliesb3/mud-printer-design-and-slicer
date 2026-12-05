"""
Runs the mud printer controller (pi-interface/app) inside the Android app.

Same code and same web UI as the Pi; only the link changes: FluidNC on the
ESP32 over Wi-Fi instead of GRBL over USB, and Z through the ESP32.
Anyone on the same Wi-Fi (the Mac, a laptop) opens http://<tablet-ip>:8000
and sees the same live state, because every screen is a client of this one
server.
"""
import logging
import os


def run(data_dir: str, fluidnc_host: str, port: int = 8000) -> None:
    os.makedirs(data_dir, exist_ok=True)
    os.chdir(data_dir)                       # settings, Z calibration, jobs live here
    os.environ.setdefault("CONTROLLER_LINK", "tcp")
    os.environ.setdefault("HARDWARE_BACKEND", "fluidnc")
    os.environ["FLUIDNC_HOST"] = fluidnc_host
    os.environ.setdefault("JOBS_DIR", os.path.join(data_dir, "jobs"))
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

    import uvicorn
    from app.main import app

    uvicorn.run(app, host="0.0.0.0", port=port, http="h11", ws="wsproto", loop="asyncio",
                log_level="info", access_log=False)


def local_ips() -> str:
    """The tablet's Wi-Fi address(es), for 'open this on your Mac'."""
    import socket
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))     # no packet is sent
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    return ", ".join(sorted(ips))

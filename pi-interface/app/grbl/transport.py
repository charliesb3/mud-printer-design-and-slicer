"""
Serial transport abstraction for GRBL communication.

GRBLTransport defines the interface. SerialTransport is the production
implementation using pyserial. Tests use a MockTransport defined in
tests/mock_transport.py.
"""
from __future__ import annotations

import asyncio
import threading
from abc import ABC, abstractmethod

try:
    import serial
    import serial.serialutil
    _SERIAL_AVAILABLE = True
except ImportError:
    _SERIAL_AVAILABLE = False


class GRBLTransport(ABC):
    """Interface for all GRBL serial transports."""

    @abstractmethod
    async def read_line(self) -> str | None:
        """
        Read one complete line from GRBL.
        Blocks until a line is available.
        Returns None to signal that the connection has been lost.
        """

    @abstractmethod
    async def write_line(self, line: str) -> None:
        """Write a G-code or $ command. A newline is appended automatically."""

    @abstractmethod
    async def write_raw(self, data: bytes) -> None:
        """Write raw bytes immediately (used for GRBL real-time commands)."""

    @abstractmethod
    def is_open(self) -> bool:
        """True if the transport is currently connected and open."""

    @abstractmethod
    async def close(self) -> None:
        """Close the transport cleanly."""


class SerialTransport(GRBLTransport):
    """
    Production serial transport using pyserial.

    Serial reads run in a dedicated background thread and are forwarded into
    an asyncio Queue via call_soon_threadsafe so the application's event loop
    never blocks. Writes use asyncio.to_thread for the same reason.
    """

    def __init__(self, port: str, baud_rate: int) -> None:
        if not _SERIAL_AVAILABLE:
            raise RuntimeError("pyserial is not installed")
        self._port = port
        self._baud_rate = baud_rate
        self._serial: serial.Serial | None = None
        self._read_queue: asyncio.Queue[str | None] = asyncio.Queue()
        self._running = False
        self._reader_thread: threading.Thread | None = None
        # Serial byte-stream serialization lock.
        # asyncio.to_thread() dispatches to the default ThreadPoolExecutor
        # which has multiple worker threads, so concurrent write_line /
        # write_raw calls can run on different threads simultaneously.
        # pyserial's Serial.write() does NOT serialize access to the port,
        # so without this lock the kernel can interleave bytes from the
        # two writes. GRBL reads real-time bytes (?, !, ~, 0x85, 0x18, …)
        # mid-line and processes them immediately, so an interleaved
        # 0x85 inside a $J= line would cancel the current jog AND then the
        # rest of the $J= would be parsed as a new jog — producing the
        # "second burst" after release observed on hardware.
        self._write_lock: threading.Lock = threading.Lock()

    async def connect(self) -> None:
        """Open the serial port and start the background reader thread."""
        loop = asyncio.get_running_loop()
        self._serial = serial.Serial(
            self._port,
            self._baud_rate,
            timeout=1,
            write_timeout=2,
        )
        self._running = True
        self._reader_thread = threading.Thread(
            target=self._reader_loop,
            args=(loop,),
            daemon=True,
            name="grbl-serial-reader",
        )
        self._reader_thread.start()

    def _reader_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        """Background thread: read lines from serial and put them on the asyncio queue."""
        assert self._serial is not None
        while self._running:
            try:
                raw = self._serial.readline()
            except Exception:
                # Serial port lost — signal disconnection with sentinel
                self._running = False
                loop.call_soon_threadsafe(self._read_queue.put_nowait, None)
                return

            if raw:
                line = raw.decode("utf-8", errors="replace").strip()
                if line:
                    loop.call_soon_threadsafe(self._read_queue.put_nowait, line)

        loop.call_soon_threadsafe(self._read_queue.put_nowait, None)

    async def read_line(self) -> str | None:
        return await self._read_queue.get()

    async def write_line(self, line: str) -> None:
        assert self._serial is not None
        data = (line.strip() + "\n").encode("ascii", errors="replace")
        await asyncio.to_thread(self._locked_write, data)

    async def write_raw(self, data: bytes) -> None:
        assert self._serial is not None
        await asyncio.to_thread(self._locked_write, data)

    def _locked_write(self, data: bytes) -> None:
        """Atomic serial write — see self._write_lock docstring."""
        assert self._serial is not None
        with self._write_lock:
            self._serial.write(data)

    def is_open(self) -> bool:
        return self._running and self._serial is not None and self._serial.is_open

    async def close(self) -> None:
        self._running = False
        if self._serial and self._serial.is_open:
            try:
                self._serial.close()
            except Exception:
                pass


class TCPTransport(GRBLTransport):
    """
    FluidNC over Wi-Fi: its Telnet data port (default 23) is a plain TCP line
    stream that speaks the same GRBL protocol as the Uno's serial port (ok /
    error:N / <status> / ALARM:N / [MSG:...], real-time bytes ? ! ~ 0x85 0x18).

    One asyncio connection; writes are serialized with a lock for the same
    reason as SerialTransport (a real-time byte must never land inside a line).
    """

    def __init__(self, host: str, port: int = 23, connect_timeout_s: float = 5.0) -> None:
        self._host = host
        self._port = port
        self._connect_timeout_s = connect_timeout_s
        self._reader: asyncio.StreamReader | None = None
        self._writer: asyncio.StreamWriter | None = None
        self._write_lock = asyncio.Lock()
        self._open = False

    async def connect(self) -> None:
        self._reader, self._writer = await asyncio.wait_for(
            asyncio.open_connection(self._host, self._port), timeout=self._connect_timeout_s)
        self._open = True

    async def read_line(self) -> str | None:
        assert self._reader is not None
        while self._open:
            try:
                raw = await self._reader.readline()
            except (ConnectionError, OSError):
                raw = b""
            if not raw:                       # EOF: connection lost
                self._open = False
                return None
            line = raw.decode("utf-8", errors="replace").strip()
            if line:
                return line
        return None

    async def _write(self, data: bytes) -> None:
        assert self._writer is not None
        async with self._write_lock:
            self._writer.write(data)
            await self._writer.drain()

    async def write_line(self, line: str) -> None:
        await self._write((line.strip() + "\n").encode("ascii", errors="replace"))

    async def write_raw(self, data: bytes) -> None:
        await self._write(data)

    def is_open(self) -> bool:
        return self._open and self._writer is not None and not self._writer.is_closing()

    async def close(self) -> None:
        self._open = False
        if self._writer is not None:
            try:
                self._writer.close()
                # a powered-off ESP32 never answers the close: don't hang on it
                await asyncio.wait_for(self._writer.wait_closed(), 1.0)
            except Exception:
                try:
                    self._writer.transport.abort()
                except Exception:
                    pass

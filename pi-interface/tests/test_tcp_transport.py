"""TCPTransport against a fake FluidNC Telnet port."""
import asyncio

import pytest

from app.grbl.transport import TCPTransport


@pytest.mark.asyncio
async def test_tcp_transport_lines_realtime_and_eof():
    got = []

    async def fake_fluidnc(reader, writer):
        writer.write(b"Grbl 3.9 [FluidNC v4.1.1 (wifi) '$' for help]\r\n")
        await writer.drain()
        got.append(await reader.readline())          # a G-code line
        got.append(await reader.readexactly(1))      # a real-time byte
        writer.write(b"\r\nok\r\n<Idle|MPos:0.000,0.000,0.000|FS:0,0>\r\n")
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(fake_fluidnc, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    t = TCPTransport("127.0.0.1", port)
    await t.connect()
    assert t.is_open()
    assert (await t.read_line()).startswith("Grbl 3.9")
    await t.write_line("G91 G1 X1 F100")
    await t.write_raw(b"?")
    assert await t.read_line() == "ok"                # blank lines skipped
    assert (await t.read_line()).startswith("<Idle|")
    assert await t.read_line() is None                # EOF = connection lost
    assert not t.is_open()
    await t.close()
    server.close()
    assert got == [b"G91 G1 X1 F100\n", b"?"]

"""Wi-Fi via the ESP32: the ESP32 (ESP-AT passthrough) connects to us, so the PC is the server.

Listens on all interfaces (the ESP32 is on the network, not this PC). On Windows the first
start shows a firewall prompt: allow it on private networks or the ESP32 cannot connect.
"""

import asyncio
import socket


def local_ip() -> str:
    """The address the ESP32 should connect to (PC_HOST on the STM32)."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))       # no packet is sent; this just picks a route
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return "unknown"


class _Conn:
    def __init__(self, writer: asyncio.StreamWriter):
        self.writer = writer

    def write(self, data: bytes):
        if self.writer.is_closing():
            raise ConnectionError("socket closed")
        self.writer.write(data)          # buffered; asyncio sends it without blocking us

    def close(self):
        self.writer.close()


class TcpServer:
    def __init__(self, session, port: int, allow=None):
        self.session = session
        self.port = port
        self.server = None
        self.allow = allow              # () -> bool: may a device connect now? (one device at a time)

    async def start(self):
        self.server = await asyncio.start_server(self._handle, "0.0.0.0", self.port)

    async def stop(self):
        if self.server:
            self.server.close()
            if self.session.conn:
                self.session.conn.close()
            await self.server.wait_closed()

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        if self.allow is not None and not self.allow():
            writer.close()
            return
        sock = writer.get_extra_info("socket")
        if sock is not None:
            # Send small command frames immediately instead of waiting to batch them.
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        peer = writer.get_extra_info("peername")
        conn = _Conn(writer)
        self.session.attach(conn, peer[0] if peer else "")
        reason = "closed by device"
        try:
            while True:
                data = await reader.read(4096)
                if not data:
                    break
                self.session.feed(data)
        except (ConnectionError, OSError) as e:
            reason = str(e) or type(e).__name__
        finally:
            self.session.detach(conn, reason)
            writer.close()

"""USB serial (e.g. the Nucleo's ST-LINK virtual COM port, USART3).

pyserial only offers blocking reads, so each open port gets one reader thread. The thread
hands received bytes to the asyncio loop with call_soon_threadsafe, so the Session itself
is only ever touched from the loop thread (no locks needed anywhere else).
"""

import threading

import serial
from serial.tools import list_ports


def available_ports() -> list:
    ports = []
    for p in sorted(list_ports.comports(), key=lambda p: p.device):
        desc = p.description if p.description and p.description != "n/a" else ""
        ports.append({"device": p.device, "description": desc})
    return ports


class SerialLink:
    def __init__(self, session, loop, port: str, baud: int):
        self.session = session
        self.loop = loop
        self.port = port
        self.baud = baud
        self.ser = None
        self.stopping = False

    def open_port(self):
        """Blocking; run it in a worker thread. Raises serial.SerialException if it can't open."""
        # serial_for_url also accepts URLs like socket://host:port and loop:// (handy for tests).
        self.ser = serial.serial_for_url(self.port, baudrate=self.baud, timeout=0.1)

    def start(self):
        """On the loop thread, after open_port() succeeded."""
        self.session.attach(self, f"{self.port} @ {self.baud}")
        threading.Thread(target=self._reader, name=f"serial {self.port}", daemon=True).start()

    def write(self, data: bytes):
        self.ser.write(data)             # a command line is ~20 bytes: ~2 ms at 115200

    def close(self):
        self.stopping = True
        if self.ser is not None:
            try:
                self.ser.close()
            except Exception:
                pass

    def _reader(self):
        reason = "closed"
        try:
            while not self.stopping:
                data = self.ser.read(self.ser.in_waiting or 1)   # waits up to timeout for 1 byte
                if data:
                    self.loop.call_soon_threadsafe(self.session.feed, data)
        except Exception as e:           # unplugged cable shows up here
            if not self.stopping:
                reason = f"port lost ({e})"
        self.loop.call_soon_threadsafe(self.session.detach, self, reason)

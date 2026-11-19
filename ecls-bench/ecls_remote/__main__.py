"""Entry point: `python -m ecls_remote` starts the server and opens the dashboard."""

import argparse
import asyncio
import errno
import sys
import webbrowser

from aiohttp import web

from . import __version__
from .server import HUB, make_app
from .transports.tcp import local_ip

DEFAULT_PORT = 8750       # browser UI
DEFAULT_TCP_PORT = 3333   # the ESP32 connects here (PC_PORT on the STM32)


async def serve(host: str, port: int, tcp_port: int | None, open_browser: bool) -> None:
    app = make_app(tcp_port)
    runner = web.AppRunner(app)
    await runner.setup()
    try:
        await web.TCPSite(runner, host, port).start()
    except OSError as e:
        await runner.cleanup()
        if e.errno in (errno.EADDRINUSE, 10048):   # 10048 = Windows "address in use"
            sys.exit(f"Port {port} is already in use (is ECLS-Remote already running?). "
                     f"Try: python -m ecls_remote --port {port + 1}")
        raise

    url = f"http://{'localhost' if host in ('127.0.0.1', '0.0.0.0') else host}:{port}/"
    print(f"ECLS-Remote {__version__} running at {url}  (Ctrl+C to stop)", flush=True)
    if tcp_port and app[HUB].tcp is None:
        print(f"WARNING: cannot listen on TCP port {tcp_port} (in use?): the ESP32 cannot connect. "
              f"Try --tcp-port {tcp_port + 1} and change PC_PORT on the STM32 to match.", flush=True)
    elif tcp_port:
        print(f"Device link: listening on TCP port {tcp_port}. "
              f"PC_HOST on the STM32 should be {local_ip()}", flush=True)
    if open_browser:
        webbrowser.open(url)
    stop = asyncio.Event()
    app[HUB].quit_hook = stop.set      # the Quit button in the page
    try:
        await stop.wait()              # run until Ctrl+C or Quit
        print("Stopped from the web page (Quit).", flush=True)
    finally:
        await runner.cleanup()


def main() -> None:
    ap = argparse.ArgumentParser(prog="python -m ecls_remote", description=__doc__)
    ap.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"UI port (default {DEFAULT_PORT})")
    ap.add_argument("--host", default="127.0.0.1",
                    help="interface for the UI (default 127.0.0.1 = this PC only)")
    ap.add_argument("--tcp-port", type=int, default=DEFAULT_TCP_PORT,
                    help=f"port the ESP32 connects to (default {DEFAULT_TCP_PORT}; 0 = off)")
    ap.add_argument("--no-browser", action="store_true", help="don't open a browser tab")
    args = ap.parse_args()
    try:
        asyncio.run(serve(args.host, args.port, args.tcp_port or None, not args.no_browser))
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    main()

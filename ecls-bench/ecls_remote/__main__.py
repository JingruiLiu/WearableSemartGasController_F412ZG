"""Entry point: `python -m ecls_remote` starts the server and opens the dashboard."""

import argparse
import asyncio
import errno
import os
import shutil
import subprocess
import sys
import urllib.request
import webbrowser

from aiohttp import web

from . import __version__
from .server import HUB, make_app
from .transports.tcp import local_ip

DEFAULT_PORT = 8750       # browser UI
DEFAULT_TCP_PORT = 3333   # the ESP32 connects here (PC_PORT on the STM32)


def _app_browsers() -> list:
    """Chrome / Edge / Chromium on this PC: they can open a page as its own app window."""
    if sys.platform == "darwin":
        names = ["Google Chrome", "Microsoft Edge", "Chromium", "Brave Browser"]
        return [p for n in names for p in (f"/Applications/{n}.app/Contents/MacOS/{n}",
                                            os.path.expanduser(f"~/Applications/{n}.app/Contents/MacOS/{n}"))
                if os.path.exists(p)]
    if os.name == "nt":
        roots = [os.environ.get(k, "") for k in ("ProgramFiles(x86)", "ProgramFiles", "LocalAppData")]
        rel = [r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"]
        return [p for r in roots if r for x in rel if os.path.exists(p := os.path.join(r, x))]
    return [p for n in ("google-chrome", "chromium", "chromium-browser", "microsoft-edge") if (p := shutil.which(n))]


def open_window(url: str, app: bool = True) -> None:
    """The dashboard in its own window (app mode: no tabs or address bar), else a browser tab."""
    if app:
        for exe in _app_browsers():
            try:
                subprocess.Popen([exe, f"--app={url}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                return
            except OSError:
                continue
    webbrowser.open(url)


def _already_running(url: str) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=2) as r:
            return b"ECLS-Remote" in r.read(4096)
    except OSError:
        return False


async def serve(host: str, port: int, tcp_port: int | None, open_browser: bool, app_window: bool = True) -> None:
    app = make_app(tcp_port)
    runner = web.AppRunner(app)
    await runner.setup()
    url = f"http://{'localhost' if host in ('127.0.0.1', '0.0.0.0') else host}:{port}/"
    try:
        await web.TCPSite(runner, host, port).start()
    except OSError as e:
        await runner.cleanup()
        if e.errno in (errno.EADDRINUSE, 10048):   # 10048 = Windows "address in use"
            if _already_running(url):              # started twice (e.g. the launcher): just show it
                print(f"ECLS-Remote is already running at {url}: opening it.", flush=True)
                if open_browser:
                    open_window(url, app_window)
                return
            sys.exit(f"Port {port} is already in use by another program. "
                     f"Try: python -m ecls_remote --port {port + 1}")
        raise

    print(f"ECLS-Remote {__version__} running at {url}  (Ctrl+C to stop)", flush=True)
    if tcp_port and app[HUB].tcp is None:
        print(f"WARNING: cannot listen on TCP port {tcp_port} (in use?): the ESP32 cannot connect. "
              f"Try --tcp-port {tcp_port + 1} and change PC_PORT on the STM32 to match.", flush=True)
    elif tcp_port:
        print(f"Device link: listening on TCP port {tcp_port}. "
              f"PC_HOST on the STM32 should be {local_ip()}", flush=True)
    if open_browser:
        open_window(url, app_window)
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
    ap.add_argument("--no-browser", action="store_true", help="don't open a window")
    ap.add_argument("--tab", action="store_true",
                    help="open in a normal browser tab instead of its own app window")
    args = ap.parse_args()
    try:
        asyncio.run(serve(args.host, args.port, args.tcp_port or None, not args.no_browser, not args.tab))
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    main()

"""HTTP + WebSocket server.

The browser loads static files (index.html, css, js) over plain HTTP, then opens one
WebSocket to /ws. Everything live (terminal lines, values, link stats, commands) travels
over that WebSocket as small JSON messages of the form {"type": "...", ...}; hub.py has
the list.
"""

import json
from pathlib import Path

from aiohttp import WSMsgType, web

from .hub import Hub
from .recorder import list_recordings

RECORDING_FILES = {"session.json", "samples.csv", "samples_wide.csv", "events.csv"}

STATIC_DIR = Path(__file__).parent / "static"

HUB = web.AppKey("hub", Hub)


async def ws_handler(request: web.Request) -> web.WebSocketResponse:
    hub = request.app[HUB]
    # heartbeat: aiohttp pings every 10 s and closes the socket if the tab stops answering.
    ws = web.WebSocketResponse(heartbeat=10.0)
    await ws.prepare(request)
    await hub.add_client(ws)
    try:
        async for msg in ws:
            if msg.type == WSMsgType.TEXT:
                try:
                    data = json.loads(msg.data)
                except ValueError:
                    continue            # malformed message from the page; ignore it
                if isinstance(data, dict):
                    await hub.handle(ws, data)
            elif msg.type == WSMsgType.ERROR:
                break
    finally:
        hub.remove_client(ws)
    return ws


async def recordings(request: web.Request) -> web.Response:
    return web.json_response(list_recordings(request.app[HUB].rec_root))


async def recording_file(request: web.Request) -> web.StreamResponse:
    """One file of one recording, for replay. Only the known file names, only inside a folder
    that list_recordings() knows: nothing else on this PC can be read through here."""
    hub = request.app[HUB]
    name, file = request.match_info["name"], request.match_info["file"]
    known = {r["name"] for r in list_recordings(hub.rec_root)}
    if name not in known or file not in RECORDING_FILES:
        raise web.HTTPNotFound()
    path = hub.rec_root / name / file
    if not path.is_file():
        raise web.HTTPNotFound()
    return web.FileResponse(path)


async def config_file(request: web.Request) -> web.Response:
    """Download a device config (to keep, or to edit into a new one and upload again)."""
    file = request.match_info["file"]
    text = request.app[HUB].config_text(file)
    if text is None:
        raise web.HTTPNotFound()
    return web.Response(text=text, content_type="application/json",
                        headers={"Content-Disposition": f'attachment; filename="{file}"'})


async def index(request: web.Request) -> web.FileResponse:
    return web.FileResponse(STATIC_DIR / "index.html")


async def on_startup(app: web.Application) -> None:
    await app[HUB].start()


async def on_shutdown(app: web.Application) -> None:
    # Close open tabs' sockets so the server exits promptly on Ctrl+C.
    for ws in list(app[HUB].clients):
        await ws.close()


async def on_cleanup(app: web.Application) -> None:
    await app[HUB].stop()


@web.middleware
async def no_cache(request: web.Request, handler):
    # During development, always serve the newest JS/CSS instead of a cached copy.
    resp = await handler(request)
    resp.headers["Cache-Control"] = "no-store"
    return resp


def make_app(tcp_port: int | None = 3333, data_dir: Path | None = None) -> web.Application:
    """data_dir: where logs/, layouts/, configs/ and the settings file live (default: the
    folder ECLS-Remote runs from). Tests pass a temporary folder so they never read or
    change the real settings and layouts."""
    app = web.Application(middlewares=[no_cache])
    app[HUB] = Hub(tcp_port, log_dir=data_dir / "logs" if data_dir else None)
    app.router.add_get("/", index)
    app.router.add_get("/ws", ws_handler)
    app.router.add_get("/api/recordings", recordings)
    app.router.add_get("/recordings/{name}/{file}", recording_file)
    app.router.add_get("/api/configs/{file}", config_file)
    app.router.add_static("/static/", STATIC_DIR)
    app.on_startup.append(on_startup)
    app.on_shutdown.append(on_shutdown)
    app.on_cleanup.append(on_cleanup)
    return app

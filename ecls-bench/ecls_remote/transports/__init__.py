"""Transports move bytes between a device and a Session. One file per transport.

A transport calls session.attach(conn, peer) when a connection opens, session.feed(bytes)
for everything received, and session.detach(conn, reason) when it closes. `conn` is any
object with write(bytes) and close(). Nothing protocol-specific belongs in a transport.
"""

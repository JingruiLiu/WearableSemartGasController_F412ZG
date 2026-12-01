"""Keep the computer awake while recording, so a long recording isn't cut off by sleep.

macOS: `caffeinate -i -w <our pid>` (ends by itself if ECLS-Remote ends). Windows:
SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) on the event-loop thread (the one
that calls these functions), cleared again afterwards. The screen may still turn off; the
computer keeps running. Closing a laptop's lid or a flat battery still stops it: plug in.
"""

import os
import subprocess
import sys

_proc = None


def keep_awake(on: bool) -> bool:
    """Returns True if staying awake is in place (or was released)."""
    global _proc
    try:
        if sys.platform == "darwin":
            if on and _proc is None:
                _proc = subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())],
                                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            elif not on and _proc is not None:
                _proc.terminate()
                _proc = None
            return True
        if sys.platform == "win32":
            import ctypes
            flags = 0x80000000 | (0x00000001 if on else 0)     # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
            return bool(ctypes.windll.kernel32.SetThreadExecutionState(flags))
    except (OSError, AttributeError):
        return False
    return False

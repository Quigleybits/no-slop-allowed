"""Shared helpers: keep stdout clean for JSON, make ffmpeg findable."""
import contextlib
import json
import os
import sys

# ffmpeg lives in ~/.local/bin on this machine; child processes may not have it on PATH.
_local_bin = os.path.expanduser("~/.local/bin")
if _local_bin not in os.environ.get("PATH", "").split(os.pathsep):
    os.environ["PATH"] = _local_bin + os.pathsep + os.environ.get("PATH", "")

os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")


@contextlib.contextmanager
def quiet_stdout():
    """Send anything libraries print to stderr so stdout carries only our JSON."""
    with contextlib.redirect_stdout(sys.stderr):
        yield


def emit(obj) -> None:
    sys.stdout.write(json.dumps(obj))
    sys.stdout.write("\n")
    sys.stdout.flush()


def fail(msg: str, code: int = 1) -> None:
    sys.stderr.write(f"error: {msg}\n")
    sys.exit(code)

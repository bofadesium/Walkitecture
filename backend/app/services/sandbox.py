"""Runs the programs that decode uploaded files (dwg2dxf, OpenCV, PDFium) where they can't do harm.

They are C and C++ code reading files that anyone can upload, and decoders like these have a long history of
memory bugs: a crafted file could take one over. So every file is decoded in a short-lived process that

* starts with an almost empty environment: no DATABASE_URL, JWT_SECRET or OPENAI_API_KEY;
* can only read system libraries and its own temp folder, can't look into the server's processes and, from Linux
  6.7, can't open TCP connections (Landlock, in sandbox_launcher.py; needs Linux 5.13 and a Docker from late 2022);
* has a limit on memory, CPU time and file size, so a small file that unpacks to gigabytes only fails itself.

Data goes in and out as plain files in the temp folder, never as pickles, which could run code in the server.

Where Landlock is missing, `sandbox_launcher.hide_process` still keeps the secrets of the server and its workers
unreadable. On Windows (development only) just the empty environment and the time limit apply.
"""

import asyncio
import contextlib
import json
import logging
import os
import signal
import stat
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from app.config import Settings
from app.services import sandbox_launcher, workers

logger = logging.getLogger(__name__)

PASSED_ON = ("PATH", "LD_LIBRARY_PATH", "LANG", "LC_ALL", "SYSTEMROOT")  # the only variables a decoder gets to see
SYSTEM_PATHS = ("/usr", "/lib", "/lib64", "/bin", "/etc", "/opt", "/dev/urandom")
MAX_OUTPUT_BYTES = 256 * 1024 * 1024  # per file: a 25 MB drawing grows 3 to 6 times as a DXF
LOG_TAIL = 800  # characters of the program's messages to keep
# How the system stops a program at its limits: too big a file, too much CPU time, out of memory.
LIMIT_SIGNALS = {getattr(signal, name) for name in ("SIGXFSZ", "SIGXCPU", "SIGKILL") if hasattr(signal, name)}


class SandboxTimeout(Exception):
    """The program did not finish in time and was stopped."""


@dataclass(frozen=True)
class Finished:
    """How a sandboxed program ended."""

    returncode: int  # negative: stopped by that signal
    log: str  # the end of what it printed

    @property
    def hit_a_limit(self) -> bool:
        """Did the system stop it for going over one of its limits?"""
        return -self.returncode in LIMIT_SIGNALS


def log_protection() -> None:
    """Tell the server log how well uploads are contained on this machine."""
    if version := sandbox_launcher.landlock_version():
        logger.info("Uploaded files are decoded in a sandbox (Landlock version %d).", version)
    else:
        logger.warning(
            "Landlock is not available (it needs Linux 5.13 and a Docker from late 2022, or newer): uploaded files are "
            "decoded without the secrets and with limits, but a hijacked decoder could read other files and use the "
            "network."
        )


def _command(argv: list[str], folder: Path, settings: Settings, seconds: float, readable: list[Path]) -> list[str]:
    """`argv` wrapped in the launcher that locks the process down first (as is on Windows, which has none of it)."""
    argv = [os.path.abspath(argv[0]), *argv[1:]]  # it starts in `folder`
    if os.name != "posix":
        return argv
    program = Path(argv[0]).resolve()
    # The program with the libraries beside it (/opt/x/bin and /opt/x/lib), and this Python for our own decoder.
    read = [program.parent, program.parent.parent / "lib", Path(sys.prefix), Path(sys.base_prefix), *readable]
    read += [Path(p) for p in os.environ.get("LD_LIBRARY_PATH", "").split(":") if p]
    config = {
        "memory": settings.decoder_memory_mb * 1024 * 1024,
        "cpu_seconds": int(seconds) + 1,
        "file_size": MAX_OUTPUT_BYTES,
        "read": [*SYSTEM_PATHS, *map(str, read)],
        "write": [str(folder), "/dev/null"],
    }
    return [sys.executable, "-I", "-S", sandbox_launcher.__file__, json.dumps(config), *argv]


async def run(
    argv: list[str],
    folder: Path,
    settings: Settings,
    *,
    seconds: float,
    readable: list[Path] | None = None,
    env: dict[str, str] | None = None,
) -> Finished:
    """Run `argv` (a program and its arguments) shut in: it can write in `folder` only, and read that, system
    libraries and `readable`. Waits for a free worker slot first. Raises SandboxTimeout after `seconds`."""
    environment = {name: os.environ[name] for name in PASSED_ON if name in os.environ}
    environment |= {"HOME": str(folder), "TMPDIR": str(folder), **(env or {})}
    async with workers.slots(settings):
        with (folder / "messages.log").open("w+b") as log:
            process = await asyncio.create_subprocess_exec(
                *_command(argv, folder, settings, seconds, readable or []),
                stdin=asyncio.subprocess.DEVNULL, stdout=log, stderr=log,
                cwd=folder, env=environment, start_new_session=True,
            )  # fmt: skip
            try:
                await asyncio.wait_for(process.wait(), seconds)
            except TimeoutError as exc:
                raise SandboxTimeout(f"{Path(argv[0]).name} did not finish within {seconds:.0f} s.") from exc
            finally:  # also when the server shuts down meanwhile
                _stop(process)
                await process.wait()
            return Finished(process.returncode, _tail(log))


def _stop(process: asyncio.subprocess.Process) -> None:
    """End the program and anything it started."""
    with contextlib.suppress(ProcessLookupError, PermissionError):
        if os.name == "posix":
            os.killpg(process.pid, signal.SIGKILL)
        elif process.returncode is None:
            process.kill()


def _tail(log: BinaryIO) -> str:
    """The last LOG_TAIL characters of a log that may be huge."""
    log.seek(max(0, os.fstat(log.fileno()).st_size - 4 * LOG_TAIL))
    return log.read(4 * LOG_TAIL).decode("utf-8", errors="replace").strip()[-LOG_TAIL:]


def read_output(path: Path) -> bytes:
    """What a sandboxed program wrote to `path`; empty when there is no plain file, or one cut off at the size limit.
    Links are never followed: a hijacked program could leave one to the server's own files or environment."""
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    try:
        file = os.fdopen(os.open(path, flags), "rb")
    except OSError:
        return b""
    with file:
        info = os.fstat(file.fileno())
        return file.read() if stat.S_ISREG(info.st_mode) and info.st_size < MAX_OUTPUT_BYTES else b""

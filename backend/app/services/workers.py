"""CPU-heavy drawing work (describe + build, guardrail checks) runs in worker processes, never in the web
server's event loop.

Reading a large DWG is seconds-to-minutes of pure-Python CPU. Run inline, it froze the single uvicorn
event loop: health checks timed out, Docker marked the container unhealthy, and Traefik stopped routing
to it, so one 44k-entity upload took the whole site down for ~3.5 minutes (2026-11-08). In a separate
process the server stays responsive, a semaphore keeps concurrent parses within the worker count, and a
time limit kills a runaway parse instead of letting it occupy a worker forever.

Every worker is a pool of its own with one process. In a pool they share, killing one of them breaks all: a
drawing that took too long, or crashed its worker, ended the upload somebody else had in the other one.
"""

import asyncio
import logging
import multiprocessing
from collections.abc import Iterator
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from contextlib import contextmanager

from app.config import Settings
from app.schemas.parse import ParseOptions
from app.services.classify import LayerPatterns
from app.services.drawing_reader import describe_drawing
from app.services.dxf_parser import ParseError, ParseResult, parse_dxf
from app.services.sandbox_launcher import hide_process

logger = logging.getLogger(__name__)

_idle: list[ProcessPoolExecutor] = []  # workers waiting for work
_slots: asyncio.Semaphore | None = None
_slots_loop: asyncio.AbstractEventLoop | None = None


class DrawingTooComplex(ParseError):
    """The drawing could not be read within PARSE_TIMEOUT_S."""


def _read(dxf: bytes, patterns: LayerPatterns, options: ParseOptions, settings: Settings):
    """Runs in a worker process. Returns (drawing JSON, ParseResult or the ParseError it raised).

    The drawing JSON is returned even when building fails, so a failed plan can still be classified.
    DrawingReadError (unreadable file) propagates as is.
    """
    drawing = describe_drawing(dxf, patterns)
    try:
        return drawing, parse_dxf(dxf, options, settings)
    except ParseError as exc:
        return drawing, exc


def _start_worker() -> ProcessPoolExecutor:
    """A new worker. "spawn": a fresh interpreter (forking a process that runs an event loop and DB connections is
    unsafe)."""
    return ProcessPoolExecutor(
        max_workers=1,
        mp_context=multiprocessing.get_context("spawn"),
        initializer=hide_process,  # workers inherit the server's secrets
    )


def slots(settings: Settings) -> asyncio.Semaphore:
    """Held while a worker or a sandboxed decoder (sandbox.py) runs: at most `parse_workers` at the same time."""
    global _slots, _slots_loop
    loop = asyncio.get_running_loop()
    if _slots is None or _slots_loop is not loop:  # one per event loop (tests run several loops)
        _slots, _slots_loop = asyncio.Semaphore(settings.parse_workers), loop
    return _slots


def _kill(worker: ProcessPoolExecutor) -> None:
    """End a worker, also in the middle of its work (which can't be cancelled otherwise)."""
    for process in list((getattr(worker, "_processes", None) or {}).values()):  # no public API to kill a busy one
        process.terminate()
    worker.shutdown(wait=False, cancel_futures=True)


@contextmanager
def _worker() -> Iterator[ProcessPoolExecutor]:
    """A worker for one piece of work. It waits for the next one after that, unless it is still busy or gone."""
    worker = _idle.pop() if _idle else _start_worker()
    try:
        yield worker
    except (TimeoutError, BrokenProcessPool, asyncio.CancelledError):
        _kill(worker)
        raise
    except Exception:  # the work's own error, such as a drawing that can't be read
        _idle.append(worker)
        raise
    _idle.append(worker)


async def run(settings: Settings, fn, *args):
    """Run a picklable, module-level function in a worker process, within settings.parse_timeout_s."""
    async with slots(settings):
        try:
            with _worker() as worker:
                future = asyncio.get_running_loop().run_in_executor(worker, fn, *args)
                return await asyncio.wait_for(future, timeout=settings.parse_timeout_s)
        except TimeoutError as exc:
            logger.warning("Drawing work exceeded %.0f s; its worker was killed.", settings.parse_timeout_s)
            raise DrawingTooComplex(
                f"The drawing is too complex to read within {settings.parse_timeout_s:.0f} s. "
                "Try a smaller drawing or remove unneeded layers (hatches, details, other sheets)."
            ) from exc
        except BrokenProcessPool as exc:
            logger.exception("Drawing worker crashed")
            raise ParseError("The drawing reader crashed (the file may be corrupt or too large).") from exc


async def read_drawing(
    dxf: bytes, patterns: LayerPatterns, options: ParseOptions, settings: Settings
) -> tuple[dict, ParseResult | ParseError]:
    """Describe and build a drawing in a worker process, within settings.parse_timeout_s."""
    return await run(settings, _read, dxf, patterns, options, settings)


def shutdown() -> None:
    """Stop the worker processes (application shutdown)."""
    while _idle:
        _idle.pop().shutdown(wait=False, cancel_futures=True)

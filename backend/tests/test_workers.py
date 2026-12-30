"""Worker processes for the CPU-heavy steps (services/workers.py): one bad drawing is nobody else's problem."""

import asyncio
import os
import time

import pytest

from app.services import workers
from app.services.dxf_parser import ParseError

pytestmark = pytest.mark.anyio


@pytest.fixture(autouse=True)
def fresh_workers():
    workers.shutdown()
    yield
    workers.shutdown()


@pytest.mark.parametrize(
    ("bad", "message"), [((time.sleep, 60), "too complex to read within 2 s"), ((os._exit, 9), "crashed")]
)
async def test_a_bad_drawing_doesnt_take_somebody_elses_with_it(settings, bad, message):
    """It took too long, or crashed its worker, while another upload was being read in the other worker."""
    hurried = settings.model_copy(update={"parse_timeout_s": 2.0})
    bad_one, good_one = await asyncio.gather(
        workers.run(hurried, *bad), workers.run(settings, time.sleep, 4), return_exceptions=True
    )
    assert isinstance(bad_one, ParseError) and message in str(bad_one)
    assert good_one is None  # what time.sleep returns
    assert await workers.run(settings, abs, -7) == 7  # and the next one finds a worker


async def test_workers_are_used_again(settings):
    first = await workers.run(settings, os.getpid)
    assert first != os.getpid()
    with pytest.raises(ZeroDivisionError):  # the work's own error leaves the worker as it was
        await workers.run(settings, divmod, 1, 0)
    assert await workers.run(settings, os.getpid) == first
    pids = await asyncio.gather(*(workers.run(settings, os.getpid) for _ in range(6)))
    assert first in pids and len(set(pids)) <= settings.parse_workers


async def test_work_nobody_waits_for_doesnt_hold_up_the_next(settings):
    one_worker = settings.model_copy(update={"parse_timeout_s": 5.0})
    forgotten = asyncio.create_task(workers.run(one_worker, time.sleep, 60))
    await asyncio.sleep(1)
    forgotten.cancel()
    with pytest.raises(asyncio.CancelledError):
        await forgotten
    assert await workers.run(one_worker, abs, -7) == 7

"""Uploaded files are decoded away from the server and its secrets, within limits (services/sandbox.py)."""

import asyncio
import json
import os
import socket
import struct
import subprocess
import sys
import textwrap
import zlib
from pathlib import Path

import cv2
import numpy as np
import pytest

from app.services import plan_image, sandbox, sandbox_launcher
from app.services.dwg_convert import ConversionError, convert_dwg_to_dxf
from app.services.raster_plan import ImageReadError, load_plan_image, read_plan_image
from app.services.sandbox_launcher import landlock_version

BACKEND = Path(__file__).resolve().parents[1]
SECRETS = {"DATABASE_URL": "secret-db", "JWT_SECRET": "secret-jwt", "OPENAI_API_KEY": "secret-openai"}
needs_posix = pytest.mark.skipif(os.name != "posix", reason="no sandbox on Windows")
needs_landlock = pytest.mark.skipif(landlock_version() < 1, reason="this kernel or container has no Landlock")

pytestmark = needs_posix


def program(tmp_path: Path, text: str) -> str:
    """A stand-in for dwg2dxf, which is called as `dwg2dxf -y -o output input`."""
    path = tmp_path / "bin" / "dwg2dxf"
    path.parent.mkdir(exist_ok=True)
    path.write_text(text)
    path.chmod(0o755)
    return str(path)


def decoder(tmp_path: Path, code: str) -> str:
    """A stand-in for dwg2dxf that runs this Python code, with `out` = the path it was told to write to."""
    start = f"#!{sys.executable}\nimport json, os, socket, sys, time\nout = sys.argv[3]\n"
    return program(tmp_path, start + textwrap.dedent(code))


def another_file(tmp_path: Path) -> Path:
    """A file that has nothing to do with the upload."""
    path = tmp_path / "elsewhere" / "file"
    path.parent.mkdir()
    path.write_text("another upload, or a .env file")
    return path


async def convert(settings, program: str, **overrides) -> bytes:
    dxf, _ = await convert_dwg_to_dxf(b"AC1032", settings.model_copy(update={"dwg2dxf_path": program, **overrides}))
    return dxf


@needs_landlock
async def test_a_hijacked_decoder_finds_no_secrets(tmp_path, monkeypatch, settings):
    for name, value in SECRETS.items():
        monkeypatch.setenv(name, value)
    other = another_file(tmp_path)
    listener = socket.create_server(("127.0.0.1", 0))
    hijacked = decoder(
        tmp_path,
        f"""
        def attempt(action):
            try:
                action()
                return "possible"
            except OSError as exc:
                return type(exc).__name__

        json.dump({{
            "environment": dict(os.environ),
            "server environment": attempt(lambda: open(f"/proc/{{os.getppid()}}/environ", "rb").read()),
            "server memory": attempt(lambda: open(f"/proc/{{os.getppid()}}/maps").read()),
            "signal the server": attempt(lambda: os.kill(os.getppid(), 0)),
            "other files": attempt(lambda: open({str(other)!r}).read()),
            "write elsewhere": attempt(lambda: open({str(other)!r}, "a")),
            "link as output": attempt(lambda: os.symlink("/proc/self/environ", out)),
            "database": attempt(lambda: socket.create_connection(("127.0.0.1", {listener.getsockname()[1]}), 5)),
        }}, open(out, "w"))
        """,
    )
    with listener:
        seen = json.loads(await convert(settings, hijacked))

    environment = seen.pop("environment")
    assert not set(SECRETS) & set(environment) and not any("secret" in value for value in environment.values())
    if landlock_version() < 6:  # older kernels: signals can't be blocked, and before version 4 neither can TCP
        seen.pop("signal the server")
    if landlock_version() < 4:
        seen.pop("database")
    assert set(seen.values()) == {"PermissionError"}, seen


@pytest.mark.skipif(not sys.platform.startswith("linux") or os.geteuid() == 0, reason="Linux only; root reads it all")
def test_hidden_processes_cannot_be_read_even_without_landlock():
    code = """
        import os, subprocess, sys
        from app.services.sandbox_launcher import hide_process
        read = [sys.executable, "-c", f"open('/proc/{os.getpid()}/environ', 'rb').read()"]
        before = subprocess.run(read, capture_output=True).returncode
        hide_process()
        after = subprocess.run(read, capture_output=True)
        print(before, after.returncode, b"PermissionError" in after.stderr)
    """
    done = subprocess.run([sys.executable, "-c", textwrap.dedent(code)], cwd=BACKEND, capture_output=True, text=True)
    assert done.stdout.split() == ["0", "1", "True"], done.stderr


def test_nothing_starts_when_locking_down_fails(monkeypatch, capsys):
    config = {"memory": 1, "cpu_seconds": 1, "file_size": 1, "read": [], "write": []}
    monkeypatch.setattr(sys, "argv", ["launcher", json.dumps(config), "/bin/true"])
    monkeypatch.setattr(sandbox_launcher, "limit_resources", lambda *_: None)
    monkeypatch.setattr(sandbox_launcher, "landlock_version", lambda: 7)
    monkeypatch.setattr(sandbox_launcher, "lock_files_and_network", lambda *_: False)
    monkeypatch.setattr(os, "execv", lambda *_: pytest.fail("started without the sandbox"))
    assert sandbox_launcher.main() == sandbox_launcher.CANNOT_START
    assert "did not start" in capsys.readouterr().err


def test_only_plain_files_are_read_back(tmp_path):
    """Without Landlock a hijacked decoder can leave a link, and following it would hand out the server's files."""
    secret, output = tmp_path / "secret", tmp_path / "output"
    secret.write_text("secret-jwt")
    assert sandbox.read_output(output) == b""  # nothing written
    output.symlink_to(secret)
    assert sandbox.read_output(output) == b""
    output.unlink()
    os.mkfifo(output)  # opening one waits for a writer: it must not hang the server
    assert sandbox.read_output(output) == b""
    output.unlink()
    output.write_bytes(b"0\nSECTION")
    assert sandbox.read_output(output) == b"0\nSECTION"


async def test_a_decoder_that_writes_too_much_is_stopped(tmp_path, monkeypatch, settings):
    monkeypatch.setattr(sandbox, "MAX_OUTPUT_BYTES", 1_000_000)
    ignores_it = decoder(tmp_path, "with open(out, 'wb', 0) as f:\n    while f.write(bytes(100_000)):\n        pass")
    with pytest.raises(ConversionError, match="File too large"):  # as Python does: it gets an error instead
        await convert(settings, ignores_it)
    with pytest.raises(ConversionError, match="too large to convert"):  # most programs are stopped, like dwg2dxf
        await convert(settings, program(tmp_path, '#!/bin/sh\nexec cat /dev/urandom > "$3"\n'))


@pytest.mark.skipif(sys.platform == "darwin", reason="macOS has no memory limit per process")
async def test_a_decoder_that_needs_too_much_memory_fails_alone(tmp_path, settings):
    greedy = decoder(tmp_path, "data = bytearray(400_000_000)\nopen(out, 'w').write('done')")
    assert await convert(settings, greedy) == b"done"
    with pytest.raises(ConversionError, match="MemoryError"):
        await convert(settings, greedy, decoder_memory_mb=300)


async def test_a_decoder_that_never_ends_is_stopped_with_everything_it_started(tmp_path, monkeypatch, settings):
    started: list[int] = []
    start = asyncio.create_subprocess_exec

    async def remember(*args, **kwargs):
        process = await start(*args, **kwargs)
        started.append(process.pid)
        return process

    monkeypatch.setattr(asyncio, "create_subprocess_exec", remember)
    with pytest.raises(ConversionError, match="timed out"):
        await convert(settings, decoder(tmp_path, "os.fork()\ntime.sleep(60)"), dwg_convert_timeout_s=1.0)
    with pytest.raises(ProcessLookupError):  # soon nobody is left in its process group
        for _ in range(50):
            os.killpg(started[0], 0)
            await asyncio.sleep(0.1)


def png(width: int, height: int, data: bytes = b"") -> bytes:
    """A PNG that says it has this size, whatever is in it."""

    def chunk(kind: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", data) + chunk(b"IEND", b"")


@pytest.mark.parametrize("size", [(20_000, 20_000), (12_000, 9_000)])
async def test_a_huge_picture_is_refused_before_it_is_decoded(settings, size):
    """A 1.6 MB PNG can hold 20,000 x 20,000 pixels: 1.6 GB once decoded, which took the whole server down."""
    with pytest.raises(ImageReadError, match="too large to read"):
        load_plan_image(png(*size))
    with pytest.raises(ImageReadError, match="too large to read"):
        await read_plan_image(png(*size), settings)


def test_opencv_has_the_same_limit_for_what_the_header_check_misses(tmp_path):
    code = f"""
        import sys
        from pathlib import Path
        sys.path.insert(0, {str(BACKEND)!r})
        from app.services import plan_image
        plan_image._check_size = lambda data: None
        sys.exit(plan_image.main(Path({str(tmp_path / "in")!r}), Path({str(tmp_path / "out")!r})))
    """
    (tmp_path / "in").write_bytes(png(20_000, 20_000, zlib.compress(bytes(80_001))))
    env = {**os.environ, "OPENCV_IO_MAX_IMAGE_PIXELS": str(plan_image.MAX_PIXELS)}
    done = subprocess.run([sys.executable, "-c", textwrap.dedent(code)], env=env)
    assert done.returncode == plan_image.UNREADABLE and b"too large" in (tmp_path / "out").read_bytes()


@pytest.mark.parametrize("extension", [".png", ".jpg", ".webp", ".bmp", ".tiff"])
async def test_the_sandbox_reads_pictures_like_this_process_does(settings, extension):
    picture = np.random.default_rng(1).integers(0, 255, (300, 5000, 3), np.uint8)  # wider than MAX_SIDE: scaled down
    ok, data = cv2.imencode(extension, picture)
    gray = await read_plan_image(data.tobytes(), settings)
    assert ok and gray.shape == (240, plan_image.MAX_SIDE) and gray.flags.writeable
    assert np.array_equal(gray, load_plan_image(data.tobytes()))


def test_transparent_and_16_bit_pictures_are_converted_in_strips():
    """Rows in different strips are converted alike: transparent is white, and 16-bit is stretched as a whole."""
    clear = np.zeros((plan_image.STRIP * 2 + 10, 100, 4), np.uint8)
    clear[:, :50, 3] = 255  # opaque black on the left, nothing on the right
    assert np.array_equal(plan_image._to_gray(clear), np.repeat([[0] * 50 + [255] * 50], len(clear), axis=0))
    deep = np.full((plan_image.STRIP * 2, 100), 1000, np.uint16)
    deep[-1, -1], deep[0, 0] = 3000, 1800
    gray = plan_image._to_gray(deep)
    assert (gray[-1, -1], gray[0, 0], gray[5, 5]) == (255, 102, 0)


async def test_damaged_files_get_a_clear_message(settings):
    with pytest.raises(ImageReadError, match="Not a readable picture"):
        await read_plan_image(b"\x89PNG garbage", settings)
    with pytest.raises(ImageReadError, match="Not a readable PDF"):
        await read_plan_image(b"%PDF-1.4 garbage", settings)


async def test_output_of_a_hijacked_picture_decoder_is_checked(tmp_path, monkeypatch, settings):
    """It may say anything about the picture's size: that must match the data, and stay within what we allow."""
    for height, width, pixels in ((100, 100, 50), (50_000, 1, 50_000), (0, 100, 0), (0, 0, 0)):
        header = struct.pack("<II", height, width) if height or width else b""
        code = f"import sys\nopen(sys.argv[2], 'wb').write({header!r} + bytes({pixels}))"
        monkeypatch.setattr(plan_image, "__file__", program(tmp_path, code))
        with pytest.raises(ImageReadError, match="could not be read"):
            await read_plan_image(b"\x89PNG", settings)

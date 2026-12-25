"""DWG -> DXF conversion via LibreDWG's `dwg2dxf` CLI (installed in the Docker image), run in the sandbox."""

import logging
import shutil
import tempfile
from pathlib import Path

from app.config import Settings
from app.services import sandbox
from app.services.plan_image import is_plan_image

logger = logging.getLogger(__name__)

DWG_MAGIC_PREFIX = b"AC10"  # e.g. AC1015 (R2000) ... AC1032 (R2018+)


class ConversionError(Exception):
    """The DWG could not be converted (tool missing, unsupported version, corrupt file, timeout)."""


def detect_format(filename: str, data: bytes) -> str | None:
    """Return 'dwg', 'dxf' or 'image' (a picture or PDF of a plan) based on file content, or None."""
    if is_plan_image(data):
        return "image"
    if data.startswith(DWG_MAGIC_PREFIX):
        return "dwg"
    if data.startswith(b"AutoCAD Binary DXF"):
        return "dxf"
    text_head = data[:2048].removeprefix(b"\xef\xbb\xbf").lstrip().decode("latin-1", errors="ignore").upper()
    if (text_head.startswith("0") and "SECTION" in text_head) or text_head.startswith("999"):
        return "dxf"
    # Unusual-but-valid DXF headers: let the DXF reader decide (it reports a clear error).
    if Path(filename).suffix.lower() == ".dxf" and text_head:
        return "dxf"
    return None


def converter_available(settings: Settings) -> bool:
    return shutil.which(settings.dwg2dxf_path) is not None


async def convert_dwg_to_dxf(data: bytes, settings: Settings) -> tuple[bytes, list[str]]:
    """Convert DWG bytes to DXF bytes. Returns (dxf_bytes, warnings)."""
    binary = shutil.which(settings.dwg2dxf_path)
    if binary is None:
        raise ConversionError(
            f"DWG converter '{settings.dwg2dxf_path}' is not installed. Run the backend via Docker "
            "(LibreDWG is built into the image) or upload a DXF instead."
        )

    with tempfile.TemporaryDirectory(prefix="walkitecture-") as tmp:
        src, dst = Path(tmp) / "input.dwg", Path(tmp) / "output.dxf"
        src.write_bytes(data)
        command = [binary, "-y", "-o", str(dst), str(src)]
        try:
            done = await sandbox.run(command, Path(tmp), settings, seconds=settings.dwg_convert_timeout_s)
        except sandbox.SandboxTimeout as exc:
            raise ConversionError(f"DWG conversion timed out after {settings.dwg_convert_timeout_s:.0f} s.") from exc

        if done.hit_a_limit:  # whatever it wrote so far is cut off
            logger.warning("dwg2dxf was stopped at a limit (exit %s): %s", done.returncode, done.log)
            raise ConversionError(
                "The drawing is too large to convert. Remove unneeded layers, blocks or sheets and try again."
            )
        dxf = sandbox.read_output(dst)
        if not dxf:
            logger.warning("dwg2dxf failed (exit %s): %s", done.returncode, done.log)
            raise ConversionError(
                f"DWG conversion failed (exit code {done.returncode}). The file may be corrupt or use an "
                f"unsupported DWG version. Converter output: {done.log or 'none'}"
            )

        warnings = []
        if done.returncode != 0:
            # LibreDWG reports recoverable issues via non-zero exit codes but still writes output.
            warnings.append(f"DWG converter reported recoverable issues (exit code {done.returncode}).")
        return dxf, warnings

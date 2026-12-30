"""Decode a floor plan picture (PNG, JPEG, WebP, TIFF, BMP) or the first page of a PDF into a grayscale image.

    python -I plan_image.py input output

Uploads are decoded by running this file as a program inside the sandbox (raster_plan.read_plan_image), because
OpenCV and PDFium are C++ code and the files can be crafted. So nothing here is imported from `app`. The output
is the image's height and width (two little-endian 32-bit integers) and then one byte per pixel.

A small file can hold an enormous picture: 20,000 x 20,000 empty pixels are a 1.6 MB PNG and 1.6 GB in memory. So
the size in the file's header is checked before anything is decoded, and the conversion works in strips.

A phone saves a photo the way its sensor lies and only notes how it was held (EXIF orientation). Every picture is
turned the way people see it, or the plan would lie on its side.
"""

import io
import struct
import sys
import warnings
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

MAX_PIXELS = 100_000_000  # an A1 sheet scanned at 300 dpi has 70 million, an A0 sheet at 200 dpi 62 million
MAX_SIDE = 4000  # px: bigger pictures are scaled down (detail beyond this is noise for walls)
MIN_SIDE = 64
PDF_LONG_SIDE = 3000  # px: a PDF page is rendered this big
STRIP = 256  # rows converted at a time
UNREADABLE = 3  # exit code when the output holds a message for the user instead of a picture
HEADER = struct.Struct("<II")
ORIENTATION = 0x0112  # EXIF tag: 1 as it is, and how to turn it otherwise
TURNS = {
    2: lambda gray: cv2.flip(gray, 1),
    3: lambda gray: cv2.rotate(gray, cv2.ROTATE_180),
    4: lambda gray: cv2.flip(gray, 0),
    5: cv2.transpose,
    6: lambda gray: cv2.rotate(gray, cv2.ROTATE_90_CLOCKWISE),
    7: lambda gray: cv2.flip(cv2.transpose(gray), -1),
    8: lambda gray: cv2.rotate(gray, cv2.ROTATE_90_COUNTERCLOCKWISE),
}


class UnreadableImage(Exception):
    """The file is not a picture or PDF we can read; the message is for the user."""


def is_plan_image(data: bytes) -> bool:
    """Is this a picture or PDF (rather than a DWG/DXF)? By content, not by file name."""
    head = data[:16]
    return (
        head.startswith(b"%PDF-")
        or head.startswith(b"\x89PNG")
        or head.startswith(b"\xff\xd8\xff")  # JPEG
        or (head.startswith(b"RIFF") and head[8:12] == b"WEBP")
        or head[:4] in (b"II*\x00", b"MM\x00*")  # TIFF
        or head.startswith(b"BM")
    )


def load(data: bytes) -> np.ndarray:
    """Grayscale uint8 array (H x W) of a picture or of a PDF's first page, at most MAX_SIDE px across."""
    orientation = 1
    if data[:5] == b"%PDF-":
        gray = _render_pdf(data)
    else:
        orientation = _check_header(data)
        image = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_UNCHANGED)
        if image is None:
            raise UnreadableImage("Not a readable picture. Upload a PNG, JPEG, WebP, TIFF, BMP or PDF floor plan.")
        gray = _to_gray(image)
    if min(gray.shape) < MIN_SIDE:
        raise UnreadableImage(f"The picture is too small ({gray.shape[1]} x {gray.shape[0]} px) to read a plan from.")
    if max(gray.shape) > MAX_SIDE:
        k = MAX_SIDE / max(gray.shape)
        gray = cv2.resize(gray, (round(gray.shape[1] * k), round(gray.shape[0] * k)), interpolation=cv2.INTER_AREA)
    return TURNS[orientation](gray) if orientation in TURNS else gray


def _check_header(data: bytes) -> int:
    """The picture's EXIF orientation; refuses one with more than MAX_PIXELS. Pillow reads only the header here,
    nothing is decoded."""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", Image.DecompressionBombWarning)  # our own limit says it better
            with Image.open(io.BytesIO(data)) as picture:
                width, height = picture.size
                exif = picture.info.get("exif")  # not in a TIFF, which OpenCV turns by itself
    except Image.DecompressionBombError as exc:
        raise _too_large() from exc
    except Exception:  # noqa: BLE001 - not for Pillow; OpenCV has the last word, and the same limit in the sandbox
        return 1
    if width * height > MAX_PIXELS:
        raise _too_large(f" ({width} x {height} px)")
    return _orientation(exif) if exif else 1


def _orientation(exif: bytes) -> int:
    try:
        tags = Image.Exif()
        tags.load(exif)
        return int(tags.get(ORIENTATION, 1))
    except Exception:  # noqa: BLE001 - damaged tags: the picture as it is
        return 1


def _too_large(size: str = "") -> UnreadableImage:
    return UnreadableImage(
        f"The picture is too large to read{size}. Export it at a lower resolution: {MAX_SIDE} px on the long side is "
        f"plenty, and {MAX_PIXELS // 1_000_000} megapixels is the most that can be read."
    )


def _to_gray(image: np.ndarray) -> np.ndarray:
    """8-bit grayscale copy of an image of any depth; transparent pixels are put on white. Works in strips, so it
    needs one more byte per pixel, not forty."""
    if image.dtype == np.uint8 and image.ndim == 2:
        return image
    stretch = 1.0, 0.0
    if image.dtype != np.uint8:  # 16-bit PNG/TIFF: from its darkest to its lightest value
        low, high = float(image.min()), float(image.max())
        k = 255 / (high - low) if high > low else 0.0
        stretch = k, -low * k
    gray = np.empty(image.shape[:2], np.uint8)
    for y in range(0, image.shape[0], STRIP):
        gray[y : y + STRIP] = _strip_to_gray(image[y : y + STRIP], *stretch)
    return gray


def _strip_to_gray(strip: np.ndarray, k: float, offset: float) -> np.ndarray:
    if strip.dtype != np.uint8:
        strip = cv2.convertScaleAbs(strip, alpha=k, beta=offset)
    if strip.ndim == 2:
        return strip
    if strip.shape[2] == 4:  # transparent background: put it on white
        alpha = strip[:, :, 3:4].astype(np.float32) / 255
        rgb = strip[:, :, :3].astype(np.float32) * alpha + 255 * (1 - alpha)
        return cv2.cvtColor(rgb.astype(np.uint8), cv2.COLOR_BGR2GRAY)
    return cv2.cvtColor(strip[:, :, :3], cv2.COLOR_BGR2GRAY)


def _render_pdf(data: bytes) -> np.ndarray:
    """The first page of a PDF rendered in grayscale, PDF_LONG_SIDE pixels on its long side.

    Raises UnreadableImage for unreadable or empty PDFs.
    """
    import pypdfium2 as pdfium

    try:
        pdf = pdfium.PdfDocument(data)
    except Exception as exc:  # noqa: BLE001 - pdfium raises its own error types
        raise UnreadableImage(f"Not a readable PDF ({exc}).") from exc
    try:
        if len(pdf) == 0:
            raise UnreadableImage("The PDF has no pages.")
        page = pdf[0]
        width, height = page.get_size()
        bitmap = page.render(
            scale=PDF_LONG_SIDE / max(width, height, 1), grayscale=True, fill_color=(255, 255, 255, 255)
        )
        array = bitmap.to_numpy()
        return _to_gray(
            array.copy()
            if array.ndim == 2
            else array[:, :, :3].copy()
            if array.shape[2] >= 3
            else array[:, :, 0].copy()
        )
    finally:
        pdf.close()


def main(source: Path, target: Path) -> int:
    """Decode `source` into `target`, or write the reason there and return UNREADABLE."""
    try:
        gray = load(source.read_bytes())
    except UnreadableImage as exc:
        target.write_text(str(exc), encoding="utf-8")
        return UNREADABLE
    except (MemoryError, cv2.error) as exc:  # the sandbox's memory limit, or OpenCV's own size limit
        print(exc, file=sys.stderr)
        target.write_text(str(_too_large()), encoding="utf-8")
        return UNREADABLE
    target.write_bytes(HEADER.pack(*gray.shape) + gray.tobytes())
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]), Path(sys.argv[2])))

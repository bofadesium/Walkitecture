"""Image / PDF floor plan -> canonical building model (walls with doors and windows, rooms, furniture).

The same `ParseResult` as `dxf_parser.parse_dxf`, so everything after it (guardrails, review, scene) is shared.
Classic image processing, no trained model, so it works on any plan picture today:

* Picture  - PNG/JPEG/WebP/TIFF/BMP, or the first page of a PDF, as grayscale. Dark-mode plans (light walls
             on a dark background) are inverted; uneven lighting (phone photos) is flattened; a slightly
             rotated scan is straightened.
* Walls    - the thickest strokes of the drawing. Their usual width is read from the ink itself; thinner
             strokes (text, furniture, door swings, dimensions) are removed, and what stays is cut into
             straight horizontal, vertical and diagonal pieces. Walls drawn as two thin outlines (hollow)
             are filled in first.
* Openings - gaps between wall pieces. A quarter-circle swing in the gap means a door (two half-width
             swings: a double door); thin lines across the gap inside the wall means a window; an empty
             gap of door size is a doorway; a small one is closed; a very wide one stays open (open plan).
* Scale    - from the door widths (a door is ~0.8 m), else from the wall thickness, or given by the user.
* Rooms    - the enclosed spaces between the walls (with every opening closed), named "Room N" (no text
             reading yet: the AI review with the picture can name them).
* Furniture - optional boxes from the furniture detector (services/furniture_detector.py), placed with
             the same rules as DWG furniture.

Image coordinates (x right, y down) become plan meters (x right, y up), origin at the walls' lower left.
"""

import math
from dataclasses import dataclass, field
from typing import Literal

import cv2
import numpy as np

from app.config import Settings
from app.schemas.building import Building, Point2, Room, Wall
from app.schemas.parse import FURNITURE_CATEGORIES, ParseOptions
from app.services.dxf_parser import (
    ParseError,
    ParseResult,
    _Centerline,
    _extend_to_corners,
    _place_openings,
    _r,
    _snap_endpoints,
)
from app.services.furniture_placement import FurnitureCandidate, place_furniture
from app.services.geometry import MIN_WALL_LENGTH, validate_building

MAX_SIDE = 4000  # px: bigger pictures are scaled down (detail beyond this is noise for walls)
MIN_SIDE = 64
PDF_LONG_SIDE = 3000  # px: a PDF page is rendered this big
DOOR_WIDTH = (
    0.8  # m: a typical door opening (interior 0.7-0.8, entrance 0.9), used to find the scale from the door swings
)
WALL_THICKNESS = 0.15  # m: a typical interior wall, the scale fallback
PLAUSIBLE_EXTENT = (4.0, 200.0)  # m across the walls
DOORWAY = (0.55, 2.6)  # m: an empty gap this wide is a doorway; narrower is closed, wider stays open
MAX_DOOR = 2.6  # m: wider "doors" are not doors
WINDOW = (0.3, 5.0)  # m
MIN_ROOM_AREA = 1.0  # m²

GapKind = Literal["door", "window", "doorway", "solid", "open"]
FurnitureBox = tuple  # (category, x0, y0, x1, y1) or (category, x0, y0, x1, y1, score), image pixels


class ImageReadError(ParseError):
    """The file is not a picture or PDF we can read."""


# --- Reading the picture -------------------------------------------------------------------------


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


def load_plan_image(data: bytes) -> np.ndarray:
    """Grayscale uint8 array (H x W) of a picture or of a PDF's first page, at most MAX_SIDE px across.

    Furniture boxes passed to parse_image must be in this array's pixels.
    """
    if data[:5] == b"%PDF-":
        gray = _render_pdf(data)
    else:
        image = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_UNCHANGED)
        if image is None:
            raise ImageReadError("Not a readable picture. Upload a PNG, JPEG, WebP, TIFF, BMP or PDF floor plan.")
        gray = _to_gray(image)
    if min(gray.shape) < MIN_SIDE:
        raise ImageReadError(f"The picture is too small ({gray.shape[1]} x {gray.shape[0]} px) to read a plan from.")
    if max(gray.shape) > MAX_SIDE:
        k = MAX_SIDE / max(gray.shape)
        gray = cv2.resize(gray, (round(gray.shape[1] * k), round(gray.shape[0] * k)), interpolation=cv2.INTER_AREA)
    return gray


def _to_gray(image: np.ndarray) -> np.ndarray:
    """8-bit grayscale copy of an image of any depth; transparent pixels are put on white."""
    if image.dtype != np.uint8:  # 16-bit PNG/TIFF
        image = cv2.normalize(image, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
    if image.ndim == 2:
        return image
    if image.shape[2] == 4:  # transparent background: put it on white
        alpha = image[:, :, 3:4].astype(np.float32) / 255
        rgb = image[:, :, :3].astype(np.float32) * alpha + 255 * (1 - alpha)
        return cv2.cvtColor(rgb.astype(np.uint8), cv2.COLOR_BGR2GRAY)
    return cv2.cvtColor(image[:, :, :3], cv2.COLOR_BGR2GRAY)


def _render_pdf(data: bytes) -> np.ndarray:
    """The first page of a PDF rendered in grayscale, PDF_LONG_SIDE pixels on its long side.

    Raises ImageReadError for unreadable or empty PDFs.
    """
    import pypdfium2 as pdfium

    try:
        pdf = pdfium.PdfDocument(data)
    except Exception as exc:  # noqa: BLE001 - pdfium raises its own error types
        raise ImageReadError(f"Not a readable PDF ({exc}).") from exc
    try:
        if len(pdf) == 0:
            raise ImageReadError("The PDF has no pages.")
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


# --- Ink, stroke width, deskew -------------------------------------------------------------------


def _normalize(gray: np.ndarray) -> tuple[np.ndarray, bool]:
    """Ink dark on white paper, lighting flattened. Returns (image, was dark mode)."""
    h, w = gray.shape
    band = max(2, min(h, w) // 50)
    border = np.concatenate(
        [gray[:band].ravel(), gray[-band:].ravel(), gray[:, :band].ravel(), gray[:, -band:].ravel()]
    )
    dark = float(np.median(border)) < 110
    image = 255 - gray if dark else gray.copy()
    # Paper estimate: closing (local max) wider than any wall removes the ink and keeps the lighting.
    k = max(15, max(h, w) // 40) | 1
    paper = cv2.morphologyEx(image, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (k, k)))
    paper = cv2.GaussianBlur(paper, (k, k), 0)
    flat = np.clip(image.astype(np.float32) / np.maximum(paper.astype(np.float32), 1) * 255, 0, 255).astype(np.uint8)
    return flat, dark


def _ink(image: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(all ink, strong ink). Strong ink is the darkest level when the drawing has two (black walls and
    text over grey furniture or hatches); walls are looked for there, door swings and glazing in all ink."""
    otsu, _ = cv2.threshold(image, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    threshold = min(max(otsu, 70), 150)
    ink = image < threshold
    values = image[ink]
    if values.size < 100:
        return ink, ink
    split, _ = cv2.threshold(values.reshape(1, -1), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    dark, light = values[values < split], values[values >= split]
    # Two clear levels: the dark one a real share of the ink, well apart from the lighter one.
    if dark.size >= 0.25 * values.size and light.size >= 0.1 * values.size and np.median(light) - np.median(dark) >= 40:
        return ink, image < split
    return ink, ink


def _vertical_runs(mask: np.ndarray) -> np.ndarray:
    """Lengths of the vertical runs of True in every column."""
    padded = np.pad(mask.astype(np.int8), ((1, 1), (0, 0)))
    edges = np.diff(padded, axis=0).T
    return np.flatnonzero(edges == -1) - np.flatnonzero(edges == 1)


def _wall_width(ink: np.ndarray) -> tuple[float, float]:
    """(usual wall width px, length of wall-like strokes px).

    Only long straight strokes count (text, swings and symbols are opened away first); a horizontal stroke's
    width is its vertical run, a vertical one's its horizontal run. Thin lines (dimensions, outlines) are
    skipped; the most common remaining width is the walls'.
    """
    long_side = max(ink.shape)
    length = max(8, long_side // 40)
    mask = ink.astype(np.uint8)
    horizontal = cv2.morphologyEx(mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (length, 1)))
    vertical = cv2.morphologyEx(mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, length)))
    runs = np.concatenate([_vertical_runs(horizontal), _vertical_runs(vertical.T)])
    runs = runs[(runs >= 3) & (runs <= long_side / 15)]
    if runs.size == 0:
        return 0.0, 0.0
    bins = np.bincount(runs).astype(float)
    smooth = np.convolve(bins, np.ones(3), mode="same")
    peak = int(np.argmax(smooth))
    lo, hi = max(3, int(peak * 0.7)), int(math.ceil(peak * 1.45)) + 1
    window = bins[lo:hi]
    width = float(np.average(np.arange(lo, lo + len(window)), weights=window)) if window.sum() else float(peak)
    wall_like = runs[(runs >= 0.5 * width) & (runs <= 3 * width)]
    return width, float(wall_like.size)


def _fill_hollow(ink: np.ndarray) -> np.ndarray:
    """Walls drawn as two thin outlines: fill the long, narrow white slots between them."""
    free = (~ink).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(free, connectivity=4)
    dt = cv2.distanceTransform(free, cv2.DIST_L2, 3)
    h, w = ink.shape
    long_side = max(h, w)
    filled = ink.copy()
    max_dt = np.zeros(count, np.float32)
    np.maximum.at(max_dt, labels.ravel(), dt.ravel())
    for i in range(1, count):
        x, y, bw, bh, area = stats[i]
        if x == 0 or y == 0 or x + bw >= w or y + bh >= h:
            continue  # the outside
        thickness = 2 * float(max_dt[i])
        if thickness < 2 or thickness > long_side / 40:
            continue
        length = area / thickness
        if length >= 6 * thickness and length >= long_side / 30:
            filled[labels == i] = True
    return filled


def _skew_degrees(walls: np.ndarray, width: float) -> float:
    """Dominant line angle (degrees, -45..45) of the wall strokes: how much the picture is rotated."""
    long_side = max(walls.shape)
    lines = cv2.HoughLinesP(
        walls.astype(np.uint8) * 255, 1, math.pi / 720, threshold=max(30, long_side // 20),
        minLineLength=long_side / 10, maxLineGap=max(2, int(width)),
    )  # fmt: skip
    if lines is None:
        return 0.0
    angles, lengths = [], []
    for x1, y1, x2, y2 in lines.reshape(-1, 4):
        angle = math.degrees(math.atan2(y2 - y1, x2 - x1))
        angles.append((angle + 45) % 90 - 45)
        lengths.append(math.hypot(x2 - x1, y2 - y1))
    order = np.argsort(angles)
    cumulative = np.cumsum(np.array(lengths)[order])
    return float(np.array(angles)[order][np.searchsorted(cumulative, cumulative[-1] / 2)])


def _rotate(image: np.ndarray, degrees: float, fill: int) -> tuple[np.ndarray, np.ndarray]:
    """The image rotated about its center by `degrees` (gaps filled with `fill`), and the 2x3 matrix used."""
    h, w = image.shape
    matrix = cv2.getRotationMatrix2D((w / 2, h / 2), degrees, 1.0)
    rotated = cv2.warpAffine(image, matrix, (w, h), flags=cv2.INTER_LINEAR, borderValue=fill)
    return rotated, matrix


# --- Wall pieces ---------------------------------------------------------------------------------


@dataclass
class _Seg:
    """A straight wall piece in image pixels (centerline a -> b, thickness t)."""

    a: tuple[float, float]
    b: tuple[float, float]
    t: float
    id: int = 0

    @property
    def length(self) -> float:
        """Length of the center line in pixels."""
        return math.dist(self.a, self.b)

    @property
    def d(self) -> tuple[float, float]:
        """Unit direction from a to b (zero-length pieces divide by 1 instead)."""
        n = self.length or 1.0
        return ((self.b[0] - self.a[0]) / n, (self.b[1] - self.a[1]) / n)


def _axis_pieces(mask: np.ndarray, min_len: int, max_t: float, min_t: float) -> list[tuple[float, float, float, float]]:
    """Horizontal wall pieces (x0, x1, y_center, thickness) in a mask: long horizontal runs, banded."""
    opened = cv2.morphologyEx(mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (min_len, 1)))
    count, labels, stats, _ = cv2.connectedComponentsWithStats(opened, connectivity=8)
    pieces = []
    for i in range(1, count):
        x, y, w, h, _area = stats[i]
        if w < min_len:
            continue
        sub = labels[y : y + h, x : x + w] == i
        rows = sub.sum(axis=1)
        # A component may hold one wall plus stubs of crossing walls: keep the rows of the main band.
        band = np.flatnonzero(rows >= 0.5 * rows.max())
        # Several separate bands (two parallel walls joined by a crossing wall): split them.
        for group in np.split(band, np.flatnonzero(np.diff(band) > 1) + 1):
            top, bottom = int(group[0]), int(group[-1])
            thickness = bottom - top + 1
            if thickness > max_t or thickness < min_t:
                continue
            cols = sub[top : bottom + 1].mean(axis=0) >= 0.5
            on = np.flatnonzero(cols)
            if on.size == 0:
                continue
            for run in np.split(on, np.flatnonzero(np.diff(on) > 2) + 1):
                if run[-1] - run[0] + 1 >= max(min_len, 2 * thickness):
                    pieces.append(
                        (x + float(run[0]), x + float(run[-1]) + 1, y + (top + bottom + 1) / 2, float(thickness))
                    )
    return pieces


def _wall_pieces(walls: np.ndarray, width: float) -> list[_Seg]:
    """Straight wall pieces in a wall mask whose strokes are about `width` pixels thick.

    Horizontal and vertical runs come first; what they leave is kept as diagonal walls when long and narrow.
    """
    min_len = max(6, int(round(2.5 * width)))
    max_t, min_t = max(3.0 * width, width + 6), max(2.0, 0.45 * width)
    mask = walls.astype(np.uint8)
    segs = [_Seg((x0, y), (x1, y), t) for x0, x1, y, t in _axis_pieces(mask, min_len, max_t, min_t)]
    segs += [_Seg((y, x0), (y, x1), t) for x0, x1, y, t in _axis_pieces(mask.T.copy(), min_len, max_t, min_t)]

    # Diagonal walls: what the straight pieces leave, if long and narrow.
    covered = np.zeros_like(mask)
    for s in segs:
        cv2.fillConvexPoly(covered, _rect(s, pad=2).astype(np.int32), 1)
    rest = (mask & (1 - covered)).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(rest, connectivity=8)
    for i in range(1, count):
        if stats[i][4] < min_len * width * 0.8:
            continue
        ys, xs = np.nonzero(labels == i)
        (cx, cy), (rw, rh), angle = cv2.minAreaRect(np.column_stack([xs, ys]).astype(np.float32))
        length, thickness = max(rw, rh), min(rw, rh)
        if thickness > max_t or thickness < min_t or length < max(min_len, 4 * thickness):
            continue
        a = math.radians(angle if rw >= rh else angle + 90)
        dx, dy = math.cos(a) * length / 2, math.sin(a) * length / 2
        if abs(dx) < 0.2 * length / 2 or abs(dy) < 0.2 * length / 2:
            continue  # nearly straight: leftovers of a straight wall, not a diagonal one
        segs.append(_Seg((cx - dx, cy - dy), (cx + dx, cy + dy), thickness))
    for i, s in enumerate(segs):
        s.id = i
    return segs


def _rect(s: _Seg, pad: float = 0.0, extend: float = 0.0) -> np.ndarray:
    """The four corners of a wall piece's rectangle, grown by `pad` sideways and `extend` at both ends."""
    dx, dy = s.d
    nx, ny = -dy, dx
    h = s.t / 2 + pad
    a = (s.a[0] - dx * extend, s.a[1] - dy * extend)
    b = (s.b[0] + dx * extend, s.b[1] + dy * extend)
    return np.array(
        [(a[0] + nx * h, a[1] + ny * h), (b[0] + nx * h, b[1] + ny * h), (b[0] - nx * h, b[1] - ny * h),
         (a[0] - nx * h, a[1] - ny * h)]
    )  # fmt: skip


# --- Gaps: doors, windows, doorways --------------------------------------------------------------


@dataclass
class _Gap:
    """A gap between the end of a wall piece and the next one, and what fills it (door, window, opening)."""

    seg: _Seg
    at_b: bool  # the gap starts at seg.b (else at seg.a)
    partner: _Seg
    collinear: bool
    p: tuple[float, float]  # jamb at seg's end
    q: tuple[float, float]  # the other jamb
    kind: GapKind = "solid"
    width_px: float = 0.0
    details: dict = field(default_factory=dict)


def _find_gaps(segs: list[_Seg], max_gap: float) -> list[_Gap]:
    """For each wall end, the nearest wall straight ahead (collinear piece or a crossing wall's face)."""
    gaps: list[_Gap] = []
    seen: set[tuple[int, int]] = set()
    for s in segs:
        for at_b in (True, False):
            end = s.b if at_b else s.a
            d = s.d if at_b else (-s.d[0], -s.d[1])
            best: tuple[float, _Seg, bool] | None = None
            for o in segs:
                if o is s:
                    continue
                od = o.d
                sin = d[0] * od[1] - d[1] * od[0]
                if abs(sin) < 0.05:  # parallel: same line?
                    off = (o.a[0] - end[0]) * -d[1] + (o.a[1] - end[1]) * d[0]
                    if abs(off) > max(s.t, o.t) / 2:
                        continue
                    ta = (o.a[0] - end[0]) * d[0] + (o.a[1] - end[1]) * d[1]
                    tb = (o.b[0] - end[0]) * d[0] + (o.b[1] - end[1]) * d[1]
                    near, far = min(ta, tb), max(ta, tb)
                    if far <= 0:
                        continue
                    distance = max(near, 0.0)
                    if distance <= max_gap and (best is None or distance < best[0]):
                        best = (distance, o, True)
                else:  # crossing wall: distance from the end to its near face
                    denom = d[0] * od[1] - d[1] * od[0]
                    wx, wy = o.a[0] - end[0], o.a[1] - end[1]
                    t = (wx * od[1] - wy * od[0]) / denom  # along d to o's centerline
                    u = (wx * d[1] - wy * d[0]) / denom  # along o
                    if not (-o.t / 2 - 1 <= u <= o.length + o.t / 2 + 1):
                        continue
                    face = t - o.t / 2 / abs(sin)
                    if t <= 0 or face > max_gap:
                        continue
                    distance = max(face, 0.0)
                    if best is None or distance < best[0]:
                        best = (distance, o, False)
            if best is None:
                continue
            distance, o, collinear = best
            if collinear:
                key = (min(s.id, o.id), max(s.id, o.id))
                if key in seen:
                    continue
                seen.add(key)
            q = (end[0] + d[0] * distance, end[1] + d[1] * distance)
            gaps.append(_Gap(s, at_b, o, collinear, end, q, width_px=distance))
    return gaps


def _sample(mask: np.ndarray, x: float, y: float) -> bool:
    """Is the mask set at the pixel nearest (x, y)? False outside the image."""
    xi, yi = int(round(x)), int(round(y))
    return 0 <= yi < mask.shape[0] and 0 <= xi < mask.shape[1] and bool(mask[yi, xi])


def _arc_score(thin: np.ndarray, hinge, toward, normal, radius: float) -> float:
    """Share of a quarter circle (hinge, radius, from `toward` turning to `normal`) that has ink on it.
    The leaf may be a little narrower or wider than the gap: radii 76-106 % are tried, every ~2 px."""
    radii = np.arange(0.76, 1.06 + 1e-9, max(0.01, 2.0 / max(radius, 1.0))) * radius
    hits = total = 0
    for deg in range(12, 80, 4):
        a = math.radians(deg)
        ux = math.cos(a) * toward[0] + math.sin(a) * normal[0]
        uy = math.cos(a) * toward[1] + math.sin(a) * normal[1]
        total += 1
        if any(_sample(thin, hinge[0] + r * ux, hinge[1] + r * uy) for r in radii):
            hits += 1
    return hits / total if total else 0.0


def _glazing(gap: _Gap, lines: np.ndarray) -> float:
    """Share of the gap with ink inside the wall's band (window glazing lines, a sill)."""
    p, g = gap.p, gap.width_px
    d = ((gap.q[0] - p[0]) / g, (gap.q[1] - p[1]) / g)
    n = (-d[1], d[0])
    h = gap.seg.t / 2
    steps = max(4, int(g * 0.7))
    covered = 0
    for i in range(steps):
        u = g * (0.15 + 0.7 * i / max(1, steps - 1))
        base = (p[0] + d[0] * u, p[1] + d[1] * u)
        if any(_sample(lines, base[0] + n[0] * v, base[1] + n[1] * v) for v in np.arange(-h - 1, h + 1.01, 1.0)):
            covered += 1
    return covered / steps


def _classify_gap(gap: _Gap, thin: np.ndarray, lines: np.ndarray) -> None:
    """door (swing), window (glazing across the gap), doorway (empty, between two wall pieces in line) or
    open (empty, next to a crossing wall: usually the space beside a short wall stub or furniture)."""
    p, q, g = gap.p, gap.q, gap.width_px
    if g < 3:
        gap.kind = "solid"
        return
    d = ((q[0] - p[0]) / g, (q[1] - p[1]) / g)
    n = (-d[1], d[0])
    # Door: a quarter-circle swing hinged at either jamb on the wall's face, on either side (or two half
    # swings: a double door).
    h = gap.seg.t / 2

    def face(point, side):
        """The point on the wall's face, on side +1 or -1 of the center line."""
        return (point[0] + n[0] * side * h, point[1] + n[1] * side * h)

    back = (-d[0], -d[1])
    single = max(
        _arc_score(thin, face(hinge, side), toward, (n[0] * side, n[1] * side), g)
        for hinge, toward in ((p, d), (q, back))
        for side in (1, -1)
    )
    double = max(
        min(_arc_score(thin, face(p, side), d, (n[0] * side, n[1] * side), g / 2),
            _arc_score(thin, face(q, side), back, (n[0] * side, n[1] * side), g / 2))
        for side in (1, -1)
    )  # fmt: skip
    glazing = _glazing(gap, lines)
    gap.details = {"swing": round(single, 2), "double": round(double, 2), "glazing": round(glazing, 2)}
    if single >= 0.8 or (glazing < 0.7 and (single >= 0.6 or double >= 0.6)):
        gap.kind = "door"
    elif glazing >= 0.7:
        gap.kind = "window"
    else:
        gap.kind = "doorway" if gap.collinear else "open"


# --- Scale ---------------------------------------------------------------------------------------


def _scale(segs: list[_Seg], gaps: list[_Gap], given: float | None) -> tuple[float, str]:
    """Pixels per meter, and where it came from."""
    if given:
        return given, "given"
    xs = [v for s in segs for v in (s.a[0], s.b[0])]
    ys = [v for s in segs for v in (s.a[1], s.b[1])]
    extent = max(max(xs) - min(xs), max(ys) - min(ys))
    doors = sorted(g.width_px for g in gaps if g.kind == "door" and g.details.get("swing", 0) >= 0.6)
    lengths = np.array([s.length for s in segs])
    thick = np.array([s.t for s in segs])
    order = np.argsort(thick)
    cumulative = np.cumsum(lengths[order])
    wall_t = float(thick[order][np.searchsorted(cumulative, 0.3 * cumulative[-1])])
    if len(doors) >= 2 or (doors and len(segs) < 12):
        ppm, source = float(np.median(doors)) / DOOR_WIDTH, "doors"
    else:
        ppm, source = wall_t / WALL_THICKNESS, "walls"
    lo, hi = extent / PLAUSIBLE_EXTENT[1], extent / PLAUSIBLE_EXTENT[0]
    if not lo <= ppm <= hi:
        ppm, source = min(max(ppm, lo), hi), f"{source}, clamped"
    return ppm, source


# --- Rooms ---------------------------------------------------------------------------------------


def _rooms(walls: list[Wall], shape: tuple[int, int], to_px, to_plan, ppm: float) -> list[Room]:
    """Enclosed spaces: everything not reachable from the picture's edge once every wall (and opening) is solid."""
    h, w = shape
    solid = np.zeros((h, w), np.uint8)
    for wall in walls:
        a, b = to_px(wall.start), to_px(wall.end)
        seg = _Seg(a, b, max(2.0, wall.thickness * ppm))
        cv2.fillConvexPoly(solid, np.round(_rect(seg, pad=0.5, extend=seg.t / 2)).astype(np.int32), 1)
    free = (1 - solid).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(free, connectivity=4)
    rooms: list[Room] = []
    min_area = MIN_ROOM_AREA * ppm * ppm
    found = []
    for i in range(1, count):
        x, y, bw, bh, area = stats[i]
        if x == 0 or y == 0 or x + bw >= w or y + bh >= h or area < min_area:
            continue
        component = (labels[y : y + bh, x : x + bw] == i).astype(np.uint8)
        # Thin slivers (between parallel wall pieces) are not rooms.
        # Padded: distanceTransform counts the array's edge as far away, not as a wall.
        dt = cv2.distanceTransform(np.pad(component, 1), cv2.DIST_L2, 3)[1:-1, 1:-1]
        if 2 * float(dt.max()) < 0.6 * ppm:
            continue
        contours, _ = cv2.findContours(component, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        contour = max(contours, key=cv2.contourArea)
        poly = cv2.approxPolyDP(contour, max(1.0, 0.05 * ppm), True)[:, 0, :]
        if len(poly) < 3:
            continue
        cy, cx = np.unravel_index(int(np.argmax(dt)), dt.shape)
        found.append(([to_plan((x + px, y + py)) for px, py in poly], to_plan((x + cx, y + cy)), y, x))
    found.sort(key=lambda f: (f[2], f[3]))  # top to bottom, left to right as in the picture
    for polygon, label, _, _ in found:
        if _signed_area(polygon) < 0:
            polygon.reverse()
        rooms.append(
            Room(
                id=f"room_{len(rooms) + 1}",
                name=f"Room {len(rooms) + 1}",
                polygon=[_r(p) for p in polygon],
                label_position=_r(label),
            )  # fmt: skip
        )
    return rooms


def _signed_area(polygon: list[Point2]) -> float:
    """Signed area of a polygon (shoelace formula): positive when counter-clockwise."""
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(polygon, polygon[1:] + polygon[:1], strict=True)) / 2


# --- Public entry point --------------------------------------------------------------------------


def parse_image(
    data: bytes | np.ndarray,
    options: ParseOptions,
    settings: Settings,
    *,
    pixels_per_meter: float | None = None,
    furniture_boxes: list[FurnitureBox] | None = None,
) -> ParseResult:
    """Build a building model from a floor plan picture (bytes of a PNG/JPEG/PDF..., or load_plan_image's array).

    `pixels_per_meter` (in load_plan_image's pixels) skips the scale guess. `furniture_boxes`:
    (category, x0, y0, x1, y1[, score]) in the same pixels, e.g. from the furniture detector.
    """
    gray = load_plan_image(data) if isinstance(data, bytes | bytearray) else data
    if gray.ndim != 2 or gray.dtype != np.uint8:
        raise ImageReadError("Expected a grayscale uint8 image.")
    warnings: list[str] = []
    image, dark = _normalize(gray)
    ink, strong = _ink(image)
    width, wall_length = _wall_width(strong)
    hollow = wall_length < max(ink.shape)
    if hollow:  # no filled walls: maybe outlined ones
        filled = _fill_hollow(strong)
        filled_width, filled_length = _wall_width(filled)
        if filled_length > wall_length:
            strong, width, wall_length = filled, filled_width, filled_length
        else:
            hollow = False
    if width < 3 or wall_length < max(ink.shape) / 4:
        raise ParseError(
            "No walls found in the picture. Walls should be drawn as thick dark lines (or light lines on a dark "
            "background)."
        )
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (max(2, int(width * 0.55)),) * 2)

    def wall_mask(strong_ink: np.ndarray) -> np.ndarray:
        """Ink thick enough to be wall: thin lines are opened away with a kernel about half a wall wide."""
        return cv2.morphologyEx(strong_ink.astype(np.uint8), cv2.MORPH_OPEN, kernel).astype(bool)

    walls_mask = wall_mask(strong)
    skew = _skew_degrees(walls_mask, width)
    matrix = np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
    if 0.2 <= abs(skew) <= 20:
        image, matrix = _rotate(image, skew, 255)
        ink, strong = _ink(image)
        if hollow:
            strong = _fill_hollow(strong)
        walls_mask = wall_mask(strong)
        warnings.append(f"The picture was rotated {skew:.1f}° to straighten the walls.")
    else:
        skew = 0.0

    segs = _wall_pieces(walls_mask, width)
    if len(segs) < 3:
        raise ParseError("Fewer than 3 walls found in the picture. Is it a floor plan?")
    # Thin ink: lines (door swings, glazing), not walls or filled shapes (furniture, hatches).
    blobs = cv2.morphologyEx(ink.astype(np.uint8), cv2.MORPH_OPEN, np.ones((max(3, int(0.4 * width)),) * 2, np.uint8))
    thick = cv2.dilate(walls_mask.astype(np.uint8) | blobs, np.ones((3, 3), np.uint8)).astype(bool)
    thin = cv2.dilate((ink & ~thick).astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    max_gap = min(22 * width, max(ink.shape) / 3)
    gaps = _find_gaps(segs, max_gap)
    # Glazing is looked for in all ink: a gap holds no wall piece, and in outlined (hollow) plans the
    # window's own outline may have been filled like a wall.
    for gap in gaps:
        _classify_gap(gap, thin, ink | strong)

    ppm, scale_source = _scale(segs, gaps, pixels_per_meter * _scale_of(matrix) if pixels_per_meter else None)
    for gap in gaps:
        meters = gap.width_px / ppm
        if gap.width_px <= max(3.0, 0.6 * gap.seg.t):
            gap.kind = "solid"
        elif gap.kind == "door" and meters > MAX_DOOR:
            gap.kind = "open"
        elif gap.kind == "window" and not WINDOW[0] <= meters <= WINDOW[1]:
            gap.kind = "doorway" if meters < WINDOW[0] else "open"
        if gap.kind == "doorway":
            gap.kind = "solid" if meters < DOORWAY[0] else "open" if meters > DOORWAY[1] else "door"

    # Pixels -> plan meters (y up), origin at the walls' lower left.
    xs = [v for s in segs for v in (s.a[0], s.b[0])]
    ys = [v for s in segs for v in (s.a[1], s.b[1])]
    x0, y1 = min(xs), max(ys)

    def to_plan(p) -> Point2:
        """Image pixels to plan meters, y up, origin at the walls' lower left."""
        return ((p[0] - x0) / ppm, (y1 - p[1]) / ppm)

    def to_px(p: Point2) -> tuple[float, float]:
        """Plan meters back to image pixels (inverse of to_plan)."""
        return (p[0] * ppm + x0, y1 - p[1] * ppm)

    # Join the pieces across closed gaps and openings; extend ends up to the wall they meet.
    group = list(range(len(segs)))

    def root(i: int) -> int:
        """Root of piece i's group, halving the path on the way."""
        while group[i] != i:
            group[i] = group[group[i]]
            i = group[i]
        return i

    ends: dict[tuple[int, bool], tuple[float, float]] = {}
    openings: list[tuple[str, list[Point2]]] = []
    for gap in gaps:
        if gap.kind == "open":
            continue
        if gap.collinear:
            group[root(gap.seg.id)] = root(gap.partner.id)
        else:
            ends[(gap.seg.id, gap.at_b)] = gap.q
        if gap.kind in ("door", "window"):
            openings.append((gap.kind, [to_plan(gap.p), to_plan(gap.q)]))
    for (sid, at_b), q in ends.items():
        s = segs[sid]
        if at_b:
            s.b = q
        else:
            s.a = q
    members: dict[int, list[_Seg]] = {}
    for s in segs:
        members.setdefault(root(s.id), []).append(s)
    centerlines = []
    for pieces in members.values():
        base = max(pieces, key=lambda s: s.length)
        d = base.d
        ts = [((p[0] - base.a[0]) * d[0] + (p[1] - base.a[1]) * d[1]) for s in pieces for p in (s.a, s.b)]
        a = (base.a[0] + d[0] * min(ts), base.a[1] + d[1] * min(ts))
        b = (base.a[0] + d[0] * max(ts), base.a[1] + d[1] * max(ts))
        thickness = sum(s.t * s.length for s in pieces) / max(sum(s.length for s in pieces), 1e-6)
        centerlines.append(_Centerline(to_plan(a), to_plan(b), thickness / ppm))
    _extend_to_corners(centerlines)
    _snap_endpoints(centerlines)
    centerlines = [c for c in centerlines if c.length >= MIN_WALL_LENGTH]
    if not centerlines:
        raise ParseError("No walls found in the picture.")
    # Origin at the joined walls' lower left (as for drawings); the pixel mapping follows.
    mx = min(min(c.a[0], c.b[0]) for c in centerlines)
    my = min(min(c.a[1], c.b[1]) for c in centerlines)
    for c in centerlines:
        c.a, c.b = (c.a[0] - mx, c.a[1] - my), (c.b[0] - mx, c.b[1] - my)
    openings = [(kind, [(p[0] - mx, p[1] - my) for p in points]) for kind, points in openings]
    x0, y1 = x0 + mx * ppm, y1 - my * ppm

    ceiling = options.ceiling_height or settings.default_ceiling_height
    walls = [
        Wall(
            id=f"wall_{i}",
            start=_r(c.a),
            end=_r(c.b),
            thickness=round(min(max(c.thickness, 0.05), 1.0), 4),
            height=ceiling,
        )  # fmt: skip
        for i, c in enumerate(centerlines, start=1)
    ]
    _place_openings(walls, openings, options, settings, warnings)
    rooms = _rooms(walls, image.shape, to_px, to_plan, ppm)

    furniture, unresolved_boxes = [], 0
    if furniture_boxes and options.place_furniture:
        candidates = []
        for box in furniture_boxes:
            category, bx0, by0, bx1, by1 = box[:5]
            if category not in FURNITURE_CATEGORIES:
                unresolved_boxes += 1
                continue
            corners = [(bx0, by0), (bx1, by0), (bx1, by1), (bx0, by1)]
            points = [to_plan(tuple(matrix @ np.array([cx, cy, 1.0]))) for cx, cy in corners]
            candidates.append(
                FurnitureCandidate(
                    block=f"detected {category}", layer="image", category=category, matched_by="detector", points=points
                )  # fmt: skip
            )
        furniture = place_furniture(candidates, walls, warnings)
        if unresolved_boxes:
            warnings.append(f"Ignored {unresolved_boxes} detected furniture boxes with unknown categories.")

    building = Building(ceiling_height=ceiling, walls=walls, rooms=rooms, furniture=furniture)
    for problem in validate_building(building):
        warnings.append(f"Validation: {problem.message}")
    if scale_source.startswith("walls"):
        warnings.append(
            "No door swings to measure the scale from: sizes are estimated from the wall thickness. Give the "
            "picture's scale for exact sizes."
        )

    wall_xs = [p[0] for w in walls for p in (w.start, w.end)]
    wall_ys = [p[1] for w in walls for p in (w.start, w.end)]
    stats = {
        "source": "image",
        "detectedUnits": "pixels",
        "unitFactor": None,
        "pixelsPerMeter": round(ppm, 4),
        "scaleSource": scale_source,
        "image": {
            "width": int(gray.shape[1]),
            "height": int(gray.shape[0]),
            "darkMode": dark,
            "hollowWalls": hollow,
            "rotatedDegrees": round(skew, 2),
            "wallWidthPx": round(width, 2),
        },  # fmt: skip
        "pixelOrigin": [round(x0, 3), round(y1, 3)],  # plan (0, 0) in the straightened picture
        "planOrigin": None,
        "wallStyle": "image",
        "extent": [round(max(wall_xs, default=0), 3), round(max(wall_ys, default=0), 3)],
        "wallCount": len(walls),
        "windowCount": sum(o.type == "window" for w in walls for o in w.openings),
        "doorCount": sum(o.type == "door" for w in walls for o in w.openings),
        "roomCount": len(rooms),
        "furnitureCount": len(furniture),
        "unresolvedFurnitureBlocks": [],
        "gaps": {kind: sum(g.kind == kind for g in gaps) for kind in ("door", "window", "solid", "open")},
    }
    return ParseResult(building=building, warnings=warnings, stats=stats)


def _scale_of(matrix: np.ndarray) -> float:
    """Uniform scale factor of a 2x3 similarity transform."""
    return float(math.hypot(matrix[0, 0], matrix[1, 0]))


def straightened(gray: np.ndarray, stats: dict) -> np.ndarray:
    """The picture as parse_image measured it (normalized, straightened): for drawing the review image."""
    image, _ = _normalize(gray)
    degrees = (stats.get("image") or {}).get("rotatedDegrees") or 0.0
    return _rotate(image, degrees, 255)[0] if degrees else image


def render_source(gray: np.ndarray, stats: dict, crop: tuple[float, float, float, float], long_side: int) -> bytes:
    """PNG of the picture inside `crop` (plan meters), `long_side` px across: the review's 'drawing.png'."""
    image = straightened(gray, stats)
    ppm = stats["pixelsPerMeter"]
    ox, oy = stats["pixelOrigin"]
    x0, y0, x1, y1 = crop
    left, right = int(max(0, ox + x0 * ppm)), int(min(image.shape[1], ox + x1 * ppm))
    top, bottom = int(max(0, oy - y1 * ppm)), int(min(image.shape[0], oy - y0 * ppm))
    part = image[top:bottom, left:right] if right > left and bottom > top else image
    k = long_side / max(part.shape)
    part = cv2.resize(part, (max(1, round(part.shape[1] * k)), max(1, round(part.shape[0] * k))),
                      interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_LINEAR)  # fmt: skip
    ok, png = cv2.imencode(".png", part)
    if not ok:
        raise ImageReadError("Could not encode the picture.")
    return png.tobytes()

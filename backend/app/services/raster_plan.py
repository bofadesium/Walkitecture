"""Image / PDF floor plan -> canonical building model (walls with doors and windows, rooms, furniture).

The same `ParseResult` as `dxf_parser.parse_dxf`, so everything after it (guardrails, review, scene) is shared.
Classic image processing, no trained model, so it works on any plan picture today:

* Picture  - PNG/JPEG/WebP/TIFF/BMP, or the first page of a PDF, as grayscale (plan_image.py). Light lines on
             a dark or colored page are inverted, what is around a sheet of paper and the shadows on it are taken
             away, and a photo from the side is straightened (raster_page.py), as is a scan that is a little
             rotated. A small picture is enlarged.
* Walls    - thick strokes, gray areas, two lines each, or areas with a pattern of lines in them. These ways
             are tried one after the other, and the one that gives the most of a plan is taken. How thick
             walls are is read from the ink itself (raster_walls.py, raster_outlines.py, raster_hatch.py). What
             looks like a wall and is none is taken away: furniture, open doors, a frame around the page
             (raster_strays.py). Then all of this once more, with only the plan in the picture.
* Openings - gaps between wall pieces (raster_gaps.py). A quarter-circle swing in the gap (raster_swings.py) means a
             door (two half-width swings: a double door); a line across the gap inside the wall means a window; an
             empty gap of door size is a doorway; a small one is closed; a very wide one stays open (open
             plan). A door that fills a hallway and the slanted windows of a bay have no gap of their own:
             raster_posts.py and raster_bays.py make one. Then the rooms on both sides of a gap tell a
             sliding door from a window, and a window that is drawn as an empty gap from a doorway
             (raster_rooms.py).
* Scale    - from the door widths (most doors are 0.7 to 0.9 m wide), else from the doorways and the wall
             thickness, or given by the user.
* Rooms    - the enclosed spaces between the walls (with every opening closed), named "Room N" (no text
             reading yet: the AI review with the picture can name them).

The furniture comes after that (furniture_detector.py): its detector has to know where the plan is, and how large.

Image coordinates (x right, y down) become plan meters (x right, y up), origin at the walls' lower left.
"""

import logging
import math
import sys
import tempfile
from collections.abc import Iterable
from dataclasses import replace
from pathlib import Path
from typing import NamedTuple

import cv2
import numpy as np

from app.config import Settings
from app.schemas.building import Building, Point2, Room, Wall
from app.schemas.parse import ParseOptions
from app.services import plan_image, raster_page, sandbox
from app.services.double_lines import Centerline
from app.services.drawn_doors import hang_as_drawn
from app.services.dxf_parser import (
    ParseError,
    ParseResult,
    _extend_to_corners,
    _place_openings,
    _r,
    _snap_endpoints,
)
from app.services.geometry import MIN_WALL_LENGTH, validate_building
from app.services.raster_bays import cut_at_bays, with_bays
from app.services.raster_gaps import Gap, Neighbors, classify, join, measure, mend, more_doors, no_small_doors
from app.services.raster_hatch import patterned_walls, slanted_walls
from app.services.raster_lines import lines_of
from app.services.raster_outlines import THICKEST, VERY_THICK, outlined_walls
from app.services.raster_posts import lengthen, posts
from app.services.raster_rooms import is_no_plan, looks_right, plan_area, settle_by_rooms
from app.services.raster_strays import beside_plan, frame, islands, leaves_of, lining, loose
from app.services.raster_walls import Piece, Widths, covered, drawn, line_width, wall_mask, wall_pieces, wall_widths

logger = logging.getLogger(__name__)

DECODE_TIMEOUT_S = 60.0  # the biggest allowed picture takes a few seconds
DOOR_WIDTH = 0.8  # m: a typical door, used to find the scale from the door swings
DOOR_WIDTHS = ((0.62, 0.05), (0.72, 0.25), (0.8, 0.35), (0.9, 0.3), (1.0, 0.05))  # m, and how common each is
LIKE_A_DOOR = (0.55, 1.4)  # m: anything narrower or wider doesn't help to find the scale
TINY = 25  # px: a door that isn't larger than a letter may be anything
WALL_THICKNESS = 0.15  # m: a typical interior wall, the scale fallback
PLAUSIBLE_EXTENT = (4.0, 200.0)  # m across the walls
DOORWAY = (0.55, 2.6)  # m: an empty gap this wide is a doorway; narrower is closed, wider stays open
MAX_DOOR = 2.6  # m: wider "doors" are not doors
WINDOW = (0.3, 5.0)  # m
MIN_ROOM_AREA = 1.0  # m²
GRAY = (90, 216)  # neither black nor white
FAINT = 45  # darker than the paper beside it: a thin line, which is no more than gray in a small picture
FAINTER = 22  # the rest of such a line: a blurry one isn't as dark everywhere
SHADE = 12  # how much the shade of an evenly gray area may differ
WALLS = (0.025, 0.25)  # of the picture's area: a shade of gray that walls may be drawn in
THIN = 1 / 150  # of the picture's longer side: where all strokes are that thin, they are no walls
PLAN = 0.4  # of the area that anything is drawn in: enough for the rooms of a plan
SURE = 1.0  # what raster_rooms.looks_right says of the right walls, where doors are drawn with their swing
HATCHED = 0.4  # and where walls are hatched, too: hardly anything else is
PLAIN = 0.25  # and where they aren't: 0.2 or less for other lines
FRAMED = 0.25  # of the area inside a line around everything else: where less is drawn, that line is a wall
SMALLEST = 0.05  # of the area inside a frame around the page: the plan is larger
MOST_PIECES = 3000  # pieces of wall: a floor with 400 rooms has 700
CHECKED = 250  # gaps: enough to see whether there are any doors in them
MANY = 800  # pieces of wall: where there are more, the lines of a hatch aren't closed yet
CLEARER = 1.15  # times as likely: walls that need larger gaps between lines closed. These may be in furniture, too
CERTAIN = 5  # what looks_right says of walls that nothing else was joined with. More than that is no better
REST = 0.01  # of the ink: so little of it may be left over where nothing but walls is drawn
SKETCH = 1000  # px: the longer side of the copy that tells how much a picture is turned
ZOOMED = 1600  # px: the longer side of a picture is made this long, if it is shorter
MAX_ZOOM = 3.0
MARGIN = 0.1  # of the plan's size: how much of the page around it is looked at, too
MOST = 0.9  # of the picture: where the plan fills more of it, there is no need to look closer
ABOUT = 0.7  # as likely as before: a closer look is better than the first one

NO_WALLS = (
    "No walls found in the picture. It works with walls drawn as thick lines, as gray or hatched areas or as two lines "
    "each. If they are, try a larger or sharper picture."
)


class ImageReadError(ParseError):
    """The file is not a picture or PDF we can read."""


# --- Reading the picture -------------------------------------------------------------------------


def load_plan_image(data: bytes) -> np.ndarray:
    """Grayscale uint8 array (H x W) of a picture or of a PDF's first page, at most plan_image.MAX_SIDE px across.

    Decodes in this process: for files we trust (scripts, tests). Uploads go through read_plan_image. Furniture
    boxes passed to parse_image must be in this array's pixels.
    """
    try:
        return plan_image.load(data)
    except plan_image.UnreadableImage as exc:
        raise ImageReadError(str(exc)) from exc


async def read_plan_image(data: bytes, settings: Settings) -> np.ndarray:
    """load_plan_image for an uploaded file: decoded in the sandbox, away from the server and its secrets."""
    with tempfile.TemporaryDirectory(prefix="walkitecture-") as tmp:
        source, target = Path(tmp) / "input", Path(tmp) / "output"
        source.write_bytes(data)
        try:
            done = await sandbox.run(
                [sys.executable, "-I", plan_image.__file__, str(source), str(target)], Path(tmp), settings,
                seconds=DECODE_TIMEOUT_S, readable=[Path(plan_image.__file__)],
                env={"OPENCV_IO_MAX_IMAGE_PIXELS": str(plan_image.MAX_PIXELS), "OPENBLAS_NUM_THREADS": "1"},
            )  # fmt: skip
        except sandbox.SandboxTimeout as exc:
            raise ImageReadError("The picture took too long to read. Export it at a lower resolution.") from exc
        output = sandbox.read_output(target)
    if done.returncode == plan_image.UNREADABLE:
        raise ImageReadError(output.decode("utf-8", errors="replace")[:500])
    if done.returncode != 0:
        logger.warning("Reading a picture failed (exit code %s): %s", done.returncode, done.log)
        raise ImageReadError("The picture could not be read: the file may be damaged or too large.")
    return _gray_from(output)


def _gray_from(output: bytes) -> np.ndarray:
    """The array in plan_image.py's output. Checked, since a crafted file may have written it."""
    size = plan_image.HEADER.size
    height, width = plan_image.HEADER.unpack(output[:size]) if len(output) >= size else (0, 0)
    plausible = plan_image.MIN_SIDE <= min(height, width) and max(height, width) <= plan_image.MAX_SIDE
    if not plausible or len(output) != size + height * width:
        raise ImageReadError("The picture could not be read: the file may be damaged.")
    return np.frombuffer(output, np.uint8, offset=size).reshape(height, width).copy()


# --- Ink, stroke width, deskew -------------------------------------------------------------------


def _normalize(gray: np.ndarray) -> tuple[np.ndarray, bool]:
    """Ink dark on white paper, with nothing around it and no shadow on it. Returns (image, was light on dark)."""
    dark = raster_page.is_light_on_dark(gray)
    return raster_page.on_white_paper(255 - gray if dark else gray), dark


class _Ink(NamedTuple):
    """A picture, and what is drawn in it, as masks."""

    image: np.ndarray
    all: np.ndarray  # lines and dark areas: door swings and glass are looked for there
    strong: np.ndarray  # the darkest ones, where there are two kinds, such as black walls and dark gray furniture
    light: np.ndarray | None = None  # and with gray areas, if there are any: walls may be drawn like that
    edge: float = 0.0  # how thick the line around the gray areas is, if there is one


def _ink(image: np.ndarray, zoom: float) -> _Ink:
    """The ink of a picture. `zoom`: how much it was enlarged."""
    otsu, _ = cv2.threshold(image, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    ink, light, edge = _with_lines(image, image < min(max(otsu, 70), 190), zoom), None, 0.0
    # Only areas count: thin lines and the edges of a blurred picture are lighter than the ink they are drawn with.
    square = np.ones((3, 3), np.uint8)
    even = cv2.dilate(image, square) - cv2.erode(image, square) < 40
    shades = np.convolve(np.bincount(image[even], minlength=256), np.ones(2 * SHADE + 1), "same") / image.size
    gray = GRAY[0] + int(np.argmax(shades[GRAY[0] : GRAY[1]]))
    if WALLS[0] <= shades[gray] <= WALLS[1]:
        light = image < (gray + 255) / 2
        areas = (even & (cv2.absdiff(image, gray) <= SHADE)).astype(np.uint8)
        areas = cv2.dilate(cv2.morphologyEx(areas, cv2.MORPH_OPEN, square), square)
        ink = ink & ~areas.astype(bool)
        around = cv2.dilate(areas, np.ones((5, 5), np.uint8)) > areas
        edge = line_width(ink) if around.any() and ink[around].mean() > 0.5 else 0.0
    values = image[ink & even]
    if values.size < 100:
        return _Ink(image, ink, ink, light, edge)
    split, _ = cv2.threshold(values.reshape(1, -1), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    dark, bright = values[values < split], values[values >= split]
    # Two clear levels: the dark one a real share of the ink, well apart from the lighter one.
    two = dark.size >= 0.25 * values.size and bright.size >= 0.1 * values.size
    strong = image < split if two and np.median(bright) - np.median(dark) >= 40 else ink
    return _Ink(image, ink, strong, light, edge)


def _with_lines(image: np.ndarray, dark: np.ndarray, zoom: float) -> np.ndarray:
    """The dark parts of a picture, and its thin lines, which may be no more than gray: they are darker than what is on
    both sides of them. The narrow space between two lines isn't, even where they are blurred."""
    h, w = image.shape
    darker = np.zeros_like(image)
    for far in {2, round(2 * zoom)}:
        aside = max(1, round(0.7 * far))
        around = cv2.copyMakeBorder(image, far, far, far, far, cv2.BORDER_REPLICATE)
        for dx, dy in ((far, 0), (0, far), (aside, aside), (aside, -aside)):
            one, other = (around[far + y : far + y + h, far + x : far + x + w] for x, y in ((dx, dy), (-dx, -dy)))
            darker = cv2.max(darker, cv2.subtract(cv2.min(one, other), image))
    count, labels = cv2.connectedComponents((dark | (darker > FAINTER)).astype(np.uint8), connectivity=8)
    clear = np.zeros(count, bool)
    clear[labels[dark | (darker > FAINT)]] = True
    clear[0] = False
    return clear[labels]


def _skew_degrees(ink: np.ndarray) -> float:
    """How much the picture is turned (degrees, -45..45): the direction of most long lines, and then exactly the one in
    which most of the ink lies in the same rows and columns of pixels."""
    mask = ink.astype(np.uint8)
    sides = mask & ~cv2.erode(mask, np.ones((3, 3), np.uint8))  # a line may run through a thick wall at any angle
    if (small := SKETCH / max(ink.shape)) < 1:
        sides = (cv2.resize(sides * 255, None, fx=small, fy=small, interpolation=cv2.INTER_AREA) > 60).astype(np.uint8)
    long_side = max(sides.shape)
    lines = cv2.HoughLinesP(
        sides * 255, 1, math.pi / 720, threshold=max(30, long_side // 20), minLineLength=long_side / 10, maxLineGap=3
    )
    if lines is None or len(lines) == 0:
        return 0.0
    dx, dy = (lines.reshape(-1, 4)[:, 2:] - lines.reshape(-1, 4)[:, :2]).T
    angles = (np.degrees(np.arctan2(dy, dx)) + 45) % 90 - 45
    order = np.argsort(angles)
    lengths = np.cumsum(np.hypot(dx, dy)[order])
    about = float(angles[order][np.searchsorted(lengths, lengths[-1] / 2)])
    y, x = (values.astype(np.float32) for values in np.nonzero(sides))

    def in_rows(degrees: float) -> float:
        """The more of the ink is in a few rows and columns, the larger."""
        cos, sin = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
        rows, columns = y * cos - x * sin, x * cos + y * sin
        return sum(float((np.bincount((at - at.min()).astype(int)) ** 2.0).sum()) for at in (rows, columns))

    tries = [about + step / 10 for step in sorted(range(-8, 9), key=abs)]
    return max(tries, key=in_rows)


class _View(NamedTuple):
    """How a picture is made straight."""

    matrix: np.ndarray  # 3x3, from its pixels to those of the straight one
    size: tuple[int, int]  # width and height of the straight one: all of the picture fits
    rotated: float = 0.0  # degrees
    tilted: float = 0.0  # degrees between looking straight down and how the photo was taken

    def of(self, image: np.ndarray) -> np.ndarray:
        """The straight picture, with white paper around it."""
        if np.array_equal(self.matrix[2], (0, 0, 1)):
            return cv2.warpAffine(image, self.matrix[:2], self.size, flags=cv2.INTER_LINEAR, borderValue=255)
        return cv2.warpPerspective(image, self.matrix, self.size, flags=cv2.INTER_LINEAR, borderValue=255)

    def smaller(self, zoom: float) -> "_View":
        """The same for a picture that isn't enlarged."""
        size = math.ceil(self.size[0] / zoom), math.ceil(self.size[1] / zoom)
        return self._replace(
            matrix=np.diag([1 / zoom, 1 / zoom, 1]) @ self.matrix @ np.diag([zoom, zoom, 1]), size=size
        )

    def as_json(self) -> dict:
        return {"matrix": self.matrix.tolist(), "size": list(self.size)}


def _straight_view(image: np.ndarray, ink: np.ndarray) -> _View | None:
    """How to look at a picture so that its walls are straight, or None if they are."""
    tilt = raster_page.find_tilt(image)
    if tilt is not None:
        return _View(*raster_page.from_above(tilt, image.shape), rotated=tilt.level, tilted=tilt.degrees)
    skew = _skew_degrees(ink)
    return _View(*_rotation(image.shape, skew), rotated=skew) if 0.2 <= abs(skew) <= 20 else None


def _rotation(shape: tuple[int, int], degrees: float) -> tuple[np.ndarray, tuple[int, int]]:
    """The 3x3 matrix that turns a picture, and the width and height of a canvas that holds all of it. On one that is as
    large as the picture, a plan that isn't in the middle of its page would lose a corner."""
    h, w = shape
    matrix = np.vstack([cv2.getRotationMatrix2D((w / 2, h / 2), degrees, 1.0), (0, 0, 1)])
    cos, sin = abs(matrix[0, 0]), abs(matrix[0, 1])
    width, height = math.ceil(w * cos + h * sin), math.ceil(h * cos + w * sin)
    matrix[0, 2] += (width - w) / 2
    matrix[1, 2] += (height - h) / 2
    return matrix, (width, height)


# --- Scale ---------------------------------------------------------------------------------------


def _scale(pieces: list[Piece], gaps: list[Gap], given: float | None) -> tuple[float, str]:
    """Pixels per meter, and where it came from."""
    if given:
        return given, "given"
    xs = [v for piece in pieces for v in (piece.a[0], piece.b[0])]
    ys = [v for piece in pieces for v in (piece.a[1], piece.b[1])]
    extent = max(max(xs) - min(xs), max(ys) - min(ys))
    lo, hi = extent / PLAUSIBLE_EXTENT[1], extent / PLAUSIBLE_EXTENT[0]
    lengths = np.array([piece.length for piece in pieces])
    thick = np.array([piece.t for piece in pieces])
    order = np.argsort(thick)
    cumulative = np.cumsum(lengths[order])
    thin = float(thick[order][np.searchsorted(cumulative, 0.3 * cumulative[-1])])
    drawn = [gap for gap in gaps if gap.kind == "door" and gap.leaves]
    about = _about(drawn, thin, np.geomspace(lo, hi, 600))
    drawn = [gap for gap in drawn if LIKE_A_DOOR[0] <= gap.leaf / about <= LIKE_A_DOOR[1]]
    doors = [gap.door for gap in drawn if len(gap.leaves) == 1]
    leaves = [gap.leaf for gap in drawn for _ in gap.leaves]  # with those of double doors
    if len(doors) >= 2 or (doors and len(pieces) < 12):
        ppm, source = _by_doors(doors, float(np.median(doors)) / DOOR_WIDTH, 0.08), "doors"
    elif len(leaves) >= 2:
        ppm, source = _by_doors(leaves, float(np.median(leaves)) / DOOR_WIDTH, 0.12), "doors"
    elif doors:
        ppm, source = _by_doors(doors, about, 0.08), "doors"
    else:
        ppm, source = thin / WALL_THICKNESS, "walls"
        doorways = [gap.width for gap in gaps if gap.kind in ("door", "doorway") and 0.4 < gap.width / ppm < 1.8]
        if len(doorways) >= 2:
            ppm, source = _by_doors(doorways, ppm, 0.3), "doorways"
    if not lo <= ppm <= hi:
        ppm, source = min(max(ppm, lo), hi), f"{source}, clamped"
    return float(ppm), source


def _about(doors: list[Gap], thin: float, ppm: np.ndarray) -> float:
    """The likeliest of some scales, roughly. Not everything that looks like a door is one: in tiles and in words, there
    are many small quarter circles. But a true door hangs in a wall that is longer than the door is wide, and where the
    others would be doors, the walls would be much too thick. `thin`: how thick inner walls are."""
    likely = -((np.log(thin / ppm / WALL_THICKNESS) / 0.4) ** 2) / 2
    for gap in doors:
        true = 0.9 if len(gap.leaves) == 1 else 0.7
        if gap.leaf < TINY:
            true = 0.5
        if max(gap.piece.length, gap.partner.length if gap.in_line else 0) < gap.width:
            true = 0.4
        likely += np.log(true * np.exp(-((np.log(gap.leaf / ppm / DOOR_WIDTH) / 0.17) ** 2) / 2) + 1 - true)
    return float(ppm[np.argmax(likely)])


def _by_doors(doors: list[float], guess: float, spread: float) -> float:
    """The scale near a guess at which most doors are as wide as doors are made. `spread`: how far off the guess may
    be, as a standard deviation."""
    ppm = guess * np.exp(np.linspace(-3, 3, 241) * spread)
    meters = np.array(doors)[:, None] / ppm
    usual = sum(share * np.exp(-(((meters - width) / 0.025) ** 2) / 2) for width, share in DOOR_WIDTHS)
    likely = np.log(usual + 0.05).sum(axis=0) - np.linspace(-3, 3, 241) ** 2 / 2
    return float(ppm[np.argmax(likely)])


def _settle(gaps: list[Gap], ppm: float) -> None:
    """What is in the gaps, now that their size in meters is known."""
    for gap in gaps:
        meters = gap.width / ppm
        if gap.kind == "door" and meters > MAX_DOOR:
            gap.kind = "open"
        elif gap.kind == "window" and not WINDOW[0] <= meters <= WINDOW[1]:
            gap.kind = "doorway" if meters < WINDOW[0] else "open"
        if gap.kind == "doorway":  # or a window that is drawn as an empty gap
            gap.kind = "solid" if meters < WINDOW[0] else "open" if meters > DOORWAY[1] else "doorway"


# --- Rooms ---------------------------------------------------------------------------------------


def _rooms(walls: list[Wall], shape: tuple[int, int], to_px, to_plan, ppm: float) -> list[Room]:
    """Enclosed spaces: everything not reachable from the picture's edge once every wall (and opening) is solid."""
    h, w = shape
    solid = np.zeros((h, w), np.uint8)
    for wall in walls:
        a, b = to_px(wall.start), to_px(wall.end)
        piece = Piece(a, b, max(2.0, wall.thickness * ppm))
        cv2.fillConvexPoly(solid, np.round(piece.corners(pad=0.5, extend=piece.t / 2)).astype(np.int32), 1)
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
) -> ParseResult:
    """Build a building model from a floor plan picture (bytes of a PNG/JPEG/PDF..., or load_plan_image's array).

    `pixels_per_meter` (in load_plan_image's pixels) skips the scale guess. The furniture comes after that
    (pipeline.build_image_model): the detector has to know the scale.
    """
    gray = load_plan_image(data) if isinstance(data, bytes | bytearray) else data
    if gray.ndim != 2 or gray.dtype != np.uint8:
        raise ImageReadError("Expected a grayscale uint8 image.")
    warnings: list[str] = []
    image, dark = _normalize(gray)
    zoom = _zoom(image.shape)
    if zoom > 1:
        image = cv2.resize(image, None, fx=zoom, fy=zoom, interpolation=cv2.INTER_CUBIC)
    ink = _ink(image, zoom)
    view = _straight_view(image, ink.all)
    if view is not None:
        image = view.of(image)
        ink = _ink(image, zoom)
        if view.tilted:
            warnings.append(f"The photo was taken from the side ({view.tilted:.0f}°) and straightened.")
        else:
            warnings.append(f"The picture was rotated {view.rotated:.1f}° to straighten the walls.")
    found = _find_walls(ink)
    if found is None:
        raise ParseError(NO_WALLS)
    pieces, gaps, widths, hollow, area, *_ = _closer(image, found, zoom)
    if len(pieces) < 3:
        raise ParseError("Fewer than 3 walls found in the picture. Is it a floor plan?")
    ppm, scale_source = _scale(pieces, gaps, pixels_per_meter * zoom if pixels_per_meter else None)
    _settle(gaps, ppm)
    settle_by_rooms(pieces, gaps, image.shape, ppm)
    if is_no_plan(pieces, gaps, area):
        raise ParseError(NO_WALLS)

    # Pixels -> plan meters (y up), origin at the walls' lower left.
    xs = [v for piece in pieces for v in (piece.a[0], piece.b[0])]
    ys = [v for piece in pieces for v in (piece.a[1], piece.b[1])]
    x0, y1 = min(xs), max(ys)

    def to_plan(p) -> Point2:
        """Image pixels to plan meters, y up, origin at the walls' lower left."""
        return ((p[0] - x0) / ppm, (y1 - p[1]) / ppm)

    def to_px(p: Point2) -> tuple[float, float]:
        """Plan meters back to image pixels (inverse of to_plan)."""
        return (p[0] * ppm + x0, y1 - p[1] * ppm)

    joined, filled_gaps = join(pieces, gaps)
    openings = [("door" if kind == "doorway" else kind, [to_plan(p), to_plan(q)]) for kind, p, q in filled_gaps]
    centerlines = [Centerline(to_plan(piece.a), to_plan(piece.b), piece.t / ppm) for piece in joined]
    _extend_to_corners(centerlines)
    _snap_endpoints(centerlines)
    centerlines = [c for c in centerlines if c.length >= MIN_WALL_LENGTH]
    if not centerlines:
        raise ParseError(NO_WALLS)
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
    swings = [swing for gap in gaps if gap.kind == "door" for swing in gap.swings]
    hang_as_drawn(walls, [tuple(to_plan(p) for p in swing) for swing in swings])
    rooms = _rooms(walls, image.shape, to_px, to_plan, ppm)

    building = Building(ceiling_height=ceiling, walls=walls, rooms=rooms, furniture=[])
    for problem in validate_building(building):
        warnings.append(f"Validation: {problem.message}")
    if scale_source.startswith("walls"):
        warnings.append(
            "No door swings to measure the scale from: sizes are estimated from the wall thickness and may be off."
        )

    wall_xs = [p[0] for w in walls for p in (w.start, w.end)]
    wall_ys = [p[1] for w in walls for p in (w.start, w.end)]
    stats = {
        "source": "image",
        "detectedUnits": "pixels",
        "unitFactor": None,
        "pixelsPerMeter": round(ppm / zoom, 4),
        "scaleSource": scale_source,
        "image": {
            "width": int(gray.shape[1]),
            "height": int(gray.shape[0]),
            "darkMode": dark,
            "hollowWalls": hollow,
            "rotatedDegrees": round(view.rotated, 2) if view else 0.0,
            "tiltedDegrees": round(view.tilted, 1) if view else 0.0,
            "wallWidthPx": round(widths.usual / zoom, 2),
        },  # fmt: skip
        "straightView": view.smaller(zoom).as_json() if view else None,  # None: it was straight
        "pixelOrigin": [round(x0 / zoom, 3), round(y1 / zoom, 3)],  # plan (0, 0) in the straightened picture
        "planOrigin": None,
        "wallStyle": "image",
        "extent": [round(max(wall_xs, default=0), 3), round(max(wall_ys, default=0), 3)],
        "wallCount": len(walls),
        "windowCount": sum(o.type == "window" for w in walls for o in w.openings),
        "doorCount": sum(o.type == "door" for w in walls for o in w.openings),
        "roomCount": len(rooms),
        "furnitureCount": 0,
        "unresolvedFurnitureBlocks": [],
        "gaps": {kind: sum(g.kind == kind for g in gaps) for kind in ("door", "doorway", "window", "solid", "open")},
    }
    return ParseResult(building=building, warnings=warnings, stats=stats)


def _zoom(shape: tuple[int, int]) -> float:
    """How much larger a small picture is read: a partition may be only three pixels thick in it."""
    return min(max(1.0, ZOOMED / max(shape)), MAX_ZOOM)


class _Found(NamedTuple):
    """The walls that were found in a picture, and what is in the gaps between them."""

    pieces: list[Piece]
    gaps: list[Gap]
    widths: Widths
    hollow: bool  # only their outlines are drawn
    area: float  # how much of a plan they are (raster_rooms.plan_area)
    rooms: int
    frame: list[Piece]  # around the page, if there is one that is as thick as a wall
    hatched: bool = False  # with slanted lines

    @property
    def likely(self) -> float:
        """To compare it with what else was found in the same picture."""
        return self.area * looks_right(self.gaps)

    @property
    def is_plan(self) -> bool:
        """Whether these are walls for sure, if they are large enough. A single room may be a frame."""
        swings = any(gap.leaves for gap in self.gaps)
        enough = PLAIN if not swings else HATCHED if self.hatched else SURE
        return self.rooms > 1 and looks_right(self.gaps) >= enough


def _find_walls(ink: _Ink) -> _Found | None:
    """The walls of the plan. They are thick strokes, gray areas, two lines each, or have a pattern in them: whatever
    makes the most of a plan."""
    widths = wall_widths(ink.strong, everything=ink.all)
    ways = [lambda: _filled(ink.image, ink.all | ink.strong, ink.strong, widths)]
    if ink.light is not None:
        ways.append(lambda: _filled(ink.image, ink.all | ink.light, ink.light, wall_widths(ink.light), ink.edge))
    ways += [
        lambda: _hatched(ink.image, ink.all),
        lambda: _outlined(ink.image, ink.all),
        lambda: _filled(ink.image, ink.all | ink.strong, ink.strong, wall_widths(ink.strong, lines=2)),
        lambda: _patterned(ink.image, ink.all),
        lambda: _nothing_but_walls(ink.image, ink.strong),
    ]
    if widths is None or (not widths.lines and widths.usual < max(ink.all.shape) * THIN):  # there are only lines
        ways.append(ways.pop(0))
    best = None
    for way in ways:
        found = way()
        if found is not None and found.frame:  # it was measured with the walls
            plan = _find_walls(_erased(ink, found.frame))
            if plan is not None and plan.area >= SMALLEST * found.area:
                return plan
        if found is not None and (best is None or found.likely > best.likely):
            best = found
        if found is not None and found.is_plan and found.area >= PLAN * _drawn_area(ink.all):
            break
    return best


def _closer(image: np.ndarray, found: _Found, enlarged: float) -> _Found:
    """The walls as they look when there is only the plan in the picture. What is small in it, and what is close to each
    other, is measured by its size, and a page may be much larger than the plan on it. `enlarged`: how much the picture
    was enlarged already."""
    corners = np.concatenate([piece.corners() for piece in found.pieces])
    low, high = corners.min(axis=0), corners.max(axis=0)
    margin = MARGIN * float(max(high - low))
    x0, y0 = np.maximum(low - margin, 0).astype(int)
    x1, y1 = (high + margin).astype(int)
    part = image[y0:y1, x0:x1]
    if max(part.shape) > MOST * max(image.shape):
        return found
    zoom = min(_zoom(part.shape), MAX_ZOOM / enlarged)
    if zoom > 1:
        part = cv2.resize(part, None, fx=zoom, fy=zoom, interpolation=cv2.INTER_CUBIC)
    closer = _find_walls(_ink(part, enlarged * zoom))
    if closer is None or closer.likely < ABOUT * found.likely * zoom**2:
        return found

    def back(point) -> tuple[float, float]:
        return (point[0] / zoom + x0, point[1] / zoom + y0)

    for piece in closer.pieces:
        piece.a, piece.b, piece.t = back(piece.a), back(piece.b), piece.t / zoom
    for gap in closer.gaps:
        gap.p, gap.q, gap.leaves = back(gap.p), back(gap.q), [tuple(back(p) for p in leaf) for leaf in gap.leaves]
    widths = Widths(*(width / zoom for width in closer.widths[:-1]))
    return closer._replace(widths=widths, area=closer.area / zoom**2)


def _erased(ink: _Ink, pieces: list[Piece]) -> _Ink:
    """The ink without some pieces."""
    paper = np.ones(ink.all.shape, np.uint8)
    for piece in pieces:
        cv2.fillConvexPoly(paper, np.round(piece.corners(pad=2, extend=piece.t / 2 + 2)).astype(np.int32), 0)
    masks = [None if mask is None else mask & paper.astype(bool) for mask in (ink.all, ink.strong, ink.light)]
    return _Ink(ink.image, *masks, line_width(masks[0]) if ink.edge else 0.0)


def _filled(image, ink: np.ndarray, strong: np.ndarray, widths: Widths | None, edge: float = 0.0) -> _Found | None:
    """Walls that are thick strokes. `edge`: how thick the lines around them are. A wall ends in the middle of them."""
    if widths is None or widths.length < max(ink.shape) / 4:
        return None
    walls = wall_mask(strong, widths)
    if half := round(min(edge, widths.least - 1) / 2):
        walls = cv2.erode(walls.astype(np.uint8), np.ones((2 * half + 1, 2 * half + 1), np.uint8)).astype(bool)
        least, usual, most = (max(width - 2 * half, 1.0) for width in (widths.least, widths.usual, widths.most))
        widths = widths._replace(least=least, usual=usual, most=most)
    return _pieces_and_gaps(image, ink, walls, widths)


def _nothing_but_walls(image: np.ndarray, ink: np.ndarray) -> _Found | None:
    """Walls that are thick and thin strokes, with no lines in the picture: nothing else is drawn, not even a letter."""
    widths = wall_widths(ink, lines=0)
    if widths is None:
        return None

    def left_over(pieces: list[Piece]) -> float:
        """How much of the ink isn't in these pieces, as a share of all that may be left over."""
        return np.count_nonzero(ink & ~drawn(pieces, ink.shape, pad=3)) / max(REST * np.count_nonzero(ink), 1)

    if left_over(wall_pieces(wall_mask(ink, widths), widths, MOST_PIECES)) > 3:  # what is in the gaps takes longer
        return None
    found = _filled(image, ink, ink, widths)
    return found if found is not None and left_over(found.pieces) <= 1 else None


def _outlined(image: np.ndarray, ink: np.ndarray) -> _Found | None:
    """Walls that are two lines each."""
    best, line = None, line_width(ink)
    for thickest in (THICKEST, VERY_THICK):
        outlined = outlined_walls(ink, line, thickest)
        if outlined is not None:
            lines = lines_of(image, ink, np.zeros_like(ink), outlined.widths, hollow=True)
            if (cut := cut_at_bays(ink, lines, outlined.widths)) is not None:
                outlined = outlined_walls(cut, line, thickest)
        if outlined is None or outlined.widths.length < max(ink.shape) / 4:
            continue
        found = _pieces_and_gaps(image, ink, *outlined, connected=True, hollow=True)
        if found is not None and (best is None or found.likely > best.likely):
            best = found
        if best is not None and best.is_plan:
            break
    return best


def _hatched(image: np.ndarray, ink: np.ndarray) -> _Found | None:
    """Walls with slanted lines in them."""
    best, likely = None, 0.0
    for walls, widths in slanted_walls(image, ink):
        found = _pieces_and_gaps(image, ink, walls, widths, connected=True, most=MANY)
        if (score := _score(found, walls) * widths.length**2) > CLEARER * likely:  # nothing else has this pattern
            best, likely = found._replace(hatched=True), score
        elif best is not None and best.area >= PLAN * _drawn_area(ink):
            break
    return best


def _patterned(image: np.ndarray, ink: np.ndarray) -> _Found | None:
    """Walls with any pattern of lines in them."""
    best, likely = None, 0.0
    for ways in patterned_walls(ink):
        better = False
        for walls, widths in ways:
            found = _pieces_and_gaps(image, ink, walls, widths, connected=True, most=MANY)
            if (score := _score(found, walls)) > likely:
                best, likely, better = found, score, True
            if found is not None and looks_right(found.gaps) >= CERTAIN:
                break
        if best is not None and not better and best.area >= PLAN * _drawn_area(ink):
            break
    return best


def _score(found: _Found | None, walls: np.ndarray) -> float:
    """How likely it is that the gaps between the lines of a pattern are closed in these walls, and as few others as
    possible. Straight pieces cover whole walls. Of a pattern that is only closed in some places, much is left over."""
    if found is None:
        return 0.0
    return found.area * min(looks_right(found.gaps), CERTAIN) * covered(walls, found.pieces) ** 4


def _pieces_and_gaps(image, ink, mask, widths, *, connected=False, hollow=False, most=MOST_PIECES) -> _Found | None:
    """The walls in a mask, and what is in the gaps between them. `connected`: whatever has nothing to do with the other
    walls is no wall. `hollow`: only the outlines of the walls are drawn. `most`: the number of pieces, at most."""
    pieces = wall_pieces(mask, widths, most)
    if not 0 < len(pieces) <= most:
        return None
    lines = lines_of(image, ink, mask, widths, hollow)
    pieces = with_bays(mend(pieces, mask, widths.line), lines, widths)
    furniture = {id(piece) for piece in lining(pieces)}
    walls = Neighbors([piece for piece in pieces if id(piece) not in furniture])
    known: dict[tuple, Gap] = {}  # most gaps stay the same when a wrong piece is gone
    longer = complete = False
    while walls.pieces:
        gaps = walls.gaps(max(ink.shape) / 2)
        for k, gap in enumerate(gaps):
            key = gap.p, gap.q, gap.piece.t, gap.partner.t, gap.in_line
            if key in known:
                gaps[k] = replace(known[key], piece=gap.piece, at_b=gap.at_b, partner=gap.partner)
            else:
                classify(gap, lines)
                known[key] = gap
                if len(known) % CHECKED == 0 and looks_right(known.values()) < 1 / CHECKED:
                    return None  # this is no plan, and it would take long to look at all of it
        no_small_doors(gaps, widths.usual)
        wrong = leaves_of(gaps, walls.pieces) or loose(walls, gaps, max(ink.shape) / 12) or lining(walls.pieces, gaps)
        if not wrong:
            wrong = islands(walls, gaps) if connected else beside_plan(walls, gaps)
        if not wrong and not longer:
            longer = True
            if lengthen(gaps, lines):
                walls.add([])
                continue
        if not wrong and not complete:
            complete = True
            doors = more_doors(gaps, lines)
            known |= {(gap.p, gap.q, gap.piece.t, gap.partner.t, gap.in_line): gap for gap in doors}
            if (more := posts(gaps, walls, lines)) or doors:
                walls.add(more)
                continue
        if not wrong:
            measure(gaps, lines)
            area, rooms = plan_area(walls.pieces, gaps, ink.shape)
            return _Found(walls.pieces, gaps, widths, hollow, area, rooms, frame(walls, gaps, ink.shape))
        walls.remove(wrong)
    return None


def _drawn_area(ink: np.ndarray) -> float:
    """The area of the picture that anything is drawn in, apart from a line around everything else."""
    small = min(1.0, SKETCH / max(ink.shape))
    sketch = cv2.resize(ink.astype(np.uint8) * 255, None, fx=small, fy=small, interpolation=cv2.INTER_AREA) > 0
    _, _, stats, _ = cv2.connectedComponentsWithStats(sketch.astype(np.uint8), connectivity=8)
    if len(stats) < 2:
        return 0.0
    first, last = stats[1:, :2], stats[1:, :2] + stats[1:, 2:4]
    box = first.min(axis=0), last.max(axis=0)
    whole = float(np.prod(box[1] - box[0]))
    others = np.arange(len(first)) != np.argmax(np.prod(last - first, axis=1))
    if others.any():
        inner = first[others].min(axis=0), last[others].max(axis=0)
        inside = float(np.prod(inner[1] - inner[0]))
        if np.all(inner[0] > box[0]) and np.all(inner[1] < box[1]) and inside >= FRAMED * whole:
            whole = inside
    return whole / small**2


def in_picture(stats: dict, points: Iterable[Point2]) -> list[Point2]:
    """Where points of the plan (meters) are in the picture that it was read from (pixels)."""
    ppm, (ox, oy) = stats["pixelsPerMeter"], stats["pixelOrigin"]
    view = stats.get("straightView")
    back = np.linalg.inv(view["matrix"]) if view else np.eye(3)
    seen = (back @ (ox + x * ppm, oy - y * ppm, 1.0) for x, y in points)
    return [(float(x / z), float(y / z)) for x, y, z in seen]


def straightened(gray: np.ndarray, stats: dict) -> np.ndarray:
    """The picture as parse_image measured it: clean and straight."""
    image, _ = _normalize(gray)
    view = stats.get("straightView")
    return _View(np.array(view["matrix"]), tuple(view["size"])).of(image) if view else image


def cut_out(gray: np.ndarray, stats: dict, crop: tuple[float, float, float, float], ppm: float) -> np.ndarray:
    """What is inside `crop` (plan meters), clean and straight, with `ppm` pixels per meter. Beyond the edge of the
    picture there is white paper."""
    there, (ox, oy) = stats["pixelsPerMeter"], stats["pixelOrigin"]
    x0, y0, x1, y1 = crop
    corner = np.float32([[1, 0, -round(ox + x0 * there)], [0, 1, -round(oy - y1 * there)]])
    size = max(1, round((x1 - x0) * there)), max(1, round((y1 - y0) * there))
    part = cv2.warpAffine(straightened(gray, stats), corner, size, flags=cv2.INTER_NEAREST, borderValue=255)
    size = max(1, round((x1 - x0) * ppm)), max(1, round((y1 - y0) * ppm))
    return cv2.resize(part, size, interpolation=cv2.INTER_AREA if ppm < there else cv2.INTER_CUBIC)


def render_source(gray: np.ndarray, stats: dict, crop: tuple[float, float, float, float], long_side: int) -> bytes:
    """PNG of the picture inside `crop` (plan meters), `long_side` px across: the review's 'drawing.png'."""
    x0, y0, x1, y1 = crop
    ok, png = cv2.imencode(".png", cut_out(gray, stats, crop, long_side / max(x1 - x0, y1 - y0)))
    if not ok:
        raise ImageReadError("Could not encode the picture.")
    return png.tobytes()

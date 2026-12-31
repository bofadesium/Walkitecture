"""The page in a picture (raster_plan.py): dark ink on white paper, without the table it lies on, and straight.

A plan may be a file from a drawing program, but also a blueprint, a scan with black edges, or a sheet of paper on a
table that somebody took a photo of, from the side and in bad light.

* Ink     - dark or light, whichever is narrower. What the edge of the picture looks like doesn't tell: there may be a
            dark table around white paper, and a plan may be cut out right at its black walls.
* Around  - what touches the edge of the picture and is darker than the paper, or has a pattern all over, is a table or
            the edge of a scan. Unless many lines go on from there: then it is a part of the plan, or in the shade.
            A dark bar with writing from one edge to the other isn't a part of the plan, either.
* Light   - the shadow in a photo is evened out.
* Tilt    - lines that are parallel on the paper run together in a photo taken from the side. Most of the lines of a
            plan have one of two directions, and there is only one way to hold the camera that makes them so.

All of this is looked for on small copies: it is about the page, not about what is drawn on it.
"""

import math
from typing import NamedTuple

import cv2
import numpy as np

from app.services.raster_walls import runs

SMALL = 500  # px: the longer side of the copy that shows the paper
PAPER = 12  # a wall is thinner than this part of the picture's longer side
BLACK = 8  # darker doesn't matter
DARKER = 0.6  # of the paper's brightness: ink is darker
SAME = 0.04  # as a logarithm: how much darker what is around the page is, at least
LIGHT = 0.77  # of the paper's brightness: a table that is darker isn't a gray part of the page
PATTERN = 0.3  # of a stone or a cloth is as dark as ink, at least. Of a plan, it is less
SHEET = 0.1  # of the picture: the sheet of paper is larger
DRAWN = 4  # lines that go on from what is dark at the edge of the picture: it belongs to the plan
BAR = 0.6  # of a row of pixels is dark, at least, in a bar along the edge of the picture that something is written in
BARS = (0.015, 0.4)  # of the picture's longer side: how wide such a bar is
OPEN = 5  # % of the outer walls, at least: doors and windows
SKETCH = 1000  # px: the longer side of the copy that shows the lines
WIDE = 1 / 40  # of the longer side: the lines of a pattern are closer to each other
LINES = 1 / 30  # of the longer side: shorter lines are letters
FOCAL = 0.75  # of a photo's longer side: the focal length of nearly all phones
STEPS = ((30, 2, 1.5), (3, 0.5, 0.6), (0.75, 0.125, 0.35))  # degrees: how far, in which steps, and how exactly
SHEARED = 4  # degrees: how far the two directions may be from a right angle, when a part of the photo was cut off
STRAIGHTER = 1.15  # times as many lines are straight: only then a photo was taken from the side


# --- Dark or light ink ---------------------------------------------------------------------------


def is_light_on_dark(gray: np.ndarray) -> bool:
    """Whether the ink is lighter than the paper. Lines and walls are narrower than what is between them. So wherever
    dark and light meet in a row or a column of pixels, the narrower one of the two is likely to be ink. Between the
    lines of a pattern, it may be either of them."""
    sketch = _small(gray, SKETCH)
    split, _ = cv2.threshold(sketch, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    dark = sketch <= split
    votes = 0
    for rows in (dark, dark.T):
        width = runs(rows) + runs(~rows)
        first, second = width[:, :-1], width[:, 1:]
        borders = (rows[:, 1:] != rows[:, :-1]) & (np.maximum(first, second) >= WIDE * max(sketch.shape))
        narrower = np.sign(second - first)[borders]  # 1 if it is the first of the two
        votes += int(np.where(rows[:, :-1][borders], narrower, -narrower).sum())
    return votes < 0


def _small(image: np.ndarray, long_side: int) -> np.ndarray:
    """A copy that isn't longer than that, in pixels."""
    scale = long_side / max(image.shape)
    return cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else image


# --- What is around the page ---------------------------------------------------------------------


def on_white_paper(image: np.ndarray) -> np.ndarray:
    """The picture on white paper, with nothing around it: no table, no black edges of a scan, no shadow of a photo."""
    sketch = _small(image, SMALL)
    around = _around(sketch, _lightest(sketch)) or _around(sketch, _usual(sketch), pattern=True) or _bars(sketch)
    if around is not None:
        image = _with(image, *around)
    paper = np.maximum(_paper(image), 1)
    return np.clip(image.astype(np.float32) / paper * 255, 0, 255).astype(np.uint8)


def _with(image: np.ndarray, mask: np.ndarray, paper: np.ndarray) -> np.ndarray:
    """The picture with paper wherever a small mask says so."""
    h, w = image.shape
    mask = cv2.resize(mask.astype(np.uint8), (w, h), interpolation=cv2.INTER_NEAREST).astype(bool)
    paper = cv2.resize(paper.astype(np.float32), (w, h), interpolation=cv2.INTER_LINEAR)
    return np.where(mask, np.clip(paper, 1, 255).astype(np.uint8), image)


def _size(sketch: np.ndarray) -> int:
    """How wide the thickest walls may be in a small copy: an odd number of pixels."""
    return max(15, max(sketch.shape) // PAPER) | 1


def _lightest(sketch: np.ndarray) -> np.ndarray:
    """How bright it is without lines and walls. What would be wider than a wall if it went on beyond the edge of the
    picture isn't one."""
    size = _size(sketch)
    wide = cv2.copyMakeBorder(sketch, size, size, size, size, cv2.BORDER_REPLICATE)
    return cv2.morphologyEx(wide, cv2.MORPH_CLOSE, np.ones((size, size), np.uint8))[size:-size, size:-size]


def _usual(sketch: np.ndarray) -> np.ndarray:
    """How bright it usually is around every pixel: a stone or a cloth has light spots, too."""
    size = _size(sketch)
    wide = cv2.copyMakeBorder(sketch, size, size, size, size, cv2.BORDER_REPLICATE)
    return cv2.medianBlur(wide, size)[size:-size, size:-size]


def _around(sketch: np.ndarray, light: np.ndarray, pattern: bool = False) -> tuple[np.ndarray, np.ndarray] | None:
    """What is around the page, and how bright the paper would be there, or None if the page fills the picture. `light`:
    how bright it is everywhere, apart from the ink. `pattern`: only what has one all over."""
    paper, limit = _paper_level(light)
    if paper is None:
        return None
    dark = _touching_the_edge(_opened(light < paper * limit))
    if not dark.any():
        return None
    ink = sketch < DARKER * _lightest(sketch)
    page = _largest(~dark)
    page |= _in_the_shade(page, dark, ink)
    if page.all() or page.mean() < SHEET or _lines_from(~page, page, ink) >= DRAWN:
        return None
    if pattern and ink[~page].mean() < PATTERN:
        return None
    if not pattern and limit > LIGHT and ink[~page].sum() > ink[page].sum() / 2:
        return None  # the plan may be on a gray part of the page, beside a white one
    blurred = _wider(~page, 6) & (light < paper * math.sqrt(DARKER))
    return _wider(~page, 2) | blurred, paper


def _bars(sketch: np.ndarray) -> tuple[np.ndarray, np.ndarray] | None:
    """Dark bars along the edges of the picture, such as one with the name of a website, and how bright the paper is. No
    line goes on from there. From a wall that a plan is cut out at, others do, at its two ends at least."""
    light = _lightest(sketch)
    paper, _ = _paper_level(light)
    if paper is None:
        return None
    everywhere, found = sketch < DARKER * paper, np.zeros(sketch.shape, bool)
    ink = everywhere | (sketch < DARKER * light)
    for turns in range(4):
        dark, lines, bar = (np.rot90(values, turns) for values in (everywhere, ink, found))  # views
        deep = int(np.argmin(np.append(dark.mean(axis=1) >= BAR, False)))
        if BARS[0] * max(sketch.shape) <= deep <= BARS[1] * len(dark):
            here = np.arange(len(dark))[:, None].repeat(dark.shape[1], 1) < deep
            if _lines_from(here, ~here, lines) == 0:
                bar[:deep] = True
    return (_wider(found, 2), paper) if found.any() else None


def _paper_level(light: np.ndarray) -> tuple[np.ndarray | None, float]:
    """How bright the paper is everywhere, in a picture that shows something darker, too, and how dark that is: at most
    this share of the paper's brightness. The light may come from one side, so it is a slope."""
    h, w = light.shape
    y, x = np.mgrid[0:h, 0:w] / max(h, w)
    level = np.log(np.maximum(light, BLACK).astype(float))
    slope = np.stack([np.ones_like(x), x, y], axis=-1)
    page = np.ones((h, w), bool)
    for _ in range(8):
        found = np.linalg.lstsq(slope[page], level[page], rcond=None)[0]
        rest = level - slope @ found
        steps = np.clip(rest * 100 + 200, 0, 255).astype(np.uint8)
        split, _ = cv2.threshold(steps, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        bright = steps > split
        if bright.all() or not bright.any():
            return None, 1.0
        above, below = np.median(rest[bright]), np.median(rest[~bright])
        if above - below < SAME:
            return None, 1.0
        middle = (above + below) / 2
        bright = rest > middle
        if np.array_equal(bright, page):
            break
        page = bright
    return np.exp(slope @ found), math.exp(middle)


def _along_the_edge(values: np.ndarray) -> np.ndarray:
    return np.concatenate([values[0], values[-1], values[:, 0], values[:, -1]])


def _touching_the_edge(mask: np.ndarray) -> np.ndarray:
    """The parts of a mask that touch the edge of the picture."""
    _, labels = cv2.connectedComponents(mask.astype(np.uint8), connectivity=4)
    return np.isin(labels, np.setdiff1d(_along_the_edge(labels), [0]))


def _largest(mask: np.ndarray) -> np.ndarray:
    """The largest connected part of a mask, without holes in it."""
    _, labels, stats, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=4)
    if len(stats) < 2:
        return np.zeros_like(mask)
    largest = labels == 1 + np.argmax(stats[1:, cv2.CC_STAT_AREA])
    return ~_touching_the_edge(np.pad(~largest, 1, constant_values=True))[1:-1, 1:-1]


def _in_the_shade(page: np.ndarray, dark: np.ndarray, ink: np.ndarray) -> np.ndarray:
    """Dark parts of the page: a sheet of paper has no dents, and lines go on in the shadow of a hand."""
    contours, _ = cv2.findContours(page.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    whole, shade = np.zeros(page.shape, np.uint8), np.zeros(page.shape, bool)
    for contour in contours:
        cv2.fillConvexPoly(whole, cv2.convexHull(contour), 1)
    count, labels = cv2.connectedComponents(_opened(whole.astype(bool) & dark).astype(np.uint8), connectivity=4)
    for k in range(1, count):
        dent = labels == k
        if _lines_from(dent, page, ink) >= DRAWN:
            shade |= _wider(dent, 2) & whole.astype(bool)
    return shade


def _lines_from(area: np.ndarray, page: np.ndarray, ink: np.ndarray) -> int:
    """How many lines go on from an area to the page. None do from a table to the paper on it, or from the black edge of
    a scan. If it is paper in the shade or a wall that a plan was cut out at, there are walls that end there, doors,
    furniture."""
    beside = _wider(area, 6) & ~_wider(area, 2) & page
    _, labels = cv2.connectedComponents((ink & beside).astype(np.uint8), connectivity=8)
    first, last = (np.unique(labels[ring]) for ring in (_wider(area, 3), beside & ~_wider(area, 5)))
    return np.intersect1d(first[first > 0], last).size


def _opened(mask: np.ndarray) -> np.ndarray:
    """A mask without what is only a line, such as the side of a wall that a plan was cut out at."""
    return cv2.morphologyEx(mask.astype(np.uint8), cv2.MORPH_OPEN, np.ones((5, 5), np.uint8)).astype(bool)


def _wider(mask: np.ndarray, pixels: int) -> np.ndarray:
    return cv2.dilate(mask.astype(np.uint8), np.ones((2 * pixels + 1, 2 * pixels + 1), np.uint8)).astype(bool)


# --- Light ---------------------------------------------------------------------------------------


def _paper(image: np.ndarray) -> np.ndarray:
    """How bright the paper is at every pixel. The lightest value around it, as far as the thickest walls are wide: that
    leaves out the ink and keeps the lighting. On a small copy, because `around` may be a few hundred pixels."""
    h, w = image.shape
    step = max(1, max(h, w) // SMALL)
    lightest = cv2.dilate(image, np.ones((step, step), np.uint8))[::step, ::step]
    around = max(15, max(h, w) // (PAPER * step)) | 1
    # Beyond the edge of the picture, it is as bright as in the windows and doors of a plan that is cut out right there.
    beyond = float(np.percentile(_along_the_edge(lightest[3:-3, 3:-3]), 100 - OPEN))
    wide = cv2.copyMakeBorder(lightest, around, around, around, around, cv2.BORDER_CONSTANT, value=beyond)
    paper = cv2.morphologyEx(wide, cv2.MORPH_CLOSE, np.ones((around, around), np.uint8))[around:-around, around:-around]
    smooth = cv2.GaussianBlur(paper, (around, around), 0).astype(np.float32)
    # Where the paper has another color or a shadow has a sharp edge, nothing in between is right.
    edges = np.clip(np.abs(np.log((smooth + BLACK) / (paper.astype(np.float32) + BLACK))) * 10 - 0.5, 0, 1)
    paper = smooth + (cv2.erode(paper, np.ones((3, 3), np.uint8)) - smooth) * edges
    return cv2.resize(paper, (w, h), interpolation=cv2.INTER_LINEAR)


# --- Tilt ----------------------------------------------------------------------------------------


class Tilt(NamedTuple):
    """How a photo was taken from the side."""

    down: float  # degrees around the picture's horizontal axis
    across: float  # and around its vertical one
    level: float  # degrees: the direction of the horizontal lines, once the tilt is gone
    upright: float  # and that of the vertical ones

    @property
    def degrees(self) -> float:
        """How far the camera was from looking straight down."""
        return math.degrees(math.acos(math.cos(math.radians(self.down)) * math.cos(math.radians(self.across))))


def find_tilt(image: np.ndarray) -> Tilt | None:
    """How a photo was taken from the side, or None if it wasn't."""
    sketch = _small(image, SKETCH)
    found = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD).detect(sketch)[0]
    if found is None:
        return None
    lines = found.reshape(-1, 4).astype(float)
    lines = lines[np.hypot(lines[:, 2] - lines[:, 0], lines[:, 3] - lines[:, 1]) > LINES * max(sketch.shape)]
    if len(lines) < 8:
        return None
    enough = STRAIGHTER * float(_straight(lines, sketch.shape, np.zeros(1), np.zeros(1), STEPS[-1][2])[0][0])
    if enough >= 1:  # nearly all lines are straight already
        return None
    down, across = 0.0, 0.0
    for reach, step, exact in STEPS:
        tries = np.arange(-reach, reach + step / 2, step)
        downs, acrosses = (values.ravel() for values in np.meshgrid(down + tries, across + tries))
        straight, level, upright = _straight(lines, sketch.shape, downs, acrosses, exact)
        best = int(np.argmax(straight))
        down, across = float(downs[best]), float(acrosses[best])
    if straight[best] < enough:
        return None
    level, upright = float(level[best]), float(upright[best])
    if level > 45:  # these are the vertical lines
        level, upright = upright - 180, level
    return Tilt(down, across, level, upright)


def _camera(shape: tuple[int, int], down: np.ndarray, across: np.ndarray) -> np.ndarray:
    """For each pair of angles, the 3x3 matrix from the pixels of a photo to a view from right above."""
    h, w = shape
    f = FOCAL * max(shape)
    a, b = np.radians(down), np.radians(across)
    zero = np.zeros_like(a)
    turned = np.array([
        [np.cos(b), zero, np.sin(b)],
        [np.sin(a) * np.sin(b), np.cos(a), -np.sin(a) * np.cos(b)],
        [-np.cos(a) * np.sin(b), np.sin(a), np.cos(a) * np.cos(b)],
    ]).transpose(2, 0, 1)  # fmt: skip
    middle = np.array([[1 / f, 0, -w / 2 / f], [0, 1 / f, -h / 2 / f], [0, 0, 1]])
    return np.diag([f, f, 1.0]) @ turned @ middle


def _seen(matrix: np.ndarray, x: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Where points are after a view has changed."""
    u, v, z = np.moveaxis(matrix @ np.stack([x, y, np.ones_like(x)]), -2, 0)
    return u / z, v / z


def _straight(lines, shape, down, across, exact) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """For each pair of angles: how much of the length of the lines has one of two directions that are about at a right
    angle, and these two (degrees). `exact`: how many degrees off a line may be."""
    matrix = _camera(shape, down, across)
    (x0, y0), (x1, y1) = (_seen(matrix, lines[:, k], lines[:, k + 1]) for k in (0, 2))
    length = np.hypot(lines[:, 2] - lines[:, 0], lines[:, 3] - lines[:, 1])
    parts = 8  # of a degree
    turn, right = 180 * parts, 90 * parts
    direction = (np.degrees(np.arctan2(y1 - y0, x1 - x0)) * parts).round().astype(int) % turn
    every = np.arange(len(direction))[:, None]
    count = np.bincount(
        (direction + every * turn).ravel(), np.broadcast_to(length, direction.shape).ravel(), len(every) * turn
    )
    off = np.minimum(np.arange(turn), turn - np.arange(turn)) / parts
    near = np.fft.rfft(np.exp(-((off / exact) ** 2) / 2))
    along = np.fft.irfft(np.fft.rfft(count.reshape(-1, turn), axis=1) * near, turn, axis=1).astype(np.float32)
    # For every direction, the best one at about a right angle to it.
    about = np.arange(-SHEARED * parts, SHEARED * parts + 1)
    round_about = np.concatenate([along, along[:, : 2 * about[-1]]], axis=1)
    other = cv2.dilate(round_about, np.ones((1, about.size), np.uint8))[:, right:turn]
    both = along[:, :right] + other
    level = both.argmax(axis=1)
    crossing = level[:, None] + right + about
    upright = crossing[every[:, 0], along[every, crossing % turn].argmax(axis=1)]
    return both[every[:, 0], level] / length.sum(), level / parts, upright / parts


def from_above(tilt: Tilt, shape: tuple[int, int]) -> tuple[np.ndarray, tuple[int, int]]:
    """The 3x3 matrix from the pixels of a tilted photo to a straight picture that is as large, and its width and
    height."""
    h, w = shape
    a, b = math.radians(tilt.level), math.radians(tilt.upright)
    straight = np.linalg.inv(np.array([[math.cos(a), math.cos(b), 0], [math.sin(a), math.sin(b), 0], [0, 0, 1]]))
    matrix = straight @ _camera(shape, np.array([tilt.down]), np.array([tilt.across]))[0]
    corners = np.array(_seen(matrix, np.array([0.0, w, w, 0]), np.array([0.0, 0, h, h])))
    x, y = corners
    area = abs(x @ np.roll(y, -1) - y @ np.roll(x, -1)) / 2
    scale = math.sqrt(h * w / area)
    low, high = corners.min(axis=1) * scale, corners.max(axis=1) * scale
    matrix = np.array([[scale, 0, -low[0]], [0, scale, -low[1]], [0, 0, 1]]) @ matrix
    return matrix, (math.ceil(high[0] - low[0]), math.ceil(high[1] - low[1]))

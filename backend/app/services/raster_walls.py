"""The walls in a picture of a floor plan, as straight pieces (raster_plan.py, ARCHITECTURE.md §4.6).

Walls are the strokes that are clearly thicker than the lines of the drawing. There may be several kinds in one plan:
outer walls are often three or four times as thick as the partitions between rooms.
"""

import math
from dataclasses import dataclass
from itertools import pairwise
from typing import NamedTuple

import cv2
import numpy as np

LONG = 1 / 40  # of the picture's longer side: strokes that are shorter don't tell how thick walls are (letters)
THICKEST = 1 / 14  # of the picture's longer side
CLEAR = 2.2  # how many times thicker than the lines of the drawing a wall is
THINNER = 0.15  # a partition is at least this thick, compared to the walls that make up most of the plan
LINES = 1.6  # and in a small picture, where it may also be the leaf of a door, or two lines side by side
THIN = 0.2  # so it has to be this thick there, compared to the walls that make up most of the plan
FEW = 0.04  # of the length of all usual walls: fewer strokes are something else
MANY = 0.3  # so in a small picture, a good part of the walls has to be that thin
CROSSING = 1.5  # times as thick as most: where two walls cross, the shorter one seems to be a thick stroke
SHORT = 0.24  # of the length of a usual wall: shorter strokes are something else, such as the leaves of doors
SLANTED = 0.03  # rise of a wall that isn't level: 1.7 degrees
STEP = 0.3  # of a wall's thickness: where one of its sides jumps that far, another wall begins
SURE = 2.5  # times its thickness: a longer piece is wall by itself


class Widths(NamedTuple):
    """How thick the walls in a picture are, in pixels."""

    line: float  # the lines of the drawing
    least: float  # what is thinner is no wall
    usual: float  # that of most walls, by their area
    most: float
    length: float  # of all strokes that thick, together
    lines: bool = True  # whether there are thinner lines in the drawing


@dataclass
class Piece:
    """A straight piece of wall in pixels: the middle line from a to b, and how thick it is."""

    a: tuple[float, float]
    b: tuple[float, float]
    t: float
    id: int = 0
    post: bool = False  # it is only there because a door ends at it (raster_posts.py): no other wall does
    bay: bool = False  # it is an end of a window in a bay (raster_bays.py), which begins at b

    @property
    def length(self) -> float:
        """Length of the middle line in pixels."""
        return math.dist(self.a, self.b)

    def lengthen(self, near: tuple[float, float], by: float) -> None:
        """Makes it longer, at the end that is closer to `near`."""
        (dx, dy), (ax, ay), (bx, by_) = self.d, self.a, self.b
        if math.dist(self.a, near) < math.dist(self.b, near):
            self.a = (ax - dx * by, ay - dy * by)
        else:
            self.b = (bx + dx * by, by_ + dy * by)

    @property
    def d(self) -> tuple[float, float]:
        """Unit direction from a to b (zero-length pieces divide by 1 instead)."""
        n = self.length or 1.0
        return ((self.b[0] - self.a[0]) / n, (self.b[1] - self.a[1]) / n)

    def corners(self, pad: float = 0.0, extend: float = 0.0) -> np.ndarray:
        """The four corners of its rectangle, grown by `pad` sideways and `extend` at both ends."""
        dx, dy = self.d
        nx, ny = -dy, dx
        h = self.t / 2 + pad
        a = (self.a[0] - dx * extend, self.a[1] - dy * extend)
        b = (self.b[0] + dx * extend, self.b[1] + dy * extend)
        return np.array(
            [(a[0] + nx * h, a[1] + ny * h), (b[0] + nx * h, b[1] + ny * h), (b[0] - nx * h, b[1] - ny * h),
             (a[0] - nx * h, a[1] - ny * h)]
        )  # fmt: skip


# --- How thick the walls are ---------------------------------------------------------------------


def runs(mask: np.ndarray) -> np.ndarray:
    """For each pixel of the mask, how long the row of pixels without a gap is that it is in."""
    h, w = mask.shape
    flat = np.zeros(h * (w + 1) + 1, bool)  # each row ends with a gap, and before the first one there is one, too
    flat[1:].reshape(h, w + 1)[:, :w] = mask
    ends = np.concatenate(([0], np.flatnonzero(flat[1:] != flat[:-1]) + 1, [flat.size]))
    long = np.diff(ends)
    lengths = long.astype(np.int32)
    lengths[::2] = 0  # every other one is a gap
    return np.repeat(lengths, long)[1:].reshape(h, w + 1)[:, :w]


def line_width(ink: np.ndarray) -> float:
    """How thick the lines of a drawing are, or its walls where most of the ink is in them."""
    across, down = runs(ink)[ink], runs(ink.T).T[ink]
    long = np.minimum(across, down)[np.maximum(across, down) >= max(ink.shape) * LONG]
    return float(np.median(long)) if long.size else 1.0


def _cut_off(ink: np.ndarray) -> np.ndarray:
    """For each pixel of the ink, whether its row of pixels goes on to the left or right edge of the picture."""
    left = np.logical_and.accumulate(ink, axis=1)
    return left | np.logical_and.accumulate(ink[:, ::-1], axis=1)[:, ::-1]


def wall_widths(ink: np.ndarray, lines: int = 1, everything: np.ndarray | None = None) -> Widths | None:
    """How thick the walls are, or None where there are only lines. `lines`: how many kinds of strokes are the lines of
    the drawing, from the thinnest on. Usually it is one, but there are plans with nothing but walls in them.
    `everything`: the ink with what is lighter. In a photo, lines aren't as dark as walls, and may only be there."""
    long_side = max(ink.shape)
    kinds = _strokes(ink)
    if len(kinds) < max(1, 2 * lines - 1):
        return None
    line = kinds[lines - 1].width if lines else 1.0
    if lines == 1 and everything is not None:
        thinnest = _strokes(everything)[0].width
        if kinds[0].width >= CLEAR * thinnest:
            lines, line = 0, thinnest
    main = max(kinds[lines:] or kinds, key=lambda kind: kind.area)
    if lines == 1 and (ink[0].any() or ink[-1].any() or ink[:, 0].any() or ink[:, -1].any()):
        whole = _strokes(ink, whole=True)
        line = whole[0].width if whole else line
    line = line if line <= main.width / LINES else 1.0

    def is_wall(kind: _Kind) -> bool:
        few = FEW * main.length if kind.width <= main.width else min(3 * FEW * main.length, long_side)
        return kind.length >= few and kind.long >= SHORT * main.long

    if main.width < CLEAR * line:  # there are only lines
        return None
    walls = [kind for kind in kinds if kind.width >= max(CLEAR * line, THINNER * main.width)]
    walls = [kind for kind in walls if kind is main or is_wall(kind)]
    doubtful = [kind for kind in kinds if max(LINES * line, THIN * main.width) <= kind.width < CLEAR * line]
    doubtful = [kind for kind in doubtful if is_wall(kind)]
    if doubtful and doubtful[-1].length >= MANY * sum(wall.length for wall in walls):
        walls.insert(0, doubtful[-1])
    thinner = max((kind.most for kind in kinds if kind.width < walls[0].width), default=0.0)
    return Widths(
        line=line,
        least=max((thinner + walls[0].least) / 2, min(thinner + 1, walls[0].least)),
        usual=main.width,
        most=max(min(kind.most, CROSSING * kind.mode) for kind in walls),
        length=sum(kind.length for kind in walls),
        lines=line > 1,
    )


class _Kind(NamedTuple):
    """Strokes that are about equally thick."""

    width: float
    mode: float  # as most of them are
    least: float
    most: float
    area: float
    long: float  # how long most of them are

    @property
    def length(self) -> float:
        """That of all of them together."""
        return self.area / self.width


def _strokes(ink: np.ndarray, whole: bool = False) -> list[_Kind]:
    """The kinds of straight strokes in the ink. A stroke is as thick as the shorter one of the two rows of pixels,
    across and down, that a pixel is in. `whole`: without those that the edge of the picture may have cut in two."""
    long_side = max(ink.shape)
    across, down = runs(ink)[ink], runs(ink.T).T[ink]
    thick, long = np.minimum(across, down), np.maximum(across, down)
    straight = (long >= max(long_side * LONG, 8)) & (long >= 3 * thick) & (thick <= long_side * THICKEST)
    if whole:
        straight &= ~np.where(across <= down, _cut_off(ink)[ink], _cut_off(ink.T).T[ink])
    return _kinds(thick[straight], long[straight])


def _kinds(thick: np.ndarray, long: np.ndarray) -> list[_Kind]:
    """Groups of strokes by how thick they are, from the thinnest on. Between two groups, there are few strokes. For
    each pixel, it is given how thick and long its stroke is."""
    if thick.size == 0:
        return []
    size = int(thick.max()) + 2
    areas = np.bincount(thick, minlength=size).astype(float)
    total = np.concatenate(([0.0], np.cumsum(areas)))
    reach = (np.arange(size) * 0.08).astype(int)
    lo, hi = np.maximum(np.arange(size) - reach, 0), np.minimum(np.arange(size) + reach, size - 1)
    smooth = (total[hi + 1] - total[lo]) / (2 * reach + 1)
    before, after = np.concatenate(([-1.0], smooth[:-1])), np.concatenate((smooth[1:], [-1.0]))
    peaks = [int(k) for k in np.flatnonzero((smooth > before) & (smooth >= after) & (smooth > 0.01 * smooth.max()))]

    def valley(p: int, q: int) -> int:
        """Where the fewest strokes are between two peaks: in the middle of them, if there are none at all."""
        between = smooth[p : q + 1]
        lowest = np.flatnonzero(between <= between.min() + 1e-9)
        return p + int(lowest[len(lowest) // 2])

    while len(peaks) > 1:  # two peaks with no valley between them are one
        pairs = [(smooth[valley(p, q)] / min(smooth[p], smooth[q]), p, q) for p, q in pairwise(peaks)]
        depth, p, q = max(pairs)
        if depth < 0.4:
            break
        peaks.remove(p if smooth[p] < smooth[q] else q)
    borders = [0, *(valley(p, q) for p, q in pairwise(peaks)), size]
    order = np.argsort(thick, kind="stable")
    thick, long = thick[order], long[order]
    kinds = []
    for lo, hi in pairwise(borders):
        part = areas[lo:hi]
        many = lo + np.flatnonzero(part >= 0.2 * part.max())
        some = lo + np.flatnonzero(part >= 0.05 * part.max())
        lengths = part / np.maximum(np.arange(lo, hi), 1)
        inside = long[np.searchsorted(thick, lo) : np.searchsorted(thick, hi)]
        width, mode = float(part.sum() / lengths.sum()), float(lo + np.argmax(part))
        least, most, long_ones = float(many[0]), float(some[-1]), float(np.quantile(inside, 0.9))
        kinds.append(_Kind(width, mode, least, most, float(part.sum()), long_ones))
    return kinds


def wall_mask(ink: np.ndarray, widths: Widths) -> np.ndarray:
    """The ink that is thick enough to be wall. The lines of the drawing and its letters are gone."""
    k = max(2, math.ceil(widths.least))
    ink = ink.astype(np.uint8)
    square = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((k, k), np.uint8))
    if k >= 5:  # a wall at an angle has no room for a square as wide as it is thick
        disc = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        square |= cv2.morphologyEx(ink, cv2.MORPH_OPEN, disc)
    return square.astype(bool)


# --- Pieces --------------------------------------------------------------------------------------


def wall_pieces(mask: np.ndarray, widths: Widths, limit: int) -> list[Piece]:
    """The straight pieces of the walls in a mask. Where two walls cross, one of them is cut. Nothing, if there are
    more than `limit` in one direction."""
    across, down = runs(mask), runs(mask.T).T
    least, most = max(2.0, 0.8 * widths.least), 1.35 * widths.most + 2
    leaning, rest = _leaning(mask, across, down, least, most)
    level = level_pieces(rest & (across >= down), least, most, limit)
    upright = level_pieces((rest & (across < down)).T, least, most, limit)
    if level is None or upright is None:
        return []
    pieces = [Piece((x0, y0), (x1, y1), t) for x0, y0, x1, y1, t in level]
    pieces += [Piece((y0, x0), (y1, x1), t) for x0, y0, x1, y1, t in upright]
    pieces = _with_short_ones(pieces, least, most, max(2.0, 0.15 * widths.usual)) + leaning
    for k, piece in enumerate(pieces):
        piece.id = k
    return pieces


def drawn(pieces: list[Piece], shape: tuple[int, int], pad: float = 1.0) -> np.ndarray:
    """A mask of these pieces, `pad` pixels larger on all sides."""
    mask = np.zeros(shape, np.uint8)
    for piece in pieces:
        cv2.fillConvexPoly(mask, np.round(piece.corners(pad=pad, extend=pad)).astype(np.int32), 1)
    return mask.astype(bool)


def covered(mask: np.ndarray, pieces: list[Piece]) -> float:
    """The share of the walls in a mask that these pieces cover. What isn't connected with one of them is no wall."""
    inside = mask & drawn(pieces, mask.shape)
    count, labels = cv2.connectedComponents(mask.astype(np.uint8), connectivity=8)
    walls = np.zeros(count, bool)
    walls[labels[inside]] = True
    return float(inside.sum() / max(np.count_nonzero(walls[labels]), 1))


def _leaning(mask, across, down, least: float, most: float) -> tuple[list[Piece], np.ndarray]:
    """Walls at an angle, and the mask without them. Both rows of pixels through a point of such a wall are short."""
    thick, long = np.minimum(across, down), np.maximum(across, down)
    compact = (mask & (long < 3 * thick)).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(compact, connectivity=8)
    pieces, rest = [], mask.copy()
    for i in range(1, count):
        x, y, w, h, area = stats[i]
        if min(w, h) < 3 * least or area < 3 * least * least:
            continue
        part = labels[y : y + h, x : x + w] == i
        ys, xs = np.nonzero(part)
        (cx, cy), (rw, rh), angle = cv2.minAreaRect(np.column_stack([xs, ys]).astype(np.float32))
        length, t = max(rw, rh) + 1, min(rw, rh) + 1
        if t > most or t < least or length < 3 * t or area < 0.7 * length * t:
            continue
        turn = math.radians(angle if rw >= rh else angle + 90)
        dx, dy = math.cos(turn) * length / 2, math.sin(turn) * length / 2
        if min(abs(dx), abs(dy)) < 0.15 * length / 2:
            continue
        cx, cy = cx + x + 0.5, cy + y + 0.5
        pieces.append(Piece((cx - dx, cy - dy), (cx + dx, cy + dy), t))
        cv2.fillConvexPoly(
            covered := np.zeros(mask.shape, np.uint8), np.round(pieces[-1].corners(pad=1)).astype(np.int32), 1
        )
        rest &= ~(covered.astype(bool) & (long < 6 * thick))
    return pieces, rest


def level_pieces(level: np.ndarray, least: float, most: float, limit: int) -> list[tuple[float, ...]] | None:
    """Pieces that run from left to right, as (x0, y0, x1, y1, thickness). None, if there are more than `limit`."""
    _, labels, stats, _ = cv2.connectedComponentsWithStats(level.astype(np.uint8), connectivity=4)
    large = (stats[:, 3] >= least) & (stats[:, 2] >= 2) & (stats[:, 4] >= least * least / 2)
    large[0] = False
    if np.count_nonzero(large) > limit:
        return None
    out = []
    for i in np.flatnonzero(large):
        x, y, w, h, _ = stats[i]
        part = labels[y : y + h, x : x + w] == i
        top, bottom = part.argmax(axis=0), h - part[::-1].argmax(axis=0)
        for x0, x1 in _even_parts(top, bottom, least):
            upper, lower = top[x0:x1], bottom[x0:x1]
            t = _middle(lower - upper)
            if t < least or t > most:
                continue
            middle = (upper + lower) / 2
            y0 = y1 = _middle(middle)
            if x1 - x0 > 5 * t:
                rise, start = np.polyfit(np.arange(x1 - x0), middle, 1)
                if abs(rise) > SLANTED:
                    y0, y1 = start, start + rise * (x1 - x0)
            out.append((x + float(x0), y + y0, x + float(x1), y + y1, t))
    return out


def _even_parts(top: np.ndarray, bottom: np.ndarray, least: float) -> list[tuple[int, int]]:
    """Where a wall goes on without a step, from column to column. A bump on it that is shorter than it is thick is no
    step: a line that ends at the wall, for example."""
    size = len(top)
    if size < 3 or max(np.ptp(top), np.ptp(bottom)) < 2:
        return [(0, size)]
    r = max(1, int(least / 3))
    smooth = [_median(edge, r) for edge in (top, bottom)]
    at = np.arange(size - 1)
    behind, ahead = np.maximum(at - r, 0), np.minimum(at + 1 + r, size - 1)
    thick = smooth[1] - smooth[0]
    step = np.maximum(STEP * np.minimum(thick[behind], thick[ahead]), 2)
    cuts = at[np.any([np.abs(edge[ahead] - edge[behind]) >= step for edge in smooth], axis=0)]
    groups = np.split(cuts, np.flatnonzero(np.diff(cuts) > 1) + 1) if cuts.size else []
    parts = list(pairwise([0, *(int(group.mean()) + 1 for group in groups), size]))
    if len(parts) > 40:  # a slope, not steps
        return [(0, size)]

    def band(part: tuple[int, int]) -> tuple[float, float]:
        return _middle(top[slice(*part)]), _middle(bottom[slice(*part)])

    def same(one: tuple[float, float], other: tuple[float, float]) -> bool:
        step = max(STEP * min(one[1] - one[0], other[1] - other[0]), 2)
        return abs(one[0] - other[0]) < step and abs(one[1] - other[1]) < step

    out = [parts[0]]
    k = 1
    while k < len(parts):
        part = parts[k]
        before, here = band(out[-1]), band(part)
        after = band(parts[k + 1]) if k + 1 < len(parts) else None
        if same(before, here):
            out[-1] = out[-1][0], part[1]
        elif after and same(before, after) and part[1] - part[0] < here[1] - here[0]:  # a bump
            out[-1] = out[-1][0], parts[k + 1][1]
            k += 1
        else:
            out.append(part)
        k += 1
    return out


def _middle(values: np.ndarray) -> float:
    """The median. For a few values, that of numpy takes ten times as long. So it does for the next function."""
    ordered = np.sort(values)
    return (float(ordered[(len(ordered) - 1) // 2]) + float(ordered[len(ordered) // 2])) / 2


def _median(values: np.ndarray, r: int) -> np.ndarray:
    """The median of each value and its `r` neighbors on both sides."""
    padded = np.concatenate((np.full(r, values[0]), values, np.full(r, values[-1])))
    return np.partition(np.lib.stride_tricks.sliding_window_view(padded, 2 * r + 1), r, axis=1)[:, r]


def _with_short_ones(pieces: list[Piece], least: float, most: float, jog: float) -> list[Piece]:
    """The pieces without those that belong to nothing, such as a letter. What stands between two windows may be shorter
    than the wall is thick, so it looks like a piece of a wall across. It goes with the others that are in line with it
    and as thick, and they only have to be long enough together. `jog`: how far apart their sides may be."""
    if not pieces:
        return []
    boxes = np.array([_box(piece) for piece in pieces])
    level = np.array([_is_level(piece) for piece in pieces])
    short = np.array([piece.length < SURE * piece.t for piece in pieces])

    def together(across: int) -> np.ndarray:
        """For every piece, how long all pieces are that are in line with it, compared to how thick they are, if it
        goes from left to right (across = 1) or up and down (0)."""
        lo, hi, long = boxes[:, across], boxes[:, across + 2], boxes[:, 3 - across] - boxes[:, 1 - across]
        here = short | (level == bool(across))
        lo2, hi2, long2 = lo[here], hi[here], long[here]
        total = [long2[(np.abs(lo2 - u) <= jog) & (np.abs(hi2 - v) <= jog)].sum() for u, v in zip(lo, hi, strict=True)]
        thick = hi - lo
        return np.where((thick >= least) & (thick <= most), total / np.maximum(thick, 1e-9), 0.0)

    from_left, up = together(1), together(0)
    as_it_is, turned = np.where(level, from_left, up), np.where(level, up, from_left)
    sure = ~short | (np.maximum(as_it_is, turned) >= SURE)
    x0, y0, x1, y1 = (boxes[sure] + (-3, -3, 3, 3)).T  # a little larger: they may be a line apart
    out = []
    for k, piece in enumerate(pieces):
        if sure[k]:
            out.append(piece if not short[k] or as_it_is[k] >= turned[k] else _turned(piece))
        elif piece.length >= 0.8 * piece.t:
            u0, v0, u1, v1 = boxes[k]
            if np.any((x0 <= u1) & (u0 <= x1) & (y0 <= v1) & (v0 <= y1)):
                out.append(piece)
    return out


def _box(piece: Piece) -> tuple[float, float, float, float]:
    """Left, top, right and bottom of a piece."""
    x, y = zip(*piece.corners(), strict=True)
    return min(x), min(y), max(x), max(y)


def _is_level(piece: Piece) -> bool:
    return abs(piece.b[0] - piece.a[0]) >= abs(piece.b[1] - piece.a[1])


def _turned(piece: Piece) -> Piece:
    """The same rectangle as a piece in the other direction."""
    x, y = (piece.a[0] + piece.b[0]) / 2, (piece.a[1] + piece.b[1]) / 2
    if _is_level(piece):
        return Piece((x, y - piece.t / 2), (x, y + piece.t / 2), piece.length)
    return Piece((x - piece.t / 2, y), (x + piece.t / 2, y), piece.length)

"""Walls with a pattern of lines in them, in a picture of a plan (raster_plan.py).

Architects hatch the walls that they cut through. When the gaps between these lines are closed, such a wall is a thick
stroke. But there are other lines close to each other in a plan: those of a window, tiles, words, the boards of a floor.
Mostly, the lines in walls are slanted, and hardly anything else is. So the slanted ones tell the walls from the rest.
Where walls have another pattern, all that is closed may be wall.
"""

import math
from collections.abc import Iterator
from typing import NamedTuple

import cv2
import numpy as np

from app.services.raster_walls import CLEAR, Widths, line_width, runs, wall_mask, wall_widths

HATCHES = 1 / 550, 1 / 370, 1 / 245, 1 / 165, 1 / 110  # of the picture's longer side: how far apart its lines may be
LETTER = 1 / 40  # of the picture's longer side: a letter is smaller
EDGE = 15  # how much darker or brighter it gets from one pixel to the next, at least
UPRIGHT = 8  # degrees: a line that is closer to level or upright isn't slanted
SAME = 7  # degrees: lines that go in the same direction
BOTH = 0.4  # as many go the other way: there are two kinds of walls
USUAL = 0.75  # of what may be wall has less of the pattern than the walls usually have. The rest is hatched for sure
SOME = 0.3  # of what is usual: where there is less of the pattern, there is no wall
LONG = 4, 2  # times as far as its lines may be apart: along such a part of a wall, there is as much of the pattern
THIN = 1.6  # times as thick as a line: what is hatched is thicker
FULL = 0.8  # of these walls, if the gaps between the lines in them are closed
FAINT = 6  # if there is less of it in the walls, they have no such pattern


class _Edges(NamedTuple):
    """Where it gets darker or brighter in a picture: how much, and which way (degrees, 0 to 180)."""

    amount: np.ndarray
    way: np.ndarray


def closed(ink: np.ndarray) -> Iterator[tuple[int, np.ndarray, Widths]]:
    """The ink with the gaps between its lines closed, up to one size after the other, and how thick what may be walls
    is then."""
    long_side = max(ink.shape)
    _, labels, stats, _ = cv2.connectedComponentsWithStats(ink.astype(np.uint8), connectivity=8)
    letters = np.maximum(stats[:, 2], stats[:, 3]) < long_side * LETTER
    lines = (ink & ~letters[labels]).astype(np.uint8)
    for part in HATCHES:
        size = math.ceil(long_side * part)
        filled = cv2.morphologyEx(lines, cv2.MORPH_CLOSE, np.ones((size, size), np.uint8)).astype(bool)
        widths = wall_widths(filled)
        if widths is not None and widths.length >= long_side / 4:
            yield size, filled, widths


def slanted_walls(image: np.ndarray, ink: np.ndarray) -> Iterator[tuple[np.ndarray, Widths]]:
    """What has a pattern of slanted lines in it, for one size after the other of the gaps between them."""
    edges, line = None, line_width(ink)
    thinnest = THIN * line + 1
    for size, filled, _ in closed(ink):
        thin = max(thinnest, size)
        edges = edges or _edges(image)
        hatched = _hatched(_opened(filled, thin, size, line), edges, size, line)
        if hatched is None:
            continue
        # Between the two halves of a wall, there may be other lines, or none.
        near = np.ones((2 * size + 1,) * 2, np.uint8)
        hatched = filled & cv2.morphologyEx(hatched.astype(np.uint8), cv2.MORPH_CLOSE, near).astype(bool)
        walls = _opened(hatched | _opened(ink, CLEAR * line, size, line), thin, size, line)
        whole = np.any(
            [cv2.morphologyEx(walls.astype(np.uint8), cv2.MORPH_CLOSE, way) for way in (near[:1], near[:, :1])], axis=0
        )
        full = np.count_nonzero(walls) / max(np.count_nonzero(whole), 1)
        if full < FULL:  # there are still gaps between the lines
            continue
        thick = wall_widths(walls, lines=0)
        if thick is not None and thick.length >= max(ink.shape) / 4:
            yield walls, thick._replace(line=line, lines=True)


def patterned_walls(ink: np.ndarray) -> Iterator[list[tuple[np.ndarray, Widths]]]:
    """What has any lines in it that are close to each other, for one size after the other of the gaps between them."""
    for size, filled, widths in closed(ink):
        # In furniture and on a floor, there are lines that are close to each other, too. Two of them are no wall.
        thick = [widths._replace(least=least) for least in (widths.least, size + 2 * widths.line)]
        yield [(wall_mask(filled, kind), kind) for kind in thick if kind.least >= widths.least]


def _opened(mask: np.ndarray, thin: float, size: int, line: float) -> np.ndarray:
    """What has room for a wall that is `thin` or thicker. Two slanted lines with a gap between them have none."""
    pair = math.floor(size + math.sqrt(2) * line) + 1  # px: the smallest square that is too large for them
    walls = _open(mask, pair, pair)
    thin = max(2, math.ceil(thin))
    if thin < pair:  # they aren't as long as a thin wall, either
        thick = np.minimum(runs(mask), runs(mask.T).T)
        strips = (thick >= thin) & (thick <= pair + 2)
        walls |= _open(strips, thin, 3 * pair - thin) | _open(strips, 3 * pair - thin, thin)
    return walls


def _open(mask: np.ndarray, height: int, width: int) -> np.ndarray:
    """What has room for a rectangle of that size."""
    return cv2.morphologyEx(mask.astype(np.uint8), cv2.MORPH_OPEN, np.ones((height, width), np.uint8)).astype(bool)


def _edges(image: np.ndarray) -> _Edges:
    """All edges of a picture."""
    gray = image.astype(np.float32)
    dx, dy = (cv2.Scharr(gray, cv2.CV_32F, *way) / 16 for way in ((1, 0), (0, 1)))
    amount = cv2.magnitude(dx, dy)
    amount[amount < EDGE] = 0
    return _Edges(amount, np.degrees(np.arctan2(dy, dx)) % 180)


def _hatched(walls: np.ndarray, edges: _Edges, size: int, line: float) -> np.ndarray | None:
    """The part of what may be walls that has the usual pattern of slanted lines in it."""
    slanted = walls & (edges.amount > 0) & (np.abs(edges.way % 90 - 45) < 45 - UPRIGHT)
    if not slanted.any():
        return None
    share = np.bincount(edges.way[slanted].astype(int), weights=edges.amount[slanted], minlength=180)
    share = np.convolve(np.concatenate((share[-SAME:], share, share[:SAME])), np.ones(2 * SAME + 1), "valid")
    ways = [int(np.argmax(share))]
    if share[-ways[0] % 180] >= BOTH * share[ways[0]]:  # some walls are hatched the other way
        ways.append(-ways[0] % 180)
    same = np.any([np.abs((edges.way - way + 90) % 180 - 90) <= SAME for way in ways], axis=0)
    pattern = np.where(walls & same, edges.amount, 0).astype(np.float32)
    # In a small picture, a thin wall shows it only between its outlines, in one or two rows of pixels.
    level = runs(walls) >= runs(walls.T).T
    wide = 2 * (math.ceil(line) + 2) + 1
    found = walls
    for length in LONG:
        long = int(length * size) | 1
        rows = cv2.dilate(np.where(level, cv2.blur(pattern, (long, 1)), 0), np.ones((wide, 1), np.uint8))
        columns = cv2.dilate(np.where(level, 0, cv2.blur(pattern, (1, long))), np.ones((1, wide), np.uint8))
        much = np.where(level, rows, columns)
        enough = SOME * float(np.quantile(much[walls], USUAL))
        if enough < SOME * FAINT:
            return None
        found = found & (much >= enough)
    return found

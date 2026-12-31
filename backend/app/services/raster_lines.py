"""The lines in a picture of a plan, apart from its walls (raster_plan.py), and what is drawn at some places in it."""

import math
from typing import NamedTuple

import cv2
import numpy as np

from app.services.raster_walls import Widths

PAPER = (3, 6, 10)  # px from a wall: how bright the paper is there. Right beside it may be the line of a sofa


class Lines(NamedTuple):
    """The ink of a picture, for what is drawn in the gaps."""

    image: np.ndarray  # how bright it is
    walls: np.ndarray
    thin: np.ndarray  # lines, and not walls or other filled shapes; a pixel wider than drawn on each side
    all: np.ndarray  # as wide as drawn
    sums: np.ndarray  # how many pixels of these thin lines are above and to the left of each place
    width: float  # how thick a line is
    hollow: bool  # the walls are two lines each


def lines_of(image: np.ndarray, ink: np.ndarray, walls: np.ndarray, widths: Widths, hollow: bool) -> Lines:
    """The ink apart from the walls."""
    k = max(3, math.ceil(widths.least), math.ceil(widths.line) + 1)
    filled = cv2.morphologyEx(ink.astype(np.uint8), cv2.MORPH_OPEN, np.ones((k, k), np.uint8))
    filled = cv2.dilate(filled | walls.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    thin = cv2.dilate((ink & ~filled).astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    return Lines(image, walls, thin, ink, cv2.integral(thin.astype(np.uint8)), widths.line, hollow)


def on(mask: np.ndarray, points: np.ndarray) -> np.ndarray:
    """Whether the mask is set at each of the points (x, y in the last axis). Outside of the picture it isn't."""
    x, y = np.floor(points[..., 0]).astype(int), np.floor(points[..., 1]).astype(int)
    h, w = mask.shape
    if x.size and x.min() >= 0 and y.min() >= 0 and x.max() < w and y.max() < h:
        return mask.take(y * w + x)  # as nearly always. Without a look at each of them, this takes half as long
    inside = (x >= 0) & (y >= 0) & (x < w) & (y < h)
    out = np.zeros(x.shape, bool)
    out[inside] = mask[y[inside], x[inside]]
    return out


def brightness(image: np.ndarray, points: np.ndarray) -> np.ndarray:
    """How bright the picture is at each of the points (x, y in the last axis)."""
    x, y = (np.clip(points[..., k].astype(int), 0, image.shape[1 - k] - 1) for k in (0, 1))
    return image[y, x].astype(float)


def paper_beside(lines: Lines, along: np.ndarray, across: np.ndarray) -> np.ndarray:
    """How bright the paper is on both sides of a wall, at each place along its middle. `across`: from one face of the
    wall to the other."""
    beside = np.array([across / 2 + across / math.hypot(*across) * k for k in PAPER])
    sides = (brightness(lines.image, along + side * beside).max(axis=1) for side in (1, -1))
    return np.stack(list(sides), axis=1)


def share_of(mask: np.ndarray, p, q, width: float) -> float:
    """How much of the strip from p to q is set in the mask."""
    length = math.dist(p, q)
    if length < 1:
        return 1.0
    d = np.array(((q[0] - p[0]) / length, (q[1] - p[1]) / length))
    n = np.array((-d[1], d[0]))
    along = np.arange(0.5, length, max(1.0, length / 200))
    beside = np.linspace(-width / 2, width / 2, max(3, int(width / 2)))
    return float(on(mask, np.array(p) + along[:, None, None] * d + beside[None, :, None] * n).mean())


def cross(a, b) -> float:
    return a[0] * b[1] - a[1] * b[0]


def dot(a, b) -> float:
    return a[0] * b[0] + a[1] * b[1]


def minus(a, b) -> tuple[float, float]:
    return a[0] - b[0], a[1] - b[1]

"""The swings of doors in a picture of a plan (raster_plan.py): a quarter circle around the hinge, and the open leaf.

Both can be drawn in many ways. The circle may be dashed, or end where the leaf does when that is drawn half open. The
hinge may be at the end of a wide frame.
"""

import math
from functools import lru_cache
from itertools import product
from typing import NamedTuple

import cv2
import numpy as np

from app.services.raster_lines import Lines, dot, minus, on

SWING = 0.8  # share of a quarter circle that is drawn
WEAK_SWING = 0.55  # enough with a leaf
LEAF = 0.85  # share of an open leaf that is drawn
CLEAR = 0.85  # share of the swing and of the leaf, where nothing else tells that there is a door
DASHES = 3.5, 12  # there are so many of them in a quarter circle that is dashed
DASH = 0.5, 0.6, 0.7, 0.8  # so long they are, compared to the way from one to the next
SHORT = 5  # points of that circle: this way isn't shorter, or one couldn't tell
POINTS = 48  # of that circle, where they are compared
OTHERS = 0.1  # how much farther or closer to each other they are than in the other doors of the plan, at most
LIKE_OTHERS = 0.75  # and so much more is drawn where the dashes would be, then
DASHED = 0.45  # share of such a circle that is drawn
RULED = 0.85  # so much more is drawn where the dashes would be than between them
AJAR = 0.4  # of its length: how far a leaf reaches out of the wall, at least, that isn't drawn wide open
EMPTY = 0.25  # share of ink between such a leaf and the wall, at most
FREE = 0.5  # and beside the quarter circle of a door
LITTLE = 0.2  # of its length in pixels: with fewer thin lines beside a gap, there is no door
AROUND = 0.3  # of its length: how far around that circle are the others that it has to differ from
CLEARLY = 0.4  # so much more is drawn of it than of those, if a part is missing
AWAY = math.radians(30)  # there isn't a wall any more beside that circle, as at its beginning


class Fit(NamedTuple):
    """How a leaf fills a gap. All of it is compared to the width of the gap."""

    least: float  # how long the leaf is
    most: float
    seen: float = 0.6  # share of its quarter circle that is outside of the wall, at least
    insets: tuple[float, ...] = (0.0, 0.03, 0.06)  # how far from the end of the gap its hinge is
    uneven: float = 1.0  # how much farther the one end of the leaf is from the end of the gap than the other, at most


WHOLE = Fit(0.8, 1.08)  # frames make it narrower
HALF = Fit(0.4, 0.56, seen=0.75)  # each leaf of a double door
PART = Fit(0.3, 0.85)  # it has something else beside it
FRAMED = Fit(0.62, 0.86, insets=(0.08, 0.11, 0.14, 0.17), uneven=0.08)  # between the wide parts of a frame


class Swing(NamedTuple):
    """How much of an open door is drawn: the shares of its quarter circle and of its leaf."""

    arc: float = 0.0
    leaf: float = 0.0
    line: tuple = ()  # the leaf, from the hinge to its other end
    ajar: bool = False  # it isn't drawn wide open
    dashes: float = 0.0  # px from one dash of the quarter circle to the next, if there are any

    def drawn(self) -> float:
        """At least 1 for a door."""
        return max(self.arc / SWING, min(self.arc / WEAK_SWING, self.leaf / LEAF)) * (1.0 if self.leaf >= LEAF else 0.9)

    def sure(self) -> float:
        """The share of either of them that less is drawn of."""
        return min(self.arc, self.leaf)

    def rank(self) -> tuple[float, float]:
        """The one with the highest is the best."""
        return self.drawn(), self.sure()


def swing(lines: Lines, jamb, toward, away, g: float, t: float, fit: Fit, dashes: float = 0.0) -> Swing:
    """The best quarter circle around a hinge at this jamb, from the other jamb to the open leaf that points away from
    the wall. The hinge is near either face of the wall, or in between. What is inside the wall doesn't count: there may
    be the lines of a window. `dashes`: how far they are from each other in the other doors, if those are dashed."""
    radius = np.arange(fit.least * g, fit.most * g + 0.01, max(1.0, g / 80))
    angles = np.radians(np.linspace(8, 82, int(np.clip(g, 16, 60))))
    turn = np.cos(angles)[:, None] * toward + np.sin(angles)[:, None] * away  # (angles, 2)
    inset = np.array(fit.insets) * g
    fits = np.abs(g - radius - 2 * inset[:, None]) <= fit.uneven * g  # (insets, radii)
    best = Swing()
    reach = radius[-1] + inset[-1] + 1
    if _amount(lines, jamb + away * t / 2, jamb + toward * reach + away * (t / 2 + reach)) < LITTLE * radius[0]:
        return best
    for off in np.linspace(t / 2, -t / 2, 5 if t >= 16 else 3):
        out = off + radius[:, None] * np.sin(angles) > t / 2 + 2  # (radii, angles)
        if out[-1].mean() < fit.seen:
            continue
        hinges = jamb + inset[:, None] * toward + away * off  # (insets, 2)
        points = hinges[:, None, None] + radius[None, :, None, None] * turn  # (insets, radii, angles, 2)
        seen = on(lines.thin, points) & out & fits[..., None]
        share = seen.sum(axis=2) / np.maximum(out.sum(axis=1), 1)
        i, r = np.unravel_index(int(np.argmax(share)), share.shape)
        if share[i, r] >= DASHED:
            r = int(np.median(np.flatnonzero(share[i] >= share[i, r] - 0.02)))  # the line is a few pixels thick
            hinge, length, arc = hinges[i], float(radius[r]), float(share[i, r])
            leaf, apart = float(_leaf(lines, hinge, away, toward, length)), 0.0
            if arc < CLEAR <= leaf:
                even, k, m, way = _most_even(seen, out, share, radius * (angles[1] - angles[0]), dashes)
                if even >= (LIKE_OTHERS if dashes else RULED):
                    i, r, hinge, length, arc, apart = k, m, hinges[k], float(radius[m]), CLEAR, way
                    leaf = float(_leaf(lines, hinge, away, toward, length))
            if arc < WEAK_SWING:
                continue
            found = Swing(arc, leaf, (tuple(hinge), tuple(hinge + away * length)), dashes=apart)
            free = turn[out[r] & (angles >= AWAY)]
            if found.rank() > best.rank() and _is_a_line(lines, hinge, length, free, float(share[i, r]), apart > 0):
                best = found
        if best.leaf < LEAF:
            far = off + radius[:, None] * np.sin(angles) - t / 2 >= AJAR * radius[:, None]
            best = max(best, _ajar(lines, hinges, radius, turn, seen, out, far), key=Swing.rank)
    return best


def _amount(lines: Lines, one: np.ndarray, other: np.ndarray) -> int:
    """How many pixels of thin lines there are in the box between two corners."""
    first, last, size = np.floor(np.minimum(one, other)), np.ceil(np.maximum(one, other)), lines.thin.shape[::-1]
    (x0, y0), (x1, y1) = np.clip(np.stack((first, last)), 0, size).astype(int)
    return int(lines.sums[y1, x1]) - int(lines.sums[y0, x1]) - int(lines.sums[y1, x0]) + int(lines.sums[y0, x0])


def _most_even(seen, out, share, steps: np.ndarray, dashes: float) -> tuple[float, int, int, float]:
    """The quarter circle with the most even dashes: how even these are, the numbers of its hinge and of its radius, and
    how far it is from one dash to the next. `seen`: which points of the circles are drawn, `out`: which ones are
    outside of the wall, `share`: how many of these are drawn, `steps`: how far they are from each other."""
    hinge, radius = np.nonzero(share >= max(DASHED, float(share.max()) - 0.1))
    outside = out[radius.min()]
    lengths = np.count_nonzero(outside) * steps[radius]
    even, many = evenly(seen[hinge, radius][:, outside], lengths / dashes if dashes else None)
    k = int(np.argmax(even))
    return float(even[k]), int(hinge[k]), int(radius[k]), float(lengths[k] / many[k])


def evenly(seen: np.ndarray, others: np.ndarray | None) -> tuple[np.ndarray, np.ndarray]:
    """How well lines fit a dashed one, by which of their points (last axis) are drawn: how much more is drawn where the
    dashes are than between them. And how many dashes there are. They are equally long, and equally far from each other.
    Nothing else in a plan is. `others`: how many there are if they are like those in the other doors of the plan."""
    points = seen.shape[-1]
    patterns, dashes, gaps = _dashed()
    if others is None:
        like = (dashes >= DASHES[0]) & (dashes <= min(DASHES[1], points / SHORT)) & (gaps >= 3)
        near = np.True_
    else:
        off = np.maximum(OTHERS * others, 0.25)
        like = (dashes >= (others - off).min()) & (dashes <= (others + off).max())
        near = np.abs(dashes[like] - others[..., None]) <= off[..., None]
    if not like.any():
        return np.zeros(seen.shape[:-1]), np.ones(seen.shape[:-1])
    seen = seen[..., ((np.arange(POINTS) + 0.5) * points / POINTS).astype(int)]
    # Not `@`: its threads would wait for those of other uploads.
    fits = np.where(near, np.einsum("...p,qp->...q", seen.astype(np.float32), patterns[like]), 0.0)
    return fits.max(axis=-1), dashes[like][fits.argmax(axis=-1)]


@lru_cache(maxsize=1)
def _dashed() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """What dashed lines with two gaps or more look like, each in so many points. Multiplied with one that is seen, this
    makes the share that is drawn where the dashes are, less that between them. And how many dashes and gaps it has."""
    lines, dashes = [], []
    for number in np.arange(2.25, 1.2 * DASHES[1], 0.25):
        for dash, start in product(DASH, np.arange(0, 1, 0.5 * number / POINTS)):
            lines.append(((np.arange(POINTS) + 0.5) / POINTS * number + start) % 1 < dash)
            dashes.append(number)
    drawn = np.array(lines, np.float32)
    gaps = np.count_nonzero(np.diff(drawn, axis=1) < 0, axis=1)
    drawn, dashes, gaps = drawn[gaps >= 2], np.array(dashes)[gaps >= 2], gaps[gaps >= 2]
    rest = 1 - drawn
    return drawn / drawn.sum(axis=1, keepdims=True) - rest / rest.sum(axis=1, keepdims=True), dashes, gaps


def _is_a_line(lines: Lines, hinge, length: float, turn: np.ndarray, share: float, dashed: bool) -> bool:
    """Whether a quarter circle is a line, with nothing on both sides of it. In a pattern or in a gray area, any circle
    seems to be drawn. `share`: how much of this one is."""
    beside = lines.width / 2 + 4
    if any(on(lines.all, hinge + (length + side) * turn).mean() > FREE for side in (-beside, beside)):
        return False
    if share >= SWING:
        return True
    others = np.arange(-AROUND * length, AROUND * length, 2)
    others = others[np.abs(others) >= beside]
    around = on(lines.thin, hinge + (length + others)[:, None, None] * turn).mean() if len(others) else 0.0
    return share - around >= (share / 2 if dashed else CLEARLY)


def _ajar(lines: Lines, hinges, radius, turn, seen, out, far) -> Swing:
    """The best swing of a door that isn't drawn wide open. The circle ends where the leaf does, so both have to be
    there. `seen`: which points of the circles are drawn, `out`: which ones are outside of the wall, `far`: which ones
    are far enough from it for the end of a leaf."""
    best = Swing()
    least = np.where(far, np.cumsum(out, axis=1), out.shape[1]).min(axis=1)  # points of the shortest one, by its radius
    if not np.any(np.count_nonzero(seen, axis=2) >= SWING * least):
        return best  # as mostly
    score = np.where(far, np.cumsum(np.where(seen, 1, -2) * out, axis=2), 0)  # (insets, radii, angles)
    for hinge, drawn, scores in zip(hinges, seen, score, strict=True):
        r, end = np.unravel_index(int(np.argmax(scores)), scores.shape)
        share = drawn[r, : end + 1].sum() / max(int(out[r, : end + 1].sum()), 1)
        if scores[r, end] <= 0 or share < SWING:
            continue
        length = float(radius[r])
        inside = hinge + (np.arange(0.4, 0.86, 0.05) * length)[:, None, None] * turn[end // 4 : end * 3 // 4 + 1]
        if on(lines.all, inside).mean() > EMPTY:
            continue
        about = turn[max(end - 4, 0) : end + 5]
        leaves = _leaf(lines, hinge, about, about[:, ::-1] * (-1, 1), length)
        k = int(np.argmax(leaves))
        if leaves[k] > max(best.leaf, LEAF):
            best = Swing(float(share), float(leaves[k]), (tuple(hinge), tuple(hinge + about[k] * length)), True)
    return best


def _leaf(lines: Lines, hinge: np.ndarray, n: np.ndarray, u: np.ndarray, length: float) -> np.ndarray:
    """How much of an open leaf is drawn: a line from the hinge in direction n. `u` is at a right angle to that. There
    may be many of both."""
    along = np.linspace(0.15, 0.95, int(np.clip(length / 2, 8, 40))) * length
    beside = np.arange(-0.08 * length - 1, 0.08 * length + 1.01)
    points = hinge + along[:, None, None] * n[..., None, None, :] + beside[None, :, None] * u[..., None, None, :]
    return on(lines.all, points).mean(axis=-2).max(axis=-1)


def exact_leaf(dark: np.ndarray, p, q, t: float, hinge, latch, tip) -> tuple:
    """A leaf in the gap from p to q, from its hinge to its other end, where the quarter circle around the hinge is
    darkest. `dark`: how dark the lines are, `latch`: where the closed door ends, `tip`: where the leaf seems to end."""
    hinge, tip, width = np.array(hinge), np.array(tip), math.dist(p, q)
    d = np.array(minus(q, p)) / width
    first = dot(d, minus(hinge, p)) <= dot(d, minus(latch, p))
    jamb, toward = np.array(p if first else q), d if first else -d
    away = np.array((-d[1], d[0]))
    away *= math.copysign(1.0, dot(away, tip - hinge))
    length = math.dist(hinge, tip)
    opened = math.atan2(dot(away, tip - hinge), dot(toward, tip - hinge))
    angles = np.linspace(math.radians(8), opened - math.radians(8), 48)
    inset, off = dot(toward, hinge - jamb), dot(away, hinge - jamb)
    fine = max(1.0, length / 80)
    for reach, step in ((0.12 * length, fine), (fine, fine / 3)):
        insets, offs, radii = (np.arange(at - reach, at + reach + step / 2, step) for at in (inset, off, length))
        insets = insets[(insets >= -WHOLE.insets[1] * width) & (insets <= 0.2 * width)]
        offs = offs[np.abs(offs) <= t / 2 + 1]
        if not len(insets) or not len(offs):
            break
        i, o, r = (values.reshape(-1, 1) for values in np.meshgrid(insets, offs, radii, indexing="ij"))
        along, across = i + r * np.cos(angles), o + r * np.sin(angles)
        x, y = (jamb[k] + along * toward[k] + across * away[k] - 0.5 for k in (0, 1))
        seen = cv2.remap(dark, x.astype(np.float32), y.astype(np.float32), cv2.INTER_LINEAR)
        out = across > t / 2 + 2  # what is inside the wall doesn't count
        k = int(np.argmax((seen * out).sum(axis=1) / np.maximum(out.sum(axis=1), len(angles) / 2)))
        inset, off, length = float(i[k, 0]), float(o[k, 0]), float(r[k, 0])
    hinge = jamb + inset * toward + off * away
    return tuple(hinge), tuple(hinge + length * (math.cos(opened) * toward + math.sin(opened) * away))

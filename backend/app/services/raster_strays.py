"""Pieces that look like walls in a picture and are none (raster_plan.py): furniture, open doors, and what is on the
page beside the plan.
"""

import math

import numpy as np

from app.services.raster_gaps import OPENINGS, PARALLEL, Gap, Neighbors, Pieces
from app.services.raster_lines import cross, dot
from app.services.raster_rooms import Spaces
from app.services.raster_walls import Piece

LINING = 1.5  # how much thicker a wall is than what stands along it
ISLAND = 0.2  # of the length of the plan's walls: what belongs together and is shorter may be furniture
PAGE = 0.6  # of what a frame goes around: at least so much is free, apart from its title block


def lining(pieces: list[Piece], gaps: list[Gap] = ()) -> list[Piece]:
    """Pieces that run close along a thicker wall and the windows in it: no wall, but the back of a bed or of a cupboard
    in a small picture."""
    windows = [Piece(gap.p, gap.q, gap.thick) for gap in gaps if gap.kind == "window"]
    everything = Pieces([*pieces, *windows])
    found = []
    for piece in pieces:
        d = piece.d
        off = np.abs(cross(d, (everything.middle - piece.a).T))
        ends = np.array([dot(d, (p - piece.a).T) for p in (everything.a, everything.b)])
        along = np.minimum(ends.max(axis=0), piece.length) - np.maximum(ends.min(axis=0), 0)
        close = off - (everything.t + piece.t) / 2 < piece.t
        thicker = everything.t >= LINING * piece.t
        parallel = np.abs(cross(d, everything.d.T)) <= PARALLEL
        if along[close & thicker & parallel & (along > 0)].sum() >= 0.8 * piece.length:
            found.append(piece)
    return found


def leaves_of(gaps: list[Gap], pieces: list[Piece]) -> list[Piece]:
    """The pieces that are open leaves of doors, not walls."""
    found = np.zeros(len(pieces), bool)
    everything = Pieces(pieces)
    for hinge, tip in (line for gap in gaps for line in gap.leaves):
        length = math.dist(hinge, tip)
        d = (tip[0] - hinge[0]) / length, (tip[1] - hinge[1]) / length
        ends = [(p - hinge).T for p in (everything.a, everything.b)]
        found |= np.all([np.abs(cross(d, p)) <= 0.12 * length for p in ends], axis=0) & np.all(
            [np.abs(dot(d, p) / length - 0.515) <= 0.635 for p in ends], axis=0
        )
    return [piece for piece, is_leaf in zip(pieces, found, strict=True) if is_leaf and not piece.post]


def loose(walls: Neighbors, gaps: list[Gap], shortest: float) -> list[Piece]:
    """Pieces that belong to nothing: shorter than `shortest`, and neither touching a wall nor beside a door, nor
    between two gaps that lead to walls. A line of furniture that a letter is written on, for example."""
    around: dict[int, list[Gap]] = {piece.id: [] for piece in walls.pieces}
    for gap in gaps:
        if gap.kind != "open":
            around[gap.piece.id].append(gap)
            around[gap.partner.id].append(gap)
    touches = {k for pair in _touching(walls) for k in pair}

    def belongs(piece: Piece) -> bool:
        beside = around[piece.id]
        return len(beside) > 1 or any(gap.kind == "solid" or gap.leaves for gap in beside) or piece.id in touches

    return [piece for piece in walls.pieces if piece.length < shortest and not belongs(piece)]


def islands(walls: Neighbors, gaps: list[Gap]) -> list[Piece]:
    """Pieces that neither touch the walls of the plan nor lead to them through a door or a window: the back and the
    arms of a sofa, for example."""
    group = _groups(walls, gaps)
    length = np.bincount(group, weights=[piece.length for piece in walls.pieces])
    return [piece for piece in walls.pieces if length[group[piece.id]] < ISLAND * length.max()]


def frame(walls: Neighbors, gaps: list[Gap], shape: tuple[int, int]) -> list[Piece]:
    """A frame around the page, with the title block that touches it. It goes around everything else, and there are no
    doors and windows in it, but a lot of room."""
    group = _groups(walls, [gap for gap in gaps if gap.kind == "solid"])
    openings = {group[piece.id] for gap in gaps if gap.kind in OPENINGS for piece in (gap.piece, gap.partner)}
    low, high = _boxes(walls.pieces)
    for k in set(group.tolist()) - openings:
        own = group == k
        first, last = low[own].min(axis=0), high[own].max(axis=0)
        around = first < low[~own].min(axis=0, initial=np.inf), last > high[~own].max(axis=0, initial=-np.inf)
        if own.sum() >= 4 and np.all(around):
            pieces = [piece for piece in walls.pieces if own[piece.id]]
            if max(Spaces(pieces, [], shape).area) >= PAGE * np.prod(last - first):
                return pieces
    return []


def beside_plan(walls: Neighbors, gaps: list[Gap]) -> list[Piece]:
    """Something small beside the plan, such as a logo. One of its ends may point at a wall by chance."""
    group = _groups(walls, [gap for gap in gaps if gap.kind != "doorway"])
    length = np.array([piece.length for piece in walls.pieces])
    low, high = _boxes(walls.pieces)
    empty = [(group[gap.piece.id], group[gap.partner.id]) for gap in gaps if gap.kind == "doorway"]
    for k in np.unique(group):
        own = group == k
        if length[own].sum() < ISLAND * length[~own].sum() and sum((k in pair) for pair in empty) <= 1:
            before = high[own].max(axis=0) < low[~own].min(axis=0)
            if np.any(before | (low[own].min(axis=0) > high[~own].max(axis=0))):
                return [piece for piece in walls.pieces if own[piece.id]]
    return []


def _boxes(pieces: list[Piece]) -> tuple[np.ndarray, np.ndarray]:
    """The smallest and the largest x and y of every piece."""
    corners = np.array([piece.corners() for piece in pieces])  # (pieces, corners, 2)
    return corners.min(axis=1), corners.max(axis=1)


def _groups(walls: Neighbors, gaps: list[Gap]) -> np.ndarray:
    """A number for each piece: the same one for those that touch or lead to each other through these gaps."""
    group = np.arange(len(walls.pieces))
    links = [(gap.piece.id, gap.partner.id) for gap in gaps if gap.kind != "open"]
    for one, other in _touching(walls) + links:
        group[group == group[other]] = group[one]
    return group


def _touching(walls: Neighbors) -> list[tuple[int, int]]:
    """The pieces that end at others, by their numbers."""
    ends = [(piece, at_b) for piece in walls.pieces for at_b in (True, False)]
    return [(piece.id, other.id) for piece, at_b in ends for other in walls.ahead(piece, at_b).touching]

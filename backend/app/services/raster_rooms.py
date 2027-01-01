"""What the rooms of a plan tell about the gaps in its walls, and about the plan (raster_plan.py).

What is drawn in a gap doesn't always say what it is. A sliding door is a line across the gap, as the glass of a window
is, and some plans show their windows as empty gaps, as others do with their doors. So this looks at both sides of a
gap: a window leads outside, and everybody can get into every room.
"""

import math

import cv2
import numpy as np

from app.services.raster_gaps import OPENINGS, Gap
from app.services.raster_walls import Piece

SKETCH = 1000  # px: the longer side of the copy that the rooms are looked for in
OUTSIDE, NOTHING = 0, -1
DOOR = (0.55, 1.3)  # m: how wide a door usually is
SLIDING = 2.6  # m: how wide it may be
BESIDE = (0.55, 1.1)  # m: an empty gap between the end of a wall and one that crosses, if it is a door
ROOM = 2.0  # m²: a smaller room is a niche or a shower
CLEARLY = 2  # times as many windows are empty as have glass drawn in them
SOME = 50  # pieces of wall: of fewer, one can't tell whether they are a plan
UNLIKELY = 0.5  # what is_no_plan works out: 6 or more for plans, and 0.25 for a page of text


class Spaces:
    """The rooms between the walls, and what is outside of them, on a small copy of the picture."""

    def __init__(self, pieces: list[Piece], gaps: list[Gap], shape: tuple[int, int]) -> None:
        """`gaps`: those that are closed."""
        self.small = min(1.0, SKETCH / max(shape))
        solid = np.zeros((int(shape[0] * self.small) + 4, int(shape[1] * self.small) + 4), np.uint8)
        walls = [(piece.a, piece.b, piece.t) for piece in pieces]
        for a, b, t in walls + [(gap.p, gap.q, gap.thick) for gap in gaps]:
            cv2.line(solid, self._at(a), self._at(b), 1, max(1, round(t * self.small)))
        count, labels, stats, _ = cv2.connectedComponentsWithStats(1 - solid, connectivity=4)
        x, y, w, h, area = stats.T
        inside = (x > 0) & (y > 0) & (x + w < solid.shape[1]) & (y + h < solid.shape[0])
        inside[0] = False  # the walls
        number = np.where(inside, np.cumsum(inside), OUTSIDE)
        number[0] = NOTHING
        self.labels = number[labels]
        self.area = np.concatenate(([0.0], area[inside])) / self.small**2  # px², from room 1 on

    def _at(self, point) -> tuple[int, int]:
        return round(point[0] * self.small) + 2, round(point[1] * self.small) + 2

    def beside(self, gap: Gap) -> tuple[int, int]:
        """The numbers of the rooms on the right and on the left side of a gap."""
        p, q = np.array(gap.p), np.array(gap.q)
        first = gap.thick / 2 + 1.5 / self.small
        found = []
        for side in (1, -1):
            seen = []
            for along in (0.5, 0.3, 0.7):
                for step in range(4):
                    x, y = self._at(p + (q - p) * along + gap.right * side * (first + step / self.small))
                    there = 0 <= y < self.labels.shape[0] and 0 <= x < self.labels.shape[1]
                    if (label := int(self.labels[y, x]) if there else OUTSIDE) != NOTHING:
                        seen.append(label)
                        break
            found.append(max(seen, key=seen.count) if seen else NOTHING)
        return found[0], found[1]


def plan_area(pieces: list[Piece], gaps: list[Gap], shape: tuple[int, int]) -> tuple[float, int]:
    """How much of a plan these walls are, in pixels: the area of the rooms that they, their doors and their windows
    enclose. A single one counts half, it may be a frame around the page. And walls that lead nowhere make it less
    likely. Also returns how many rooms there are."""
    rooms = Spaces(pieces, [gap for gap in gaps if gap.kind != "open"], shape).area
    if rooms.sum() == 0:
        return 0.0, 0
    one = np.clip((rooms.max() / rooms.sum() - 0.8) / 0.2, 0, 1)
    nowhere = sum(gap.kind == "open" for gap in gaps) / max(len(gaps), 1)
    return float(rooms.sum() * (1 - 0.5 * one) * (1 - 0.5 * nowhere)), int(np.count_nonzero(rooms))


def looks_right(gaps: list[Gap]) -> float:
    """What the gaps tell about the walls beside them: the larger, the likelier it is that these are the walls. A door's
    swing only fits into the right gap. Of anything else, such as a pattern, most lines end without a reason."""
    doors = sum(bool(gap.leaves) for gap in gaps)
    nothing = sum(gap.kind == "open" or (gap.kind == "solid" and not gap.box) for gap in gaps)
    return (1 + doors) / (1 + nothing)


def is_no_plan(pieces: list[Piece], gaps: list[Gap], area: float) -> bool:
    """Whether this is a page of text, a photo or a pattern. Walls are much longer than they are thick, they enclose
    rooms, and what is between them are mostly doors and windows. `area`: that of the rooms (plan_area)."""
    if len(pieces) <= SOME:
        return False
    corners = np.concatenate([piece.corners() for piece in pieces])
    rooms = area / max(float(np.prod(np.ptp(corners, axis=0))), 1.0)
    openings = (1 + sum(gap.kind in OPENINGS for gap in gaps)) / (1 + len(gaps))
    long = sum(piece.length**2 / piece.t for piece in pieces) / sum(piece.length for piece in pieces)
    return rooms * openings * long < UNLIKELY


def settle_by_rooms(pieces: list[Piece], gaps: list[Gap], shape: tuple[int, int], ppm: float) -> None:
    """Corrects what is in the gaps by what they lie between."""
    swings = any(gap.leaves for gap in gaps)
    beside = [gap for gap in gaps if gap.kind == "open" and not gap.in_line and _is(gap, BESIDE, ppm)]
    if swings:  # where doors are drawn, nothing is no door
        beside = []
    spaces = Spaces(pieces, [gap for gap in gaps if gap.kind != "open"] + beside, shape)
    for gap in gaps:
        gap.rooms = spaces.beside(gap)
    large = [area >= ROOM * ppm**2 for area in spaces.area]
    for gap in beside:
        if _divides(gap) and all(room == OUTSIDE or large[room] for room in gap.rooms):
            gap.kind = "doorway"
    _empty_windows(gaps, pieces, swings, len(large), ppm)
    for gap in gaps:
        if gap.kind == "doorway" and gap.width / ppm < DOOR[0]:  # nobody gets through
            gap.kind = "solid"
    _ways_in(gaps, large, ppm)


def _divides(gap: Gap) -> bool:
    """Whether there are two different rooms, or a room and what is outside, on the two sides of a gap."""
    return NOTHING not in gap.rooms and gap.rooms[0] != gap.rooms[1]


def _empty_windows(gaps: list[Gap], pieces: list[Piece], swings: bool, rooms: int, ppm: float) -> None:
    """Some plans show a window as an empty gap or, where walls are two lines, as an empty box."""
    outer = [gap for gap in gaps if _divides(gap) and OUTSIDE in gap.rooms]
    glass = sum(gap.kind == "window" and _has_glass(gap) for gap in outer)
    boxes = [gap for gap in outer if gap.box and not _at_a_crossing(gap, pieces)]
    empty = [gap for gap in outer if gap.kind == "doorway"]
    if not swings:  # doors are empty gaps, too
        ways_in = _entrances(empty, [gap for gap in gaps if _is_way(gap) and OUTSIDE not in gap.rooms], rooms, ppm)
        empty = [gap for gap in empty if not any(gap is way for way in ways_in)]
    elif not any(gap.leaves for gap in outer):
        empty = []
    for windows in (boxes, empty):
        if len(windows) >= CLEARLY * glass:
            for gap in windows:
                gap.kind = "window"


def _entrances(outer: list[Gap], inner: list[Gap], rooms: int, ppm: float) -> list[Gap]:
    """Which of the gaps in the outer walls are doors, where nothing tells them from windows: one for all rooms that one
    gets to from there. It is as wide as a door, and most of the other rooms are behind the same one: the hallway."""
    inside = _connected(inner, rooms)
    doors = np.bincount([room for gap in inner for room in gap.rooms], minlength=rooms)
    likely = {}
    for gap in outer:
        room = max(gap.rooms)
        odd = max(abs(gap.width / ppm - 0.9) - 0.1, 0)
        group = int(inside[room])
        likely[group] = min(
            likely.get(group, (math.inf, 0, gap)), (odd, -int(doors[room]), gap), key=lambda one: one[:2]
        )
    return [gap for _, _, gap in likely.values()]


def _has_glass(gap: Gap) -> bool:
    """Whether the lines in a gap of an outer wall are those of a window. Along the inner side of the wall alone, they
    may be the back of a sofa or of a cupboard."""
    outer, middle, inner = gap.lines if gap.rooms[0] == OUTSIDE else gap.lines[::-1]
    return outer or (middle and not inner)


def _at_a_crossing(gap: Gap, pieces: list[Piece]) -> bool:
    """Whether the gap begins or ends where another wall meets this one. There may be a line across the wall."""
    d = gap.piece.d
    for piece in pieces:
        if abs(piece.d[0] * d[0] + piece.d[1] * d[1]) > 0.9:
            continue
        for end in (piece.a, piece.b):
            for at in (gap.p, gap.q):
                x, y = end[0] - at[0], end[1] - at[1]
                if abs(x * d[0] + y * d[1]) <= piece.t / 2 + 2 and abs(x * d[1] - y * d[0]) <= gap.thick:
                    return True
    return False


def _is_way(gap: Gap) -> bool:
    """Whether one gets through a gap from one room to another, or outside."""
    return _divides(gap) and gap.kind in ("door", "doorway", "open")


def _connected(ways: list[Gap], rooms: int) -> np.ndarray:
    """A number for each room, which it shares with all that one gets to from there."""
    group = np.arange(rooms)
    for gap in ways:
        group[group == group[gap.rooms[0]]] = group[gap.rooms[1]]
    return group


def _ways_in(gaps: list[Gap], large: list[bool], ppm: float) -> None:
    """Rooms that nobody can get into: a line across a gap in their walls is a sliding door."""
    between = [gap for gap in gaps if _divides(gap)]
    group = _connected([gap for gap in between if _is_way(gap)], len(large))

    def ways_into(room: int) -> list[Gap]:
        """What may be a door on the way to a room from the others."""
        return [
            gap
            for gap in between
            if (gap.kind == "window" or gap.box)
            and _is(gap, (DOOR[0], SLIDING), ppm)
            and OUTSIDE not in gap.rooms
            and sum(group[side] == group[room] for side in gap.rooms) == 1
        ]

    rooms = np.flatnonzero(large)
    while rooms.size:
        in_group = np.bincount(group[rooms], minlength=len(group))
        main = group[OUTSIDE] if in_group[group[OUTSIDE]] else np.argmax(in_group)
        closed = next(((room, ways) for room in rooms if group[room] != main and (ways := ways_into(room))), None)
        if closed is None:
            return
        room, ways = closed
        doors = [gap for gap in ways if gap.kind == "window" and _is(gap, DOOR, ppm)]
        # A room without any door may be a light well, with nothing but windows around it: one of them is enough.
        if not doors or np.count_nonzero(group == group[room]) == 1:
            doors = [min(ways, key=lambda gap: (gap.kind != "window", abs(gap.width / ppm - 0.9)))]
        for gap in doors:
            gap.kind = "door"
            group[group == group[gap.rooms[0]]] = group[gap.rooms[1]]


def _is(gap: Gap, meters: tuple[float, float], ppm: float) -> bool:
    return meters[0] <= gap.width / ppm <= meters[1]

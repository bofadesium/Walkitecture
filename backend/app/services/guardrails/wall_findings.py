"""Findings about walls that are missing: holes in the facade, a whole outer wall, a bathroom open to a room."""

import math
import re
from dataclasses import dataclass

from app.schemas.building import Point2, Wall
from app.schemas.checks import CheckOption
from app.services.babylon_scene import MAX_JOINT_GAP
from app.services.geometry import (
    add,
    dot,
    line_intersection,
    point_segment_distance,
    project_param,
    scale,
    segments_intersect,
    sub,
    unit,
)
from app.services.guardrails.boxes import _corners, _hull, _outside_hull, wall_boxes
from app.services.guardrails.builder import _Builder, _what
from app.services.guardrails.spaces import _region_label, _Regions, _regions, _sides
from app.services.room_names import BATHROOM, OUTDOOR_ROOM

FACADE_GAP = (0.6, 4.0)  # m between a free wall end and the wall its line runs into
ENTRANCE_DOOR = 0.9
SIDE_PROBE = 0.6  # m either side of a gap: one side outside the building's outline, one inside


def _connected(point: Point2, wall: Wall, walls: list[Wall]) -> bool:
    """Does `point` (an end of `wall`) touch any other wall, within the joint tolerance?"""
    return any(
        other is not wall
        and point_segment_distance(point, other.start, other.end) <= other.thickness / 2 + MAX_JOINT_GAP
        for other in walls
    )


@dataclass
class _Gap:
    """A hole between a wall's free end and the next wall along its line (see `_wall_gaps`)."""

    wall: Wall  # the wall that stops in mid-air
    point: Point2  # its free end
    outward: Point2
    q: Point2  # where its line reaches the next wall
    other: Wall
    ahead: float  # free end -> q
    gap: float  # clear width of the hole


def _wall_gaps(walls: list[Wall], widest: float) -> list[_Gap]:
    """Holes between a wall's free end and the next wall along its line: a wall running into another one,
    or a collinear piece of the same wall further on. Each hole once."""
    gaps: list[_Gap] = []
    seen: set[tuple] = set()
    for wall in walls:
        if wall.length <= 0:
            continue
        d = unit(sub(wall.end, wall.start))
        for point, outward in ((wall.end, d), (wall.start, scale(d, -1.0))):
            if _connected(point, wall, walls):
                continue
            hit: tuple[float, Wall, Point2, float] | None = None  # (ahead, other, q, clear gap)
            for other in walls:
                if other is wall or other.length <= 0:
                    continue
                od = unit(sub(other.end, other.start))
                if abs(outward[0] * od[1] - outward[1] * od[0]) < 0.05:  # parallel: a collinear piece?
                    offset = abs(outward[0] * (other.start[1] - point[1]) - outward[1] * (other.start[0] - point[0]))
                    if offset > (wall.thickness + other.thickness) / 2:
                        continue
                    for end in (other.start, other.end):
                        ahead = dot(sub(end, point), outward)
                        if 0.05 < ahead and (hit is None or ahead < hit[0]):
                            hit = (ahead, other, add(point, scale(outward, ahead)), ahead)
                    continue
                q = line_intersection(point, add(point, outward), other.start, other.end)
                if q is None:
                    continue
                along = project_param(q, other.start, other.end)
                ahead = dot(sub(q, point), outward)
                if -other.thickness <= along <= other.length + other.thickness and 0.05 < ahead:
                    if hit is None or ahead < hit[0]:
                        hit = (ahead, other, q, ahead - other.thickness / 2)
            if hit is None or not FACADE_GAP[0] <= hit[3] <= widest:
                continue
            ahead, other, q, gap = hit
            key = tuple(sorted((tuple(round(v, 1) for v in point), tuple(round(v, 1) for v in q))))
            if key not in seen:
                seen.add(key)
                gaps.append(_Gap(wall, point, outward, q, other, ahead, gap))
    return gaps


def _gap_findings(b: _Builder) -> None:
    """Holes in the facade: a wall that stops in mid-air while its line runs into another wall a little
    further on, with the building's outside on one side of the hole. Usually a wall piece (or the entrance
    door, or glazing) the drawing or the parser lost; sometimes a real open porch or terrace."""
    walls = b.building.walls
    hull = _hull([corner for _, box in wall_boxes(walls) for corner in _corners(box)])
    for hole in _wall_gaps(walls, FACADE_GAP[1]):
        wall, point, outward, q, other, ahead, gap = (
            hole.wall,
            hole.point,
            hole.outward,
            hole.q,
            hole.other,
            hole.ahead,
            hole.gap,
        )
        middle = add(point, scale(outward, gap / 2))
        n = (-outward[1], outward[0])
        sides = [_outside_hull(add(middle, scale(n, s * SIDE_PROBE)), hull) > 0.05 for s in (1, -1)]
        if sides[0] == sides[1]:
            continue  # inside the building: a passage between rooms
        new_id = b.wall_id()
        add_wall = {"operation": "add_wall", "targetId": new_id,
                    "parameters": {"start": list(point), "end": list(q), "thickness": wall.thickness}}  # fmt: skip
        length = ahead
        options = []
        door = min(ENTRANCE_DOOR, gap - 0.2)
        if door >= 0.6:
            offset = (length - door) / 2
            options.append(CheckOption(
                id="entrance", description=f"Close it with a wall holding a {door:.2f} m entrance door",
                commands=[add_wall, {"operation": "add_opening", "targetId": new_id,
                                     "parameters": {"type": "door", "offset": round(offset, 3), "width": door}}],
            ))  # fmt: skip
        if gap >= 1.5:
            glass = round(gap - 0.6, 3)
            options.append(CheckOption(
                id="glazing", description=f"Close it with a wall holding a {glass:.2f} m window (glazed facade)",
                commands=[add_wall, {"operation": "add_opening", "targetId": new_id,
                                     "parameters": {"type": "window", "offset": round((length - glass) / 2, 3),
                                                    "width": glass}}],
            ))  # fmt: skip
        options += [
            CheckOption(id="wall", description="Close it with a plain wall", commands=[add_wall]),
            CheckOption(id="keep", description="Keep it open (a real open porch, terrace or passage)"),
        ]
        b.add(
            "facade_gap", [wall.id, other.id],
            f"The outer wall has a {gap:.2f} m hole with no window or door between {wall.id} (it stops in "
            f"mid-air) and {other.id}.",
            options, "entrance" if door >= 0.6 else "wall",
        )  # fmt: skip


BATHROOM_GAP = 2.0  # m: widest hole considered a bathroom's door-free connection
BATH_FIXTURES = ("toilet", "shower", "bathtub")
ONLY_A_NUMBER = re.compile(r"Room \S*\d\S*")  # what the readers call a room without a name of its own


def _has_door(regions: _Regions, label: int, walls: list[Wall]) -> bool:
    """Does any door lead into the free area `label`?"""
    return any(
        any(i is not None and regions.labels[i] == label for i in _sides(regions, w, o.offset + o.width / 2))
        for w in walls
        for o in w.openings
        if o.type == "door"
    )


def _bathroom_findings(b: _Builder) -> None:
    """A bathroom either has doors, or it has none; a bathroom with a door that is also open to another room
    (a wall piece the drawing or parser lost, e.g. an angled wall around a shower) is impossible. Bathrooms
    are found by their fixtures (toilet, shower, bathtub), since room labels are often printed beside the
    room. A bathroom shares its space with another room when that room's label is in the same free area;
    then the hole whose closing separates them is the finding. A lone "Room 12" there is no other room but the
    bathroom's own name, and a hole that is the only way into what is behind it (a shower corner, a closet) is no
    lost wall: closing it would leave a space that nobody can enter."""
    building = b.building
    fixtures = [f for f in building.furniture if f.category in BATH_FIXTURES]
    if not fixtures:
        return
    labelled = [(room.name, room.label_position) for room in building.rooms if room.label_position]
    regions = _regions(building, [box for _, box in wall_boxes(building.walls)])
    if regions is None:
        return
    gaps = _wall_gaps(building.walls, BATHROOM_GAP)
    done: set[int] = set()
    for fixture in fixtures:
        label = _region_label(regions, fixture.position)
        if label is None or label in done or regions.outdoor[regions.index(fixture.position)]:
            continue
        done.add(label)
        here = [(n, pos) for n, pos in labelled if _region_label(regions, pos) == label]
        others = [n for n, _ in here if not BATHROOM.search(n)]
        if not others or (len(here) == 1 and ONLY_A_NUMBER.fullmatch(others[0])):
            continue  # a room of its own
        name = next((n for n, _ in here if BATHROOM.search(n)), f"The bathroom with {fixture.category} {fixture.id}")
        for hole in sorted(gaps, key=lambda g: math.dist(g.point, fixture.position)):
            wall_id = b.wall_id()
            sealed = Wall(id=wall_id, start=hole.point, end=hole.q, thickness=hole.wall.thickness,
                          height=building.ceiling_height)  # fmt: skip
            test = building.model_copy(update={"walls": [*building.walls, sealed]})
            split = _regions(test, [box for _, box in wall_boxes(test.walls)])
            mine = _region_label(split, fixture.position) if split else None
            if mine is None or any(_region_label(split, pos) == mine for n, pos in here if not BATHROOM.search(n)):
                b.new_walls -= 1  # closing this hole does not separate the bathroom: give the id back
                continue
            has_door = _has_door(split, mine, building.walls)
            behind = {split.labels[i] for i in _sides(split, sealed, hole.ahead / 2) if i is not None} - {mine}
            if has_door and any(
                label != split.exterior and not _has_door(split, label, building.walls) for label in behind
            ):
                b.new_walls -= 1  # the only way into what is behind it
                continue
            seal = {"start": list(hole.point), "end": list(hole.q), "thickness": hole.wall.thickness}
            add_wall = {"operation": "add_wall", "targetId": wall_id, "parameters": seal}
            options = [CheckOption(id="wall", description=f"Close the {hole.gap:.2f} m opening with a wall",
                                   commands=[add_wall])]  # fmt: skip
            door = min(0.8, hole.gap - 0.1)
            if door >= 0.6:
                offset = round((hole.ahead - door) / 2, 3)
                options.append(CheckOption(
                    id="door", description=f"Put a {door:.2f} m door in the opening",
                    commands=[add_wall, {"operation": "add_opening", "targetId": wall_id,
                                         "parameters": {"type": "door", "offset": offset, "width": door}}],
                ))  # fmt: skip
            if not has_door:
                options.append(CheckOption(id="keep", description="Keep it open: a bathroom without any door"))
            b.add(
                "bathroom_open", [hole.wall.id, hole.other.id],
                f"{name} {'has a door but ' if has_door else ''}is also open to {', '.join(sorted(set(others))[:4])} "
                f"through a {hole.gap:.2f} m opening between {hole.wall.id} and {hole.other.id}.",
                options, "wall" if has_door else "door",
            )  # fmt: skip
            break


OPEN_SIDE = (1.0, 12.0)  # m between two free wall ends that may be the two sides of a missing outer wall
WIDE_WINDOW = 1.3  # x the building's typical window: a missing wall most likely held a wider window


def _free_ends(walls: list[Wall]) -> list[tuple[Wall, Point2]]:
    """Every wall end that touches no other wall, with its wall."""
    out = []
    for wall in walls:
        if wall.length > 0:
            out += [(wall, p) for p in (wall.start, wall.end) if not _connected(p, wall, walls)]
    return out


def _behind(p: Point2, middle: Point2, inside: Point2, reach: float) -> bool:
    """Is `p` on the building's side of an opening centered at `middle`, within `reach`?"""
    return math.dist(p, middle) <= reach and dot(sub(p, middle), inside) > 0


def _missing_wall_findings(b: _Builder) -> None:
    """A room missing an entire outer wall: two walls stop in mid-air facing each other across a side of the
    building, so the room (and its furniture) opens straight to the street. Impossible in a house unless it is
    a balcony, terrace, veranda or yard; the lost wall most likely held a window a bit wider than the others."""
    building = b.building
    walls = building.walls
    hull = _hull([corner for _, box in wall_boxes(walls) for corner in _corners(box)])
    taken = {tuple(round(v, 3) for v in g.point) for g in _wall_gaps(walls, FACADE_GAP[1])}  # facade holes
    ends = [(w, p) for w, p in _free_ends(walls) if tuple(round(v, 3) for v in p) not in taken]
    windows = sorted(o.width for w in walls for o in w.openings if o.type == "window")
    typical = windows[len(windows) // 2] if windows else 1.2
    pairs = []
    for i, (wall_a, a) in enumerate(ends):
        for wall_b, c in ends[i + 1 :]:
            length = math.dist(a, c)
            if wall_a is wall_b or not OPEN_SIDE[0] <= length <= OPEN_SIDE[1]:
                continue
            d = unit(sub(c, a))
            inner = (add(a, scale(d, 0.1)), sub(c, scale(d, 0.1)))
            if any(segments_intersect(*inner, w.start, w.end) for w in walls if w is not wall_a and w is not wall_b):
                continue
            middle = scale(add(a, c), 0.5)
            n = (-d[1], d[0])
            sides = [_outside_hull(add(middle, scale(n, s * SIDE_PROBE)), hull) > 0.05 for s in (1, -1)]
            if sides[0] == sides[1]:
                continue  # not on the building's outline
            inside = scale(n, -1.0 if sides[0] else 1.0)
            pairs.append((length, wall_a, a, wall_b, c, inside))
    used: set[tuple] = set()
    for length, wall_a, a, wall_b, c, inside in sorted(pairs, key=lambda p: p[0]):
        if tuple(a) in used or tuple(c) in used:
            continue
        used |= {tuple(a), tuple(c)}
        middle = scale(add(a, c), 0.5)
        reach = length / 2 + 4.0
        names = sorted(
            {r.name for r in building.rooms if r.label_position and _behind(r.label_position, middle, inside, reach)}
        )
        items = [f for f in building.furniture if _behind(f.position, middle, inside, reach)]
        wall_id = b.wall_id()
        add_wall = {"operation": "add_wall", "targetId": wall_id,
                    "parameters": {"start": list(a), "end": list(c),
                                   "thickness": max(wall_a.thickness, wall_b.thickness)}}  # fmt: skip
        window = round(min(length - 0.6, max(1.0, typical * WIDE_WINDOW)), 3)
        door = round(min(0.9, length - 0.3), 3)
        options = []
        if window >= 0.6:
            options.append(CheckOption(
                id="window", description=f"Close it with a wall holding a {window:.2f} m window (the lost one)",
                commands=[add_wall, {"operation": "add_opening", "targetId": wall_id,
                                     "parameters": {"type": "window", "offset": round((length - window) / 2, 3),
                                                    "width": window}}],
            ))  # fmt: skip
        if door >= 0.7:
            options.append(CheckOption(
                id="door", description=f"Close it with a wall holding a {door:.2f} m door (entrance or terrace)",
                commands=[add_wall, {"operation": "add_opening", "targetId": wall_id,
                                     "parameters": {"type": "door", "offset": round((length - door) / 2, 3),
                                                    "width": door}}],
            ))  # fmt: skip
        options += [
            CheckOption(id="wall", description="Close it with a plain wall", commands=[add_wall]),
            CheckOption(id="keep", description="Keep it open: a balcony, terrace, veranda, porch or yard"),
        ]
        outdoor = any(OUTDOOR_ROOM.search(n) for n in names)
        what = f" with {_what(items)}" if items else ""
        b.add(
            "missing_wall", [wall_a.id, wall_b.id],
            f"{' / '.join(names) or 'A room'}{what} is open to the outside along {length:.2f} m between "
            f"{wall_a.id} and {wall_b.id}: no wall, window or door there.",
            options, "keep" if outdoor else "window" if window >= 0.6 else "wall",
        )  # fmt: skip

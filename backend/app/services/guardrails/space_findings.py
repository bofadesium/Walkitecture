"""Findings about getting around: rooms and buildings without a door, interior windows, narrow passages."""

import re
from collections import defaultdict
from itertools import combinations

from app.schemas.building import Building, Point2, Wall
from app.schemas.checks import CheckOption
from app.services.geometry import add, cross, dot, left_normal, point_segment_distance, project_param, scale, sub, unit
from app.services.guardrails.builder import _Builder, _door_option
from app.services.guardrails.paths import PATH_WIDTH, _Floor, _Narrow
from app.services.guardrails.spaces import (
    LEAKED_BUILDING,
    _cell_center,
    _component_labels,
    _Crossing,
    _Regions,
    _sides,
    _Spaces,
)

DOOR_WIDTH = 0.8
WIDE_DOOR_WIDTH = 0.9
END_CLEARANCE = 0.15  # m between a new door and the end of its wall
MAX_DOOR_CANDIDATES = 3
MAX_CONVERTIBLE_WINDOW = 2.0  # m: wider "windows" are not turned into doors
PLUG_WALL = (0.5, 1.5)  # m: a wall this long closing a room may be a door leaf drawn on the wall layer
CIRCULATION = re.compile(
    r"hall|corridor|passage|lobby|foyer|entr|living|lounge|pasillo|distrib|recib|vest[ií]bulo|sal[oó]n|estar",
    re.IGNORECASE,
)


def _between(spaces: _Spaces, idx: int | None, group: set[int] | None) -> bool:
    """Is the cell in `group` (region labels), or outdoors when group is None?"""
    if idx is None:
        return False
    if group is None:
        return bool(spaces.regions.outdoor[idx])
    return not spaces.regions.outdoor[idx] and spaces.regions.labels[idx] in group


def _connections(building: Building, spaces: _Spaces, inner: set[int], outer: set[int] | None) -> list[CheckOption]:
    """Ways to connect the `inner` regions to `outer` (None: outdoors): a door in a shared wall, a
    window there turned into a door, or a short wall that may be a door leaf drawn as a wall removed."""
    regions = spaces.regions
    doors: list[tuple[float, CheckOption]] = []
    converts: list[CheckOption] = []
    plugs: list[CheckOption] = []
    step = max(regions.cell, 0.05)
    crossing = _Crossing(building.walls)  # a way through this wall must not run into another one
    for index, wall in enumerate(building.walls):
        length = wall.length

        def facing(s: float, wall: Wall = wall, index: int = index) -> int | None:
            """The cell across `wall` at `s` when one side is in `inner` and the other in `outer`, else None."""
            if not crossing.clear(index, s):
                return None
            left, right = _sides(regions, wall, s)
            if _between(spaces, left, inner) and _between(spaces, right, outer):
                return right
            if _between(spaces, right, inner) and _between(spaces, left, outer):
                return left
            return None

        for opening in wall.openings:
            if opening.type == "window" and opening.width <= MAX_CONVERTIBLE_WINDOW:
                if facing(opening.offset + opening.width / 2) is not None:
                    converts.append(
                        CheckOption(
                            id=f"convert:{opening.id}",
                            description=f"Turn window {opening.id} ({opening.width:.2f} m) on {wall.id} into a door",
                            commands=[{"operation": "set_opening_type", "targetId": opening.id,
                                       "parameters": {"type": "door"}}],
                        )
                    )  # fmt: skip
        if PLUG_WALL[0] <= length <= PLUG_WALL[1] and facing(length / 2) is not None:
            plugs.append(
                CheckOption(
                    id=f"open:{wall.id}",
                    description=f"Remove {wall.id} ({length:.2f} m): likely a door leaf or threshold drawn on the "
                    "wall layer; leaves an open doorway",
                    commands=[{"operation": "delete_wall", "targetId": wall.id, "parameters": {}}],
                )
            )
        if length < DOOR_WIDTH + 2 * END_CLEARANCE:
            continue
        taken = [(o.offset - 0.1, o.offset + o.width + 0.1) for o in wall.openings]
        run: list[float] = []
        best: tuple[float, float, int] | None = None  # (start, end, neighbor cell) of the longest run
        s = END_CLEARANCE
        while s <= length - END_CLEARANCE + 1e-9:
            neighbor = None if any(lo <= s <= hi for lo, hi in taken) else facing(s)
            if neighbor is not None:
                if not run:
                    run = [s, s, neighbor]
                run[1] = s
            if (neighbor is None or s + step > length - END_CLEARANCE) and run:
                if best is None or run[1] - run[0] > best[1] - best[0]:
                    best = (run[0], run[1], run[2])
                run = []
            s += step
        if best is None or best[1] - best[0] < DOOR_WIDTH:
            continue
        width = WIDE_DOOR_WIDTH if best[1] - best[0] >= WIDE_DOOR_WIDTH + 0.2 else DOOR_WIDTH
        offset = (best[0] + best[1]) / 2 - width / 2
        target = "outdoors" if outer is None else regions.name(regions.labels[best[2]])
        rank = (1.0 if outer is not None and CIRCULATION.search(target) else 0.0) + (best[1] - best[0]) / 100
        description = f"Add a {width:.2f} m door on {wall.id} ({length:.2f} m long) to {target}"
        doors.append((rank, _door_option(wall, offset, width, description)))
    doors.sort(key=lambda d: -d[0])
    return [*converts[:3], *plugs[:3], *(option for _, option in doors[:MAX_DOOR_CANDIDATES])]


def _space_findings(b: _Builder, spaces: _Spaces) -> None:
    """Findings for spaces nobody can walk into.

    One for a building with no door to the outside, and one for each enclosed space with no door from the
    rest of the building, each offering ways to connect it or keep it closed.
    """
    building, regions = b.building, spaces.regions
    furniture_in: dict[int, list[str]] = defaultdict(list)
    for item in building.furniture:
        idx = regions.index(item.position)
        if idx is not None and regions.labels[idx] >= 0:
            furniture_in[regions.labels[idx]].append(item.category)

    keep_closed = CheckOption(id="keep", description="Keep it closed (a shaft, duct, light well or storage void)")
    main_labels = _component_labels(spaces, spaces.main)
    if spaces.main != spaces.outside:
        area = sum(regions.areas[label] for label in main_labels)
        rooms = sorted({regions.name(label) for label in main_labels if label in regions.names})
        b.add(
            "no_exterior_door", [], f"No door leads from the building ({area:.0f} m²; rooms: "
            f"{', '.join(rooms[:8]) or 'unnamed'}) to the outside.",
            [*_connections(building, spaces, main_labels, None),
             CheckOption(id="keep", description="Keep as drawn (the entrance is outside this drawing)")],
            "keep",
        )  # fmt: skip
    roots = {root for root in spaces.space_of.values() if root not in (spaces.main, spaces.outside)}
    for root in sorted(roots):
        labels = _component_labels(spaces, root)
        area = sum(regions.areas[label] for label in labels)
        if not any(regions.is_space(label) for label in labels):
            continue
        contents = [c for label in labels for c in furniture_in.get(label, [])]
        names = sorted({regions.name(label) for label in labels})
        detail = f"{' + '.join(names)} ({area:.1f} m²) has no door from the rest of the building" + (
            f"; it contains {', '.join(sorted(contents))}" if contents else "; it is empty"
        )
        # Connect to the reachable part of the building, else straight outdoors.
        options = _connections(building, spaces, labels, main_labels) or _connections(building, spaces, labels, None)
        b.add("enclosed_space", [], detail, [*options, keep_closed], "keep")


def _indoor(regions: _Regions, idx: int | None) -> bool:
    """Is the cell indoors: a real room, or the leaky exterior region of a building with an open entrance?"""
    if idx is None or regions.outdoor[idx]:
        return False
    label = regions.labels[idx]
    return regions.is_space(label) or (label == regions.exterior and regions.leaked_area >= LEAKED_BUILDING)


def _window_findings(b: _Builder, spaces: _Spaces) -> None:
    """Findings for windows between two indoor spaces: turn into a door, remove, or keep as a glazed partition."""
    regions = spaces.regions
    for wall in b.building.walls:
        for window in (o for o in wall.openings if o.type == "window"):
            left, right = _sides(regions, wall, window.offset + window.width / 2)
            if not (_indoor(regions, left) and _indoor(regions, right)):
                continue
            between = f"{regions.name(regions.labels[left])} and {regions.name(regions.labels[right])}"
            options = []
            if window.width <= MAX_CONVERTIBLE_WINDOW:
                options.append(
                    CheckOption(id="convert", description=f"Turn it into a door between {between}",
                                commands=[{"operation": "set_opening_type", "targetId": window.id,
                                           "parameters": {"type": "door"}}])
                )  # fmt: skip
            options += [
                CheckOption(id="remove", description="Remove it (plain wall)",
                            commands=[{"operation": "delete_opening", "targetId": window.id, "parameters": {}}]),
                CheckOption(id="keep", description="Keep it: an interior glazed partition or borrowed light"),
            ]  # fmt: skip
            b.add(
                "interior_window", [window.id, wall.id],
                f"Window {window.id} ({window.width:.2f} m) on {wall.id} is between two indoor spaces: {between}.",
                options, "keep",
            )  # fmt: skip


MAX_WIDEN = 0.6  # m: a wall moves at most this far to widen a passage


def _narrow_findings(b: _Builder, narrow: list[_Narrow], floor: _Floor) -> None:
    """Passages between two parallel walls narrower than PATH_WIDTH on the only way between two doors (a
    hallway, the gap beside a stair or a built-in): one of the walls moves out by the difference, into the
    bigger room behind it by default (outdoors last: that changes the facade)."""
    regions = floor.regions
    walls = [w for w in b.building.walls if w.length > 0]
    seen: set[frozenset[str]] = set()
    for passage in narrow:
        best: tuple[float, Wall, Wall, Point2] | None = None
        for idx in passage.cells[::2]:
            p = _cell_center(regions, idx)
            reach = PATH_WIDTH / 2 + regions.cell
            near = [w for w in walls if point_segment_distance(p, w.start, w.end) <= w.thickness / 2 + reach]
            # both walls run alongside p (not one of them ending just before it)
            near = [w for w in near if 0.0 <= project_param(p, w.start, w.end) <= w.length]
            for w1, w2 in combinations(near, 2):
                if abs(cross(unit(sub(w1.end, w1.start)), unit(sub(w2.end, w2.start)))) > 0.05:
                    continue
                n1 = left_normal(w1.start, w1.end)
                at, other = dot(sub(p, w1.start), n1), dot(sub(w2.start, w1.start), n1)
                if at * (other - at) <= 0:
                    continue  # p is not between the two
                gap = abs(other) - (w1.thickness + w2.thickness) / 2
                if gap < PATH_WIDTH and (best is None or gap < best[0]):
                    best = (gap, w1, w2, p)
        if best is None:
            continue
        gap, w1, w2, p = best
        widen = round(PATH_WIDTH - gap + 0.02, 3)
        if frozenset((w1.id, w2.id)) in seen or widen > MAX_WIDEN:
            continue
        seen.add(frozenset((w1.id, w2.id)))
        ranked: list[tuple[float, CheckOption]] = []
        for w in (w1, w2):
            n = left_normal(w.start, w.end)
            away = -1.0 if dot(sub(p, w.start), n) > 0 else 1.0
            along = add(w.start, scale(unit(sub(w.end, w.start)), project_param(p, w.start, w.end)))
            far = regions.probe(along, scale(n, away), w.thickness / 2)
            if far is None or regions.outdoor[far]:
                rank, into = -1.0, "outdoors"
            else:
                rank, into = regions.areas.get(regions.labels[far], 0.0), regions.name(regions.labels[far])
            option = CheckOption(
                id=f"widen:{w.id}", description=f"Move {w.id} {widen:.2f} m out, into {into}",
                commands=[{"operation": "shift_wall", "targetId": w.id, "parameters": {"offset": away * widen}}],
            )  # fmt: skip
            if b.valid(option.commands):
                ranked.append((rank, option))
        if not ranked:
            continue
        ranked.sort(key=lambda r: -r[0])
        b.add(
            "narrow_passage", [w1.id, w2.id],
            f"The way between {passage.doors[0]} and {passage.doors[1]} through {regions.name(passage.label)} is only "
            f"{gap:.2f} m wide between {w1.id} and {w2.id}; walking needs {PATH_WIDTH:.2f} m.",
            [*(option for _, option in ranked),
             CheckOption(id="keep", description="Keep it as drawn (a real tight spot, or the drawing is right)")],
            ranked[0][1].id,
        )  # fmt: skip

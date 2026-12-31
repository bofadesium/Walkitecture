"""Hinged door leaves (the scene spec's `openings[].leaf` and `secondLeaf`).

A single door (up to SINGLE_DOOR_MAX wide) gets the library's door leaf, scaled to the opening and
hinged at one of its edges. Every combination (hinge at either edge x opening to either side) is tried,
and the one whose swing sweeps through nothing (furniture, other walls) wins. Ties go to the way the door
is drawn (`Opening.swing`) and, where the drawing doesn't tell, to a hinge next to a corner, the usual
place for it. A door that is drawn with two leaves gets both, half as wide each, which open to the same
side. The frontend opens and closes a leaf (E) by adding `swing` to the pivot's rotation, and its collider
moves with it.

Doors never block each other or a hallway: an open leaf must not cut the walking path (0.9 m, as in
`guardrails.make_walkable`) between any two doors of the room it opens into, so it never stands across a
hallway or in front of another doorway. If the door is drawn that way, it is enough that one gets past the
leaf. Doors close enough for their swings to meet choose together, so that no two leaves sweep the same
floor. A door that cannot open either way without blocking, or that cannot avoid another leaf (the narrower
of the two), gets no leaf: an open doorway, nothing to bump into.
"""

import math
from dataclasses import dataclass
from itertools import product

from app.schemas.babylon import DoorLeafSpec, Vec3
from app.schemas.building import Building, Opening, Point2, Wall
from app.services import guardrails
from app.services.furniture_catalog import DOOR_LEAF, FURNITURE_URL_PREFIX
from app.services.geometry import add, dot, scale, sub, unit
from app.services.guardrails import Box, furniture_box, penetration, wall_boxes

SINGLE_DOOR_MAX = 1.2  # m: no leaf is wider. A wider opening is a double door, or a passage without a door
MIN_LEAF_WIDTH = 0.45
LEAF_THICKNESS = 0.045
OPEN_ANGLE = math.radians(88)  # stops just short of the wall it opens towards
SWEEP_STEPS = 6
SWEEP_TOLERANCE = 0.03  # m: brushing a wall at the hinge corner is fine
ARC_POINTS = 9  # outline of the floor a leaf sweeps: the hinge plus this many points on its arc
CLASH_TOLERANCE = 0.02  # m: two sweeps touching at a shared corner do not block each other
EXHAUSTIVE_DOORS = 6  # doors that may meet: every combination up to this many (4 ** 6), else one by one
PAST_LEAF = 0.35  # m: from an open leaf to the middle of somebody who walks past it, at least


def _r(value: float) -> float:
    """Value rounded to 0.1 mm, with -0.0 turned into 0.0."""
    return round(value, 4) + 0.0


def _v(x: float, y: float, z: float) -> Vec3:
    """Rounded 3D vector (see `_r`)."""
    return (_r(x), _r(y), _r(z))


def _left(v: Point2) -> Point2:
    """The vector turned 90 degrees counter-clockwise."""
    return (-v[1], v[0])


@dataclass(frozen=True)
class _Leaf:
    """A leaf on its hinge: its direction when closed, and the side it opens to."""

    hinge: Point2
    closed: Point2
    towards: Point2
    width: float

    def at(self, angle: float) -> Point2:
        """Its direction when it is open by this angle."""
        return unit(add(scale(self.closed, math.cos(angle)), scale(self.towards, math.sin(angle))))

    def box(self, angle: float = OPEN_ANGLE) -> Box:
        """The leaf, open by this angle."""
        u = self.at(angle)
        center = add(self.hinge, scale(u, self.width / 2))
        return Box(center[0], center[1], u[0], u[1], self.width / 2, LEAF_THICKNESS / 2)

    def sweep(self) -> tuple[Point2, ...]:
        """Convex outline of the floor that it sweeps."""
        angles = (OPEN_ANGLE * k / (ARC_POINTS - 1) for k in range(ARC_POINTS))
        return (self.hinge, *(add(self.hinge, scale(self.at(a), self.width)) for a in angles))

    def hits(self, obstacles: list[Box]) -> int:
        """How many of its positions while opening cut into an obstacle."""
        boxes = [self.box(OPEN_ANGLE * step / SWEEP_STEPS) for step in range(1, SWEEP_STEPS + 1)]
        return sum(penetration(box, obstacle)[0] > SWEEP_TOLERANCE for box in boxes for obstacle in obstacles)


@dataclass(frozen=True)
class _Swing:
    """One way to hang a door."""

    # (doorways cut off while it stands open, obstacle hits, not as drawn, hinge-to-corner distance, side, hinge at the
    # end)
    key: tuple[int, int, bool, float, float, bool]
    leaves: tuple[_Leaf, ...]
    sweeps: tuple[tuple[Point2, ...], ...]


class _Passages:
    """Which doors of each room the walker can reach from which (0.9 m paths past walls and furniture, as in
    `guardrails.make_walkable`), and which of those connections an open leaf would cut: a leaf standing across a
    hallway, or in front of another doorway."""

    def __init__(self, building: Building):
        self.floor = guardrails._floor(building)
        self.slots = {name.removeprefix("doorway "): box for name, box in guardrails.door_clearances(building.walls)}
        self._shut: dict[bool, bytearray] = {}
        self._before: dict[tuple[int, bool], dict[str, int]] = {}

    def _cells(self, box: Box, grow: float) -> set[int]:
        """Raster cells whose centers lie within `grow` of the box (round corners)."""
        regions = self.floor.regions
        x0, y0, cell, nx, ny = regions.x0, regions.y0, regions.cell, regions.nx, regions.ny
        bx0, by0, bx1, by1 = box.bbox()
        out = set()
        for j in range(
            max(0, math.floor((by0 - grow - y0) / cell)), min(ny - 1, math.floor((by1 + grow - y0) / cell)) + 1
        ):
            py = y0 + (j + 0.5) * cell - box.cy
            for i in range(
                max(0, math.floor((bx0 - grow - x0) / cell)), min(nx - 1, math.floor((bx1 + grow - x0) / cell)) + 1
            ):
                px = x0 + (i + 0.5) * cell - box.cx
                du = max(abs(px * box.ux + py * box.uy) - box.hu, 0.0)
                dv = max(abs(py * box.ux - px * box.uy) - box.hv, 0.0)
                if du * du + dv * dv <= grow * grow:
                    out.add(j * nx + i)
        return out

    def _no_way(self, narrow: bool) -> bytearray:
        """The cells that are on no way which is PATH_WIDTH wide, or on no `narrow` one that one just gets through."""
        if narrow not in self._shut:
            floor = self.floor
            near = (floor.body, floor.crowded()) if narrow else (floor.tight, floor.furniture)
            self._shut[narrow] = bytearray(map(max, floor.solid, *near))
        return self._shut[narrow]

    def _components(self, label: int, blocked: set[int], narrow: bool = False) -> dict[str, int]:
        """Door id -> which part of room `label` it opens into, with `blocked` cells taken away."""
        floor, no_way = self.floor, self._no_way(narrow)
        regions, n = floor.regions, floor.regions.nx * floor.regions.ny
        part: dict[int, int] = {}
        out: dict[str, int] = {}
        for door, start in floor.entries[label]:
            if start in blocked:
                out[door] = -1 - len(out)  # its own part: cut off
                continue
            if start not in part:
                mark, stack = len(out), [start]
                part[start] = mark
                while stack:
                    idx = stack.pop()
                    for nb in guardrails._neighbors(idx, regions.nx, n):
                        if nb in part or nb in blocked or no_way[nb] or regions.labels[nb] != label:
                            continue
                        part[nb] = mark
                        stack.append(nb)
            out[door] = part[start]
        return out

    def blocks(self, opening: Opening, leaves: tuple[_Leaf, ...], mid: Point2, narrow: bool = False) -> int:
        """How many connections between the doors of the room it opens into a door cuts with its open leaves: ways that
        are PATH_WIDTH wide, or `narrow` ones that one just gets through."""
        floor = self.floor
        if floor is None:
            return 0
        regions = floor.regions
        label = next(
            (regions.labels[idx] for door, idx in (e for es in floor.entries.values() for e in es)
             if door == opening.id and dot(sub(guardrails._cell_center(regions, idx), mid), leaves[0].towards) > 0),
            None,
        )  # fmt: skip
        if label is None or len(floor.entries[label]) < 2:
            return 0
        own = self._cells(self.slots[opening.id], 0.0) if opening.id in self.slots else set()
        beside = PAST_LEAF if narrow else guardrails.PATH_WIDTH / 2
        blocked: set[int] = set()
        for leaf in (leaf.box() for leaf in leaves):
            blocked |= self._cells(leaf, regions.cell / 2) | (self._cells(leaf, beside) - own)
        if (label, narrow) not in self._before:
            self._before[label, narrow] = self._components(label, set(), narrow)
        before, after = self._before[label, narrow], self._components(label, blocked, narrow)
        doors = sorted(before)
        return sum(
            1 for i, a in enumerate(doors) for b in doors[i + 1 :] if before[a] == before[b] and after[a] != after[b]
        )


def _leaf_count(opening: Opening) -> int:
    """How many leaves an opening gets. One that is wider than a leaf may be a passage, unless two are drawn."""
    if opening.type != "door" or opening.leaves == 0:
        return 0
    if opening.leaves == 2 and MIN_LEAF_WIDTH <= opening.width / 2 <= SINGLE_DOOR_MAX:
        return 2
    return 1 if MIN_LEAF_WIDTH <= opening.width <= SINGLE_DOOR_MAX else 0


def _swings(wall: Wall, opening: Opening, obstacles: list[Box], passages: _Passages | None = None) -> list[_Swing]:
    """The ways to hang a door, each with its cost key: with the hinge at either jamb, or with two leaves and a hinge at
    both, opening to either side."""
    d = unit(sub(wall.end, wall.start))
    jambs = [add(wall.start, scale(d, t)) for t in (opening.offset, opening.offset + opening.width)]
    mid = add(wall.start, scale(d, opening.offset + opening.width / 2))
    double = _leaf_count(opening) == 2
    width = opening.width / 2 if double else opening.width
    out = []
    for at_start, side in product((True,) if double else (True, False), (1, -1)):
        towards = scale(_left(d), side)
        hung = [_Leaf(jambs[0], d, towards, width), _Leaf(jambs[1], scale(d, -1.0), towards, width)]
        leaves = tuple(hung if double else hung[:1] if at_start else hung[1:])
        corner = opening.offset if at_start else wall.length - opening.offset - width  # hinge-side jamb to wall end
        swing = opening.swing
        drawn = swing is not None and swing.side == side and (double or swing.at_start == at_start)
        blocks = passages.blocks(opening, leaves, mid) if passages else 0
        if blocks and drawn:
            blocks = passages.blocks(opening, leaves, mid, narrow=True)
        hits = sum(leaf.hits(obstacles) for leaf in leaves)
        key = (blocks, hits, not drawn, round(corner, 3), -side, not at_start)
        out.append(_Swing(key, leaves, tuple(leaf.sweep() for leaf in leaves)))
    return out


def _overlap(a: tuple[Point2, ...], b: tuple[Point2, ...]) -> float:
    """How deep two convex outlines overlap (<= 0: apart), by the separating axis theorem."""
    depth = math.inf
    for poly in (a, b):
        for i, p in enumerate(poly):
            edge = sub(poly[(i + 1) % len(poly)], p)
            if math.hypot(*edge) < 1e-9:
                continue
            axis = unit(_left(edge))
            pa, pb = [dot(q, axis) for q in a], [dot(q, axis) for q in b]
            depth = min(depth, min(max(pa), max(pb)) - max(min(pa), min(pb)))
            if depth <= 0:
                return depth
    return depth


@dataclass
class _Door:
    """A door with its candidate swings."""

    wall: Wall
    opening: Opening
    mid: Point2
    swings: list[_Swing]


def _clash_table(doors: list[_Door]) -> set[tuple[int, int, int, int]]:
    """(door i, its swing, door j > i, its swing) for every pair of swings that sweep the same floor."""
    out = set()
    for i in range(len(doors)):
        for j in range(i + 1, len(doors)):
            for (oi, a), (oj, b) in product(enumerate(doors[i].swings), enumerate(doors[j].swings)):
                if any(_overlap(one, other) > CLASH_TOLERANCE for one, other in product(a.sweeps, b.sweeps)):
                    out.add((i, oi, j, oj))
    return out


def _clashing(clashes: set, choice: tuple[int, ...]) -> list[tuple[int, int]]:
    """Pairs of doors whose chosen swings hit each other."""
    return [
        (i, j) for i in range(len(choice)) for j in range(i + 1, len(choice)) if (i, choice[i], j, choice[j]) in clashes
    ]


def _cost(doors: list[_Door], clashes: set, choice: tuple[int, ...]) -> tuple:
    """Cost of a swing choice: the number of clashes first, then each part of the swings' keys, summed."""
    keys = [doors[i].swings[c].key for i, c in enumerate(choice)]
    return (len(_clashing(clashes, choice)), *(sum(k[f] for k in keys) for f in range(len(keys[0]))))


def _best(doors: list[_Door], clashes: set) -> tuple[int, ...]:
    """The swing per door with the fewest clashes, then the fewest obstacle hits, then the way it is drawn, then the
    usual hinge side."""
    if len(doors) <= EXHAUSTIVE_DOORS:
        return min(product(*(range(len(door.swings)) for door in doors)), key=lambda c: _cost(doors, clashes, c))
    choice: tuple[int, ...] = ()
    for door in doors:  # too many to try every combination: one at a time, in order
        choice += (min(range(len(door.swings)), key=lambda o: _cost(doors, clashes, (*choice, o))),)  # noqa: B023
    return choice


def _settle_group(doors: list[_Door]) -> dict[str, _Swing]:
    """Swings for doors whose sweeps may meet; a door that cannot avoid the others gets none."""
    doors = list(doors)
    while True:
        clashes = _clash_table(doors)
        choice = _best(doors, clashes)
        clash = _clashing(clashes, choice)
        if not clash:
            return {door.opening.id: door.swings[c] for door, c in zip(doors, choice, strict=True)}
        a, b = doors[clash[0][0]], doors[clash[0][1]]
        doors.remove(a if a.opening.width < b.opening.width else b)  # the narrower one stays an open doorway


def _groups(doors: list[_Door]) -> list[list[_Door]]:
    """Doors close enough for their swings to meet, together (union-find on the reach of each leaf)."""
    parent = list(range(len(doors)))

    def find(x: int) -> int:
        """Root of x's group, halving the path on the way."""
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for i in range(len(doors)):
        for j in range(i + 1, len(doors)):
            # a leaf sweeps up to its width from the hinge, which is half a width from the doorway's middle
            if math.dist(doors[i].mid, doors[j].mid) <= 1.5 * (doors[i].opening.width + doors[j].opening.width):
                parent[find(i)] = find(j)
    out: dict[int, list[_Door]] = {}
    for i, door in enumerate(doors):
        out.setdefault(find(i), []).append(door)
    return list(out.values())


def _spec(opening: Opening, leaf: _Leaf) -> DoorLeafSpec:
    """Placement of the door leaf model: pivot, rotation, swing angle and model offset."""
    hinge, closed, towards, width = leaf.hinge, leaf.closed, leaf.towards, leaf.width
    # Pivot rotation: RotationY(a) maps local +x to (cos a, -sin a); +pi/2 swings to the right of `closed`.
    rotation = -math.atan2(closed[1], closed[0])
    swing_angle = -OPEN_ANGLE if towards == _left(closed) else OPEN_ANGLE

    # The model's width runs along its z (hinge edge at -z): turn it +90 deg so z -> pivot +x, then move its
    # hinge edge, bottom, and thickness center onto the pivot. Loaded by Babylon, glTF x is mirrored.
    (_, ny, nz), (cx, cy, cz) = DOOR_LEAF.native_size, DOOR_LEAF.native_center
    sz, sy = width / nz, opening.height / ny
    sx = sz  # keep the leaf's thickness in proportion
    hinge_z, bottom_y, middle_x = cz - nz / 2, cy - ny / 2, -cx
    return DoorLeafSpec(
        url=FURNITURE_URL_PREFIX + DOOR_LEAF.file,
        hinge=_v(hinge[0], opening.sill_height, hinge[1]),
        rotation_y=_r(rotation),
        swing=_r(swing_angle),
        model_position=_v(-sz * hinge_z, -sy * bottom_y, sx * middle_x),
        model_rotation_y=_r(math.pi / 2),
        scaling=_v(sx, sy, sz),
        size=_v(width, opening.height, LEAF_THICKNESS),
    )


def door_leaves(building: Building) -> dict[str, tuple[DoorLeafSpec, ...]]:
    """Opening id -> its leaf, or both, for every door of the building that can swing without blocking another."""
    walls = wall_boxes(building.walls)
    furniture = [furniture_box(item) for item in building.furniture]
    passages = _Passages(building)
    doors: list[_Door] = []
    for wall in building.walls:
        openings = [o for o in wall.openings if _leaf_count(o)]
        if not openings:
            continue
        others = furniture + [box for other, box in walls if other.id != wall.id]
        d = unit(sub(wall.end, wall.start))
        for opening in openings:
            mid = add(wall.start, scale(d, opening.offset + opening.width / 2))
            reach = opening.width * 1.5 + 0.1  # the swing stays within this of the opening's middle
            near = [
                box for box in others
                if (b := box.bbox())[0] <= mid[0] + reach and b[2] >= mid[0] - reach
                and b[1] <= mid[1] + reach and b[3] >= mid[1] - reach
            ]  # fmt: skip
            swings = _swings(wall, opening, near, passages)
            if all(swing.key[0] for swing in swings):
                continue  # open either way, it would stand across a hallway or a doorway: an open doorway instead
            doors.append(_Door(wall, opening, mid, swings))
    by_id = {door.opening.id: door.opening for door in doors}
    return {
        opening_id: tuple(_spec(by_id[opening_id], leaf) for leaf in swing.leaves)
        for group in _groups(doors)
        for opening_id, swing in _settle_group(group).items()
    }

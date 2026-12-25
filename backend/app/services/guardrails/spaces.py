"""Rooms, the outdoors and how doors connect them, found on a raster of the plan."""

import math
from array import array
from collections import defaultdict
from dataclasses import dataclass, field

from app.schemas.building import Building, Point2, Wall
from app.services.geometry import SegmentGrid, add, scale, sub, unit
from app.services.guardrails.boxes import TOUCH, Box, _solid_wall_pieces, penetration

REGION_CELL = 0.1  # m: raster resolution for finding rooms
MAX_REGION_CELLS = 160_000  # coarser cells for big drawings ...
MAX_REGION_CELL = 0.25  # ... and no space checks beyond this (rooms would blur together)
OPEN_DIRECTIONS = 3  # of 8: a free cell connected to the border is outdoors when this many rays escape
MIN_SPACE_AREA = 1.5  # m²: smaller pockets (shafts, wall cavities, columns) are not rooms
MIN_SPACE_WIDTH = 0.6  # m: narrower strips (the cavity of a double wall) are not rooms either
LEAKED_BUILDING = 4.0  # m² of enclosed floor reachable from outside: the building has an open entrance
WALKER_RADIUS = 0.3  # m: narrower than this, nobody gets through at all


@dataclass
class _Regions:
    """Raster of the plan: walls (-1) and connected free areas (labels >= 0); `outdoor` marks free
    cells outside the building (see `_regions`)."""

    x0: float
    y0: float
    cell: float
    nx: int
    ny: int
    labels: array
    outdoor: bytearray
    areas: dict[int, float]
    widths: dict[int, float]  # mean width (area / longest extent): thin strips are wall cavities, not rooms
    exterior: int  # label of the free space around the building
    leaked_area: float  # m² of the exterior label that is enclosed on most sides: a building open to it
    names: dict[int, list[str]] = field(default_factory=dict)

    def is_space(self, label: int) -> bool:
        """Big and wide enough to be a room (not a shaft, a column, or the cavity of a double wall)."""
        return self.areas.get(label, 0) >= MIN_SPACE_AREA and self.widths.get(label, 0) >= MIN_SPACE_WIDTH

    def index(self, p: Point2) -> int | None:
        """Raster cell index of point p, or None when it falls outside the raster."""
        i, j = math.floor((p[0] - self.x0) / self.cell), math.floor((p[1] - self.y0) / self.cell)
        if 0 <= i < self.nx and 0 <= j < self.ny:
            return j * self.nx + i
        return None

    def probe(self, point: Point2, direction: Point2, start: float) -> int | None:
        """First free cell from `point` along `direction`, beginning `start` m out (past a wall face)."""
        for k in range(6):
            idx = self.index(add(point, scale(direction, start + self.cell * (k + 0.5))))
            if idx is None:
                return None
            if self.labels[idx] >= 0:
                return idx
        return None

    def name(self, label: int) -> str:
        """Room names drawn inside region `label`, or a description by area when it has none."""
        names = self.names.get(label)
        return " / ".join(dict.fromkeys(names)) if names else f"an unnamed {self.areas.get(label, 0):.1f} m² space"


def _rasterize(boxes: list[Box], x0: float, y0: float, cell: float, nx: int, ny: int, grow: float) -> bytearray:
    """Cells whose center lies inside a box grown by `grow` on every side (square corners)."""
    blocked = bytearray(nx * ny)
    for box in boxes:
        bx0, by0, bx1, by1 = box.bbox()
        i0, i1 = max(0, math.floor((bx0 - grow - x0) / cell)), min(nx - 1, math.floor((bx1 + grow - x0) / cell))
        j0, j1 = max(0, math.floor((by0 - grow - y0) / cell)), min(ny - 1, math.floor((by1 + grow - y0) / cell))
        hu, hv = box.hu + grow, box.hv + grow
        for j in range(j0, j1 + 1):
            py = y0 + (j + 0.5) * cell - box.cy
            row = j * nx
            for i in range(i0, i1 + 1):
                px = x0 + (i + 0.5) * cell - box.cx
                if abs(px * box.ux + py * box.uy) <= hu and abs(py * box.ux - px * box.uy) <= hv:
                    blocked[row + i] = 1
    return blocked


def _neighbors(idx: int, nx: int, n: int):
    """Yield the 4-connected neighbours of cell `idx` on a raster `nx` cells wide with `n` cells in total."""
    i = idx % nx
    if i > 0:
        yield idx - 1
    if i < nx - 1:
        yield idx + 1
    if idx >= nx:
        yield idx - nx
    if idx + nx < n:
        yield idx + nx


def _regions(building: Building, boxes: list[Box]) -> _Regions | None:
    """Rasterize the walls and flood fill the free cells into connected regions.

    Also marks which free cells are outdoors and attaches the room names drawn inside each region.
    Returns None for an empty plan, or when the drawing is so big that cells would be coarser than
    MAX_REGION_CELL.
    """
    points = [p for w in building.walls for p in (w.start, w.end)]
    if not points or not boxes:
        return None
    points += [f.position for f in building.furniture]  # stray furniture far out must be on the raster too
    pad = 1.0
    x0, y0 = min(p[0] for p in points) - pad, min(p[1] for p in points) - pad
    x1, y1 = max(p[0] for p in points) + pad, max(p[1] for p in points) + pad
    cell = max(REGION_CELL, math.sqrt((x1 - x0) * (y1 - y0) / MAX_REGION_CELLS))
    if cell > MAX_REGION_CELL:
        return None
    nx, ny = math.ceil((x1 - x0) / cell), math.ceil((y1 - y0) / cell)
    n = nx * ny
    walls = _rasterize(boxes, x0, y0, cell, nx, ny, cell / 2)  # half a cell: thin walls stay watertight

    labels = array("i", [-2]) * n
    areas: dict[int, float] = {}
    widths: dict[int, float] = {}
    for idx in range(n):
        if walls[idx]:
            labels[idx] = -1
    for seed in range(n):
        if labels[seed] != -2:
            continue
        label = len(areas)
        labels[seed] = label
        stack, count = [seed], 0
        i0 = i1 = seed % nx
        j0 = j1 = seed // nx
        while stack:
            idx = stack.pop()
            count += 1
            i, j = idx % nx, idx // nx
            i0, i1, j0, j1 = min(i0, i), max(i1, i), min(j0, j), max(j1, j)
            for nb in _neighbors(idx, nx, n):
                if labels[nb] == -2:
                    labels[nb] = label
                    stack.append(nb)
        areas[label] = count * cell * cell
        widths[label] = count * cell / max(i1 - i0 + 1, j1 - j0 + 1)

    # Outdoors: free space connected to the drawing's border (which also leaks into a building through
    # an open facade or a wide gap) AND open to the sky in at least OPEN_DIRECTIONS of 8 directions
    # (deep inside such a leaky room, walls still surround you on most sides).
    exterior = labels[0]
    open_count = bytearray(n)
    for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)):
        free = bytearray(n)  # 1: a ray from this cell in (di, dj) reaches the border without a wall
        irange = range(nx - 1, -1, -1) if di > 0 else range(nx)
        for j in range(ny - 1, -1, -1) if dj > 0 else range(ny):
            nj = j + dj
            row, nrow = j * nx, nj * nx
            inside_j = 0 <= nj < ny
            for i in irange:
                ni = i + di
                if not inside_j or not 0 <= ni < nx:
                    free[row + i] = 1
                elif free[nrow + ni] and not walls[nrow + ni]:
                    free[row + i] = 1
        for idx in range(n):
            open_count[idx] += free[idx]
    outdoor = bytearray(n)
    leaked = 0
    for idx in range(n):
        if labels[idx] == exterior:
            if open_count[idx] >= OPEN_DIRECTIONS:
                outdoor[idx] = 1
            elif open_count[idx] <= 1:
                leaked += 1

    regions = _Regions(x0, y0, cell, nx, ny, labels, outdoor, areas, widths, exterior, leaked * cell * cell)
    for room in building.rooms:
        if room.label_position and (idx := regions.index(room.label_position)) is not None and labels[idx] >= 0:
            regions.names.setdefault(labels[idx], []).append(room.name)
    return regions


def _region_label(regions: _Regions, point: Point2) -> int | None:
    """Label of the free region containing `point`, or None for walls and points off the raster."""
    idx = regions.index(point)
    return None if idx is None or regions.labels[idx] < 0 else regions.labels[idx]


def _cell_center(regions: _Regions, idx: int) -> Point2:
    """Center point, in meters, of raster cell `idx`."""
    return (regions.x0 + (idx % regions.nx + 0.5) * regions.cell, regions.y0 + (idx // regions.nx + 0.5) * regions.cell)


def _wall_frame(wall: Wall) -> tuple[Point2, Point2]:
    """The wall's unit direction and its left normal."""
    d = unit(sub(wall.end, wall.start))
    return d, (-d[1], d[0])


def _sides(regions: _Regions, wall: Wall, s: float) -> tuple[int | None, int | None]:
    """Free cells on the left and right of `wall` at `s` m from its start."""
    d, n = _wall_frame(wall)
    p = add(wall.start, scale(d, s))
    half = wall.thickness / 2
    return regions.probe(p, n, half), regions.probe(p, (-n[0], -n[1]), half)


class _Crossing:
    """Can the walker step straight through a wall at a given spot (a doorway there, or the wall gone)?

    The rasters judge a door by the free cells on its two sides, which they find a few cells out: past
    another wall lying against this one. So a door cut into only one of two walls side by side (a closet's
    bifold doors in front of a solid partition), or a doorway another wall ends in, looked like a way through.
    Here the walker's body (WALKER_RADIUS) moving across the wall must clear every other wall's solid part.
    """

    def __init__(self, walls: list[Wall]):
        self.walls = walls
        self.grid = SegmentGrid([(w.start, w.end) for w in walls], cell=2.0)
        index = {id(w): i for i, w in enumerate(walls)}
        self.pieces: dict[int, list[Box]] = defaultdict(list)
        for wall, box in _solid_wall_pieces(walls):
            self.pieces[index[id(wall)]].append(box)

    def clear(self, i: int, s: float) -> bool:
        """Is the way across wall `i`, `s` m from its start, free of the other walls?"""
        wall = self.walls[i]
        if wall.length <= 0:
            return False
        ux, uy = unit(sub(wall.end, wall.start))
        x, y = add(wall.start, scale((ux, uy), s))
        sweep = Box(x, y, ux, uy, WALKER_RADIUS, wall.thickness / 2 + WALKER_RADIUS)
        x0, y0, x1, y1 = sweep.bbox()
        return not any(
            penetration(sweep, box)[0] > TOUCH
            for j in self.grid.near(x0, y0, x1, y1, margin=1.0)
            if j != i
            for box in self.pieces[j]
        )


def blocked_doors(walls: list[Wall]) -> set[str]:
    """Ids of doors the walker cannot get through: another wall stands in the doorway (`_Crossing`). Such a
    door connects nothing."""
    crossing = _Crossing(walls)
    return {
        o.id
        for i, wall in enumerate(walls)
        for o in wall.openings
        if o.type == "door" and not crossing.clear(i, o.offset + o.width / 2)
    }


@dataclass
class _Spaces:
    """Regions joined into connected spaces by the doors between them."""

    regions: _Regions
    space_of: dict[int, int]  # region label -> component root (spaces >= MIN_SPACE_AREA, plus outdoors)
    outside: int  # component root of the outdoors
    main: int  # component of the building's main part


OUTDOORS = -10  # pseudo label of the outdoors in the space graph


def _space_graph(building: Building, regions: _Regions) -> _Spaces:
    """Join regions that a usable door connects, with union-find, into connected spaces.

    Regions touching the outdoors join the OUTDOORS node. `main` is the part reachable from outside, or
    the biggest connected part when no door leads out.
    """
    parent: dict[int, int] = {OUTDOORS: OUTDOORS}

    def find(x: int) -> int:
        """Root of x's set, halving the path on the way."""
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        """Merge the sets of a and b."""
        parent[find(a)] = find(b)

    touches_outdoors: set[int] = set()
    for idx, label in enumerate(regions.labels):
        if label >= 0 and regions.outdoor[idx]:
            touches_outdoors.add(label)
    for label in regions.areas:
        if regions.is_space(label) or label in touches_outdoors:
            parent[label] = label
    for label in touches_outdoors:
        union(label, OUTDOORS)

    def node(idx: int | None) -> int | None:
        """Space-graph node for a raster cell: OUTDOORS, a region label, or None for walls and small pockets."""
        if idx is None:
            return None
        if regions.outdoor[idx]:
            return OUTDOORS
        label = regions.labels[idx]
        return label if label in parent else None

    shut = blocked_doors(building.walls)
    for wall in building.walls:
        for opening in wall.openings:
            if opening.type != "door" or opening.id in shut:
                continue
            a, b = (node(idx) for idx in _sides(regions, wall, opening.offset + opening.width / 2))
            if a is not None and b is not None:
                union(a, b)

    components: dict[int, float] = defaultdict(float)
    for label in parent:
        if label != OUTDOORS:
            components[find(label)] += regions.areas[label]
    outside = find(OUTDOORS)
    # The building is reachable from outside through a door, or through an open entrance (the space
    # around it reaches into enclosed floor area).
    reachable = regions.leaked_area >= LEAKED_BUILDING or any(
        find(label) == outside and label not in touches_outdoors for label in parent if label != OUTDOORS
    )
    if reachable or not components:
        main = outside
    else:  # no door leads outdoors: the biggest connected part is "the building"
        main = max((root for root in components if root != outside), key=lambda r: components[r], default=outside)
    return _Spaces(regions, {label: find(label) for label in parent}, outside, main)


def _component_labels(spaces: _Spaces, root: int) -> set[int]:
    """Region labels that belong to the connected space with root `root` (the outdoors excluded)."""
    return {label for label, r in spaces.space_of.items() if r == root and label != OUTDOORS}

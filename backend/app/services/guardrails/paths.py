"""A clear way to walk between the doors of every room."""

import heapq
import math
from collections import defaultdict
from dataclasses import dataclass

from app.schemas.building import Building
from app.services.geometry import add, scale
from app.services.guardrails.boxes import (
    TOUCH,
    Box,
    _solid_wall_boxes,
    door_clearances,
    furniture_box,
    wall_boxes,
)
from app.services.guardrails.furniture import MAX_SHIFT, FurnitureFix, settle
from app.services.guardrails.spaces import (
    WALKER_RADIUS,
    _neighbors,
    _rasterize,
    _Regions,
    _regions,
    _wall_frame,
    blocked_doors,
)

PATH_WIDTH = 0.9  # m of clear floor between the doors of every room and hallway (the walker is 0.6 m wide)
PATH_BOX_STEP = 1  # raster cells between the boxes that keep a found path clear (1: turns stay covered)
WALKWAY_ROUNDS = 3


def _rasterize_round(boxes: list[Box], x0: float, y0: float, cell: float, nx: int, ny: int, grow: float) -> bytearray:
    """Cells whose center lies within `grow` of a box (round corners, unlike `_rasterize`)."""
    blocked = bytearray(nx * ny)
    g2 = grow * grow
    for box in boxes:
        bx0, by0, bx1, by1 = box.bbox()
        i0, i1 = max(0, math.floor((bx0 - grow - x0) / cell)), min(nx - 1, math.floor((bx1 + grow - x0) / cell))
        j0, j1 = max(0, math.floor((by0 - grow - y0) / cell)), min(ny - 1, math.floor((by1 + grow - y0) / cell))
        for j in range(j0, j1 + 1):
            py = y0 + (j + 0.5) * cell - box.cy
            row = j * nx
            for i in range(i0, i1 + 1):
                px = x0 + (i + 0.5) * cell - box.cx
                du = max(abs(px * box.ux + py * box.uy) - box.hu, 0.0)
                dv = max(abs(py * box.ux - px * box.uy) - box.hv, 0.0)
                if du * du + dv * dv <= g2:
                    blocked[row + i] = 1
    return blocked


@dataclass
class _Floor:
    """Where a walker may go in each room: rooms are the free areas between walls (doors closed, `_regions`)."""

    regions: _Regions
    solid: bytearray  # walls, doorways open
    body: bytearray  # closer to a wall than WALKER_RADIUS (outside door clearances): nobody fits
    tight: bytearray  # closer to a wall than PATH_WIDTH / 2 (outside door clearances)
    furniture: bytearray  # closer to furniture than PATH_WIDTH / 2 (outside door clearances): it must move
    blocked: bytearray  # so close to furniture that moving it MAX_SHIFT is not enough: it would go
    entries: dict[int, list[tuple[str, int]]]  # room label -> (door id, cell just inside that door)
    boxes: list[Box]  # the furniture
    slots: bytearray  # door clearances

    def crowded(self) -> bytearray:
        """The cells closer to furniture than WALKER_RADIUS (outside door clearances): nobody fits."""
        regions = self.regions
        cells = _rasterize_round(
            self.boxes, regions.x0, regions.y0, regions.cell, regions.nx, regions.ny, WALKER_RADIUS
        )
        return bytearray(c and not s for c, s in zip(cells, self.slots, strict=True))


def _floor(building: Building) -> _Floor | None:
    """Rasterize where a walker can go: free floor, tight spots near walls and furniture, and door entries.

    Returns None when the plan has no regions (see `_regions`).
    """
    regions = _regions(building, [box for _, box in wall_boxes(building.walls)])
    if regions is None:
        return None
    grid = (regions.x0, regions.y0, regions.cell, regions.nx, regions.ny)
    half = PATH_WIDTH / 2
    walls = _solid_wall_boxes(building.walls)
    slots = _rasterize([box for _, box in door_clearances(building.walls)], *grid, 0.0)

    def outside_slots(cells: bytearray) -> bytearray:
        """The cells of `cells` that are not inside a door clearance."""
        return bytearray(c and not s for c, s in zip(cells, slots, strict=True))

    entries: dict[int, list[tuple[str, int]]] = defaultdict(list)
    shut = blocked_doors(building.walls)  # nobody comes in through them: no walkway leads to them
    for wall in building.walls:
        if wall.length <= 0:
            continue
        d, n = _wall_frame(wall)
        for o in (o for o in wall.openings if o.type == "door" and o.id not in shut):
            mid = add(wall.start, scale(d, o.offset + o.width / 2))
            reach = wall.thickness / 2 + min(o.width, half)
            for side in (1.0, -1.0):
                idx = regions.index(add(mid, scale(n, side * reach)))
                if idx is None or regions.outdoor[idx] or regions.labels[idx] < 0:
                    continue
                if regions.is_space(label := regions.labels[idx]):
                    entries[label].append((o.id, idx))
    boxes = [furniture_box(i) for i in building.furniture]
    return _Floor(
        regions,
        solid=_rasterize(walls, *grid, 0.0),
        body=outside_slots(_rasterize_round(walls, *grid, WALKER_RADIUS)),
        tight=outside_slots(_rasterize_round(walls, *grid, half)),
        furniture=outside_slots(_rasterize_round(boxes, *grid, half - 2 * TOUCH)),  # `settle` allows TOUCH
        blocked=outside_slots(_rasterize_round(boxes, *grid, max(half - MAX_SHIFT, 0.0))),
        entries=entries,
        boxes=boxes,
        slots=slots,
    )


REMOVAL_COST = 25  # a path cell that only removing a piece of furniture clears costs this many pushed aside


def _cheapest_path(floor: _Floor, sources: set[int], target: int, cost) -> list[int] | None:
    """Cheapest way from any source to `target` (Dijkstra); cost(idx) is a small int, or None (no way)."""
    nx, n = floor.regions.nx, floor.regions.nx * floor.regions.ny
    dist = dict.fromkeys(sources, 0)
    prev: dict[int, int] = {}
    heap = [(0, idx) for idx in sources]
    heapq.heapify(heap)
    while heap:
        d, idx = heapq.heappop(heap)
        if d > dist[idx]:
            continue
        if idx == target:
            path = [idx]
            while path[-1] in prev:
                path.append(prev[path[-1]])
            return path[::-1]
        for nb in _neighbors(idx, nx, n):
            step = cost(nb)
            if step is None or dist.get(nb, math.inf) <= d + step:
                continue
            dist[nb], prev[nb] = d + step, idx
            heapq.heappush(heap, (d + step, nb))
    return None


@dataclass
class _Narrow:
    """Two doors of a room that only a passage narrower than PATH_WIDTH (between walls) connects."""

    label: int
    doors: tuple[str, str]
    cells: list[int]  # the too-narrow cells on the best way between them


def _paths(building: Building) -> tuple[list[tuple[str, Box]], list[_Narrow], _Floor | None]:
    """Every room's doors must be connected by a PATH_WIDTH wide clear path. Where furniture blocks the way:
    boxes along the way that blocks the fewest of it (to keep clear, `settle`); where walls do: the passage."""
    floor = _floor(building)
    if floor is None:
        return [], [], None
    labels, cell = floor.regions.labels, floor.regions.cell
    walkways: list[tuple[str, Box]] = []
    narrow: list[_Narrow] = []
    for label, entries in sorted(floor.entries.items()):
        if len({door for door, _ in entries}) < 2:
            continue

        def walls_only(idx: int, label: int = label) -> int | None:
            return None if labels[idx] != label or floor.solid[idx] or floor.tight[idx] else 0

        def with_furniture(idx: int, label: int = label) -> int | None:
            # squeezing past furniture (it moves a little) beats going through it (it is removed)
            if walls_only(idx) is None:
                return None
            return REMOVAL_COST if floor.blocked[idx] else floor.furniture[idx]

        def squeeze(idx: int, label: int = label) -> int | None:
            return None if labels[idx] != label or floor.solid[idx] or floor.body[idx] else floor.tight[idx]

        first, start = entries[0]
        reached = {start}
        opened: set[int] = set()
        for door, idx in entries[1:]:
            if idx in reached or door == first:
                continue
            clear = _cheapest_path(  # already a clear way?
                floor,
                reached,
                idx,
                lambda i: 0 if i in opened else (None if floor.furniture[i] else walls_only(i)),  # noqa: B023
            )
            if clear is not None:
                reached.update(clear)
                continue
            free = _cheapest_path(floor, reached, idx, lambda i: 0 if i in opened else with_furniture(i))  # noqa: B023
            if free is not None:
                name = f"walkway {first}-{door}"
                for k, i in enumerate(free):
                    if k % PATH_BOX_STEP == 0 or k == len(free) - 1:
                        cx = floor.regions.x0 + (i % floor.regions.nx + 0.5) * cell
                        cy = floor.regions.y0 + (i // floor.regions.nx + 0.5) * cell
                        walkways.append((name, Box(cx, cy, 1.0, 0.0, PATH_WIDTH / 2, PATH_WIDTH / 2)))
                opened.update(free)
            elif free is None and (tight := _cheapest_path(floor, reached, idx, squeeze)) is not None:
                narrow.append(_Narrow(label, (first, door), [i for i in tight if floor.tight[i]]))
                free = tight
            reached.update(free or ())
    return walkways, narrow, floor


def make_walkable(
    building: Building, remove: set[str] | frozenset[str] = frozenset()
) -> tuple[Building, list[FurnitureFix]]:
    """`settle`, then keep a PATH_WIDTH wide way clear between the doors of every room: furniture in the way
    moves a little or is removed like any other conflict. A moved piece may block another way, so this repeats
    a few times. Passages the walls make too narrow are left to `_narrow_findings`."""
    walkways: list[tuple[str, Box]] = []
    settled, fixes = settle(building, remove)
    for _ in range(WALKWAY_ROUNDS):
        found, _, _ = _paths(settled)
        if not found:
            break
        walkways += found
        settled, fixes = settle(building, remove, walkways)
    return settled, fixes

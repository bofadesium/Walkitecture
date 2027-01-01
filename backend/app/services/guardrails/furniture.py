"""The hard rule for furniture: it never cuts into a wall, the floor in front of a door or other furniture."""

import math
from collections import defaultdict
from dataclasses import dataclass
from itertools import product

from app.schemas.building import Building, Footprint, FurnitureItem, Point2, Wall
from app.services.babylon_scene import SIZE_RANGE, rendered_footprint
from app.services.furniture_catalog import model_by_file
from app.services.geometry import SegmentGrid
from app.services.guardrails.boxes import (
    TOUCH,
    Box,
    door_clearances,
    furniture_box,
    is_clear,
    penetration,
    wall_boxes,
)

CHAIR_TUCK = 0.2  # m a chair may sit under a table or desk
MAX_SHIFT = 0.35  # m: furniture moves at most this far from where the drawing put it
SHIFT_STEP = 0.025
SCALE_STEPS = (1.0, 0.95, 0.9, 0.85)  # "downscale a little": never below MIN_SCALE
MIN_SCALE = SCALE_STEPS[-1]
SCALE_COST = 2.0  # m of movement that shrinking to 0% would be worth: 5% smaller ~ 10 cm moved
MTV_ITERATIONS = 8
# Who keeps their spot in a conflict: fixtures and big pieces first, chairs last.
CATEGORY_RANK = {
    "bed": 6, "bathtub": 6, "shower": 6, "kitchen": 6, "fridge": 6, "sink": 6, "toilet": 5, "closet": 5, "sofa": 5,
    "table": 4, "desk": 4, "bookshelf": 4, "dresser": 4, "cabinet": 3, "nightstand": 2, "chair": 1,
}  # fmt: skip


class _WallIndex:
    """Everything furniture may not cut into besides other furniture: walls as rendered and door clearances."""

    def __init__(self, walls: list[Wall], extra: list[tuple[str, Box]] = ()):
        self.items = [(wall.id, box) for wall, box in wall_boxes(walls)] + door_clearances(walls) + list(extra)
        segments = []
        for _, box in self.items:
            dx, dy = box.ux * box.hu, box.uy * box.hu
            segments.append(((box.cx - dx, box.cy - dy), (box.cx + dx, box.cy + dy)))
        self.max_half = max((box.hv for _, box in self.items), default=0.0)
        self.grid = SegmentGrid(segments, cell=2.0)

    def near(self, bbox: tuple[float, float, float, float], margin: float) -> list[tuple[str, Box]]:
        """Walls and clearances whose boxes may come within `margin` of `bbox`.

        The grid holds center lines, so the query is grown by the thickest half extent to catch the box faces.
        """
        return [self.items[i] for i in self.grid.near(*bbox, margin=margin + self.max_half)]


class _FurnitureIndex:
    """Uniform grid of settled furniture boxes, filled as items are placed one by one."""

    CELL = 2.0

    def __init__(self) -> None:
        self.cells: dict[tuple[int, int], list[tuple[FurnitureItem, Box]]] = defaultdict(list)

    def _keys(self, x0: float, y0: float, x1: float, y1: float):
        """Yield every grid cell key covered by the box (x0, y0)-(x1, y1)."""
        for gx in range(math.floor(x0 / self.CELL), math.floor(x1 / self.CELL) + 1):
            for gy in range(math.floor(y0 / self.CELL), math.floor(y1 / self.CELL) + 1):
                yield (gx, gy)

    def add(self, item: FurnitureItem, box: Box) -> None:
        """Register a settled item under every cell its bounding box covers."""
        for key in self._keys(*box.bbox()):
            self.cells[key].append((item, box))

    def near(self, bbox: tuple[float, float, float, float], margin: float) -> list[tuple[FurnitureItem, Box]]:
        """Settled items in cells within `margin` of `bbox`, each item once."""
        x0, y0, x1, y1 = bbox
        seen: dict[str, tuple[FurnitureItem, Box]] = {}
        for key in self._keys(x0 - margin, y0 - margin, x1 + margin, y1 + margin):
            for item, box in self.cells.get(key, ()):
                seen.setdefault(item.id, (item, box))
        return list(seen.values())


def _allowance(a: FurnitureItem, b: FurnitureItem) -> float:
    """How deep two pieces of furniture may overlap: a chair may tuck under a table or desk, others only touch."""
    pair = {a.category, b.category}
    return CHAIR_TUCK if "chair" in pair and pair & {"table", "desk"} else TOUCH


def _hits(item: FurnitureItem, box: Box, walls, furniture) -> list[tuple[str, float]]:
    """(id, depth) of every wall / settled item that `box` cuts into beyond what is allowed."""
    out = [(wall_id, depth) for wall_id, other in walls if (depth := penetration(box, other)[0]) > TOUCH]
    for other_item, other in furniture:
        if other_item.id != item.id and (depth := penetration(box, other)[0]) > _allowance(item, other_item):
            out.append((other_item.id, depth))
    return out


def _search_offsets() -> list[tuple[float, float, float]]:
    """(dx, dy, scale) candidates, cheapest first: small moves before shrinking, never beyond the limits."""
    n = round(MAX_SHIFT / SHIFT_STEP)
    out = []
    for i, j in product(range(-n, n + 1), repeat=2):
        dx, dy = i * SHIFT_STEP, j * SHIFT_STEP
        distance = math.hypot(dx, dy)
        if distance <= MAX_SHIFT + 1e-9:
            out.extend((distance + SCALE_COST * (1 - k), dx, dy, k) for k in SCALE_STEPS)
    out.sort()
    return [(dx, dy, k) for _, dx, dy, k in out]


SEARCH = _search_offsets()


def _min_scale(item: FurnitureItem) -> float:
    """Shrinking stops at MIN_SCALE, and before the model would fall below its smallest believable size."""
    real = model.real_size if (model := model_by_file(item.model)) else None
    if real is None:
        return MIN_SCALE
    width, depth = rendered_footprint(item)
    size = math.sqrt((width / real[0]) * (depth / real[2]))
    return max(MIN_SCALE, SIZE_RANGE[0] / size + 1e-9)


def _place(item: FurnitureItem, walls: _WallIndex, placed: _FurnitureIndex) -> tuple[float, float, float] | None:
    """The cheapest (dx, dy, scale) that clears every wall and settled item, or None."""
    base = furniture_box(item)
    reach = MAX_SHIFT + 0.05
    near_walls = walls.near(base.bbox(), reach)
    near_items = placed.near(base.bbox(), reach)
    obstacles = [(other, TOUCH) for _, other in near_walls]
    obstacles += [(other, _allowance(item, other_item)) for other_item, other in near_items if other_item.id != item.id]

    # 1. Push straight out of the deepest overlap: usually the exact smallest move.
    dx = dy = 0.0
    for _ in range(MTV_ITERATIONS):
        box = base.moved(dx, dy)
        worst: tuple[float, Point2] | None = None
        for other, allowed in obstacles:
            depth, direction = penetration(box, other)
            if depth > allowed and (worst is None or depth - allowed > worst[0]):
                worst = (depth - allowed, direction)
        if worst is None:
            if math.hypot(dx, dy) <= MAX_SHIFT:
                return (dx, dy, 1.0)
            break
        dx, dy = dx + worst[1][0] * (worst[0] + 0.002), dy + worst[1][1] * (worst[0] + 0.002)

    # 2. The nearest clear spot on a grid around the drawn position, allowing a little shrinking.
    lowest = _min_scale(item)
    for dx, dy, k in SEARCH:
        if k < lowest:
            continue
        box = base.moved(dx, dy, k)
        in_the_way = next((n for n, obstacle in enumerate(obstacles) if not is_clear(box, *obstacle)), None)
        if in_the_way is None:
            return (dx, dy, k)
        obstacles.insert(0, obstacles.pop(in_the_way))  # it is probably in the way of the next spot, too
    return None


@dataclass
class FurnitureFix:
    """One change `settle` made to a piece of furniture, with a sentence for the user describing it."""

    item_id: str
    category: str
    action: str  # moved | resized | removed
    shift: float
    scale: float
    conflicts: list[str]
    summary: str
    decided: bool = False  # removed because a review decision asked for it


def _priority(item: FurnitureItem) -> tuple[int, float]:
    """Sort key for settling: higher category rank first, then the bigger footprint."""
    width, depth = rendered_footprint(item)
    return (CATEGORY_RANK.get(item.category, 2), width * depth)


def _adjusted(item: FurnitureItem, dx: float, dy: float, k: float) -> FurnitureItem:
    """A copy of `item` moved by (dx, dy) and, when k < 1, shrunk to k of its rendered size.

    The drawn footprint is kept in `drawn` so later passes can still see where the item was drawn.
    """
    drawn = item.drawn or Footprint(position=item.position, width=item.width, depth=item.depth)
    update: dict = {"position": (round(item.position[0] + dx, 4) + 0.0, round(item.position[1] + dy, 4) + 0.0)}
    if k < 1:
        width, depth = rendered_footprint(item)  # store the rendered size: rendered_footprint is idempotent
        update |= {"width": round(width * k, 4), "depth": round(depth * k, 4)}
    update["drawn"] = drawn
    return item.model_copy(update=update)


def _fix_summary(item: FurnitureItem, dx: float, dy: float, k: float, conflicts: str) -> tuple[str, str]:
    """The fix's action ("moved" or "resized") and a sentence for the user that names what was in the way."""
    what = f"{item.category} {item.id}"
    clear = f"to clear {conflicts}"
    shift = math.hypot(dx, dy)
    if k < 1:
        moved = f" and moved it {shift:.2f} m" if shift > 0.005 else ""
        return "resized", f"Shrank {what} to {k:.0%}{moved} {clear}."
    return "moved", f"Moved {what} {shift:.2f} m {clear}."


def settle(
    building: Building,
    remove: set[str] | frozenset[str] = frozenset(),
    walkways: list[tuple[str, Box]] = (),
) -> tuple[Building, list[FurnitureFix]]:
    """Enforce the furniture rule (`walkways`: floor that must stay clear too, see `make_walkable`): returns the
    corrected building (input untouched) and what changed."""
    walls = _WallIndex(building.walls, walkways)
    placed = _FurnitureIndex()
    kept: dict[str, FurnitureItem] = {}
    fixes: list[FurnitureFix] = []
    named = {item.id: f"{item.category} {item.id}" for item in building.furniture}
    for item in sorted(building.furniture, key=_priority, reverse=True):
        if item.id in remove:
            fixes.append(
                FurnitureFix(item.id, item.category, "removed", 0.0, 1.0, [],
                             f"Removed {item.category} {item.id} (review decision).", decided=True)
            )  # fmt: skip
            continue
        box = furniture_box(item)
        hits = _hits(item, box, walls.near(box.bbox(), 0.05), placed.near(box.bbox(), 0.05))
        if not hits:
            kept[item.id] = item
            placed.add(item, box)
            continue
        conflicts = list(dict.fromkeys(hit_id for hit_id, _ in sorted(hits, key=lambda h: -h[1])))
        in_the_way = ", ".join(named.get(one, one) for one in conflicts[:3])
        found = _place(item, walls, placed)
        if found is None:
            summary = f"Removed {item.category} {item.id}: no room for it clear of {in_the_way}."
            fixes.append(FurnitureFix(item.id, item.category, "removed", 0.0, 1.0, conflicts, summary))
            continue
        dx, dy, k = found
        adjusted = _adjusted(item, dx, dy, k)
        kept[item.id] = adjusted
        placed.add(adjusted, furniture_box(adjusted))
        action, summary = _fix_summary(item, dx, dy, k, in_the_way)
        fixes.append(FurnitureFix(item.id, item.category, action, round(math.hypot(dx, dy), 4), k, conflicts, summary))
    furniture = [kept[f.id] for f in building.furniture if f.id in kept]
    return building.model_copy(update={"furniture": furniture}), fixes


def find_conflicts(building: Building, walkways: list[tuple[str, Box]] = ()) -> list[tuple[str, str, float]]:
    """(furniture id, wall/furniture id, depth) for every violation of the furniture rule."""
    walls = _WallIndex(building.walls, walkways)
    index = _FurnitureIndex()
    boxes = [(item, furniture_box(item)) for item in building.furniture]
    for item, box in boxes:
        index.add(item, box)
    furniture_ids = {item.id for item, _ in boxes}
    out: list[tuple[str, str, float]] = []
    pairs: set[frozenset[str]] = set()
    for item, box in boxes:
        for hit_id, depth in _hits(item, box, walls.near(box.bbox(), 0.05), index.near(box.bbox(), 0.05)):
            if hit_id in furniture_ids:
                if frozenset((item.id, hit_id)) in pairs:
                    continue  # each furniture pair once
                pairs.add(frozenset((item.id, hit_id)))
            out.append((item.id, hit_id, round(depth, 4)))
    return out

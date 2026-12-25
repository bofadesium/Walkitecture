"""Guardrails: what the 3D scene may never show, checked and fixed before it is built (ARCHITECTURE.md §4.4).

Hard rule, always enforced by code (`settle`, in furniture.py):
* Furniture never intersects a wall (doorways included), the clear floor in front of a door (both sides,
  `door_clearances`), or another piece of furniture. A conflicting item moves (up to MAX_SHIFT) and/or
  shrinks a little (down to MIN_SCALE) to the nearest clear spot, or is removed when there is no room for
  it. Only a chair tucked under a table or desk may overlap it (up to CHAIR_TUCK). Bigger, more important
  pieces are placed first and keep their spot.

Judgement calls (`analyze`, in analysis.py): found by code, decided by the AI among precomputed options (each
one a validated edit, so the AI can choose but never invent geometry), with a safe default without AI:
* which piece gives way in a furniture conflict;
* furniture standing outside the building;
* windows between two indoor spaces (almost always a door drawn as a window, or a misread wall);
* spaces that no door leads into, and buildings without an exterior door.

`resolve` (resolution.py) applies the AI's review patches and decisions, then runs `settle` again, so the hard
rule holds whatever was decided. All of this is pure CPU work on a Building (run in a worker process).

Each module only uses the ones before it:

    boxes       walls, doorways and furniture as oriented boxes, and how they overlap
    furniture   the hard rule for furniture
    spaces      rooms, the outdoors and the doors between them, on a raster of the plan
    paths       a clear way to walk between the doors of every room
    builder     collects findings and drops options that can't be applied
    space_findings, wall_findings, furniture_findings   the judgement calls, by subject
    analysis    `analyze`: all findings of a building
    resolution  `resolve` and `enforce`: decisions applied, rules enforced

Import from here. Names with an underscore are internal: only the scene builder (babylon_scene.py, doors.py)
shares them, to see the same rooms and paths.
"""

from app.services.guardrails.analysis import Analysis, analyze
from app.services.guardrails.boxes import TOUCH, Box, door_clearances, furniture_box, penetration, wall_boxes
from app.services.guardrails.furniture import CHAIR_TUCK, MAX_SHIFT, MIN_SCALE, FurnitureFix, find_conflicts, settle
from app.services.guardrails.paths import PATH_WIDTH, _floor, _paths, make_walkable
from app.services.guardrails.resolution import Resolution, enforce, resolve
from app.services.guardrails.spaces import _cell_center, _neighbors, _regions, _space_graph, blocked_doors

__all__ = [
    "CHAIR_TUCK",
    "MAX_SHIFT",
    "MIN_SCALE",
    "PATH_WIDTH",
    "TOUCH",
    "Analysis",
    "Box",
    "FurnitureFix",
    "Resolution",
    "_cell_center",
    "_floor",
    "_neighbors",
    "_paths",
    "_regions",
    "_space_graph",
    "analyze",
    "blocked_doors",
    "door_clearances",
    "enforce",
    "find_conflicts",
    "furniture_box",
    "make_walkable",
    "penetration",
    "resolve",
    "settle",
    "wall_boxes",
]

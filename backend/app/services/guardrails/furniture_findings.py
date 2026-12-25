"""Findings about furniture: in the wrong room, outside the building, or in the way of something else."""

import re
from collections import defaultdict
from dataclasses import dataclass

from app.schemas.building import Building, FurnitureItem
from app.schemas.checks import CheckFinding, CheckOption
from app.schemas.edits import AnyCommandAdapter
from app.services.edits import EditRejected, apply_edit
from app.services.geometry import point_segment_distance
from app.services.guardrails.boxes import _corners, _hull, _outside_hull, wall_boxes
from app.services.guardrails.builder import _Builder, _what
from app.services.guardrails.furniture import FurnitureFix
from app.services.guardrails.spaces import _region_label, _regions
from app.services.guardrails.wall_findings import BATH_FIXTURES, BATHROOM

# Furniture from contradictory contexts never shares a room: a toilet (shower, bathtub) with a kitchen unit
# or stove, a kitchen sink, a fridge, or living/sleeping furniture. Washbasins are not modelled, so a
# bathroom's own sink never counts; a kitchen with a bed (a studio) or a sofa (open plan) is fine.
NEVER_WITH_BATH_FIXTURES = ("kitchen", "sink", "fridge", "bed", "sofa", "desk", "table", "bookshelf", "nightstand",
                            "dresser")  # fmt: skip


def _with_defaults(building: Building, findings: list[CheckFinding], kinds: tuple[str, ...]) -> Building:
    """The building with the default option of some findings applied (to judge rooms as they will be)."""
    for finding in findings:
        if finding.kind not in kinds:
            continue
        option = next(o for o in finding.options if o.id == finding.default)
        for raw in option.commands:
            try:
                building = apply_edit(building, AnyCommandAdapter.validate_python(raw)).building
            except EditRejected:
                break
    return building


@dataclass
class _RoomContents:
    """Indoor free areas of a building (region label ->) with the furniture and room labels inside them."""

    items: dict[int, list[FurnitureItem]]
    names: dict[int, list[str]]


def _room_contents(building: Building, rooms_from: Building) -> _RoomContents | None:
    """`building`'s furniture and `rooms_from`'s labels, grouped by the free areas of `rooms_from`."""
    regions = _regions(rooms_from, [box for _, box in wall_boxes(rooms_from.walls)])
    if regions is None:
        return None
    items: dict[int, list[FurnitureItem]] = defaultdict(list)
    for item in building.furniture:
        idx = regions.index(item.position)
        if idx is not None and regions.labels[idx] >= 0 and not regions.outdoor[idx]:
            items[regions.labels[idx]].append(item)
    names: dict[int, list[str]] = defaultdict(list)
    for room in rooms_from.rooms:
        if room.label_position and (label := _region_label(regions, room.label_position)) is not None:
            names[label].append(room.name)
    return _RoomContents(items, names)


def _incompatible_findings(b: _Builder, rooms: _RoomContents) -> None:
    """Rooms holding bathroom fixtures together with things that never stand in a bathroom: one of the two
    groups is misidentified (a washbasin read as a kitchen sink, a symbol read as a toilet), or a wall between
    two rooms is missing."""
    names = rooms.names
    for label, items in sorted(rooms.items.items()):
        bath = [i for i in items if i.category in BATH_FIXTURES]
        other = [i for i in items if i.category in NEVER_WITH_BATH_FIXTURES]
        if not bath or not other:
            continue
        here = names.get(label, [])
        bath_named = any(BATHROOM.search(n) for n in here)
        other_named = any(not BATHROOM.search(n) for n in here)
        if bath_named != other_named:
            default = "remove_other" if bath_named else "remove_bath"
        else:
            default = "remove_other" if len(other) <= len(bath) else "remove_bath"
        b.add(
            "incompatible_furniture", [i.id for i in bath + other],
            f"{_what(bath)} and {_what(other)} stand in the same room ({' / '.join(here) or 'unnamed'}): bathroom "
            "fixtures never share a room with these.",
            [CheckOption(id="remove_other", description=f"Remove {_what(other)} (misidentified: this is a bathroom)",
                         remove_furniture=[i.id for i in other]),
             CheckOption(id="remove_bath", description=f"Remove {_what(bath)} (misidentified: this is not a bathroom)",
                         remove_furniture=[i.id for i in bath]),
             CheckOption(id="keep", description="Keep both: they are in two rooms and a wall between them is missing")],
            default,
        )  # fmt: skip


# A labelled room's type, from its label (English and Spanish drawings). A room whose labels name several types
# (open plan: "Cocina-comedor", "Kitchen / Living") takes them all; unlabelled rooms, halls, storage, terraces
# and the like are not judged (the bathroom-fixture rule above still applies to them).
ROOM_TYPES = {
    "bathroom": re.compile(BATHROOM.pattern + r"|en.?suite", re.IGNORECASE),
    "kitchen": re.compile(r"kitchen|cocina|pantry|despensa", re.IGNORECASE),
    "bedroom": re.compile(r"bed|dormitor|habitaci[oó]n|alcoba|rec[aá]mara|nursery|guest", re.IGNORECASE),
    "living": re.compile(r"living|lounge|family|sitting|dining|sal[oó]n|estar|comedor", re.IGNORECASE),
    "office": re.compile(r"office|study|despacho|oficina|meeting|conference|reuni[oó]n", re.IGNORECASE),
    "studio": re.compile(r"studio|estudio|loft|monoambiente", re.IGNORECASE),
}
# What never stands in each type of room. Open-plan kitchens (in a living room, an office kitchenette, a Spanish
# "office" by the kitchen) and studios are fine. A category is out of place only when every type of its room
# forbids it.
_BED_ROOM = ("bed", "nightstand", "dresser")
_KITCHEN = ("kitchen", "sink", "fridge")
NEVER_IN = {
    "bathroom": NEVER_WITH_BATH_FIXTURES,
    "kitchen": (*BATH_FIXTURES, *_BED_ROOM),
    "bedroom": (*BATH_FIXTURES, *_KITCHEN),
    "living": (*BATH_FIXTURES, "bed"),
    "office": (*BATH_FIXTURES, "bed"),
    "studio": BATH_FIXTURES,
}
# What makes a room recognisably the type its label says: when none of it is there, the label more likely
# belongs to a neighbouring room (labels are often printed beside their room) than the furniture is wrong.
TYPICAL = {
    "bathroom": BATH_FIXTURES,
    "kitchen": _KITCHEN,
    "bedroom": _BED_ROOM,
    "living": ("sofa", "table"),
    "office": ("desk", "bookshelf"),
    "studio": ("bed", *_KITCHEN, "sofa"),
}
ROOM_WORDS = {"living": "living or dining room", "office": "office or study"}


def _misplaced_findings(b: _Builder, rooms: _RoomContents, flagged: set[str]) -> None:
    """Furniture that does not belong in the type of room it stands in (a toilet in the kitchen, a bed in the
    living room, a fridge in a bedroom): misidentified, or the room's label is misplaced. Items in `flagged`
    already have a finding of their own."""
    for label, items in sorted(rooms.items.items()):
        names = rooms.names.get(label, [])
        types = [kind for kind, pattern in ROOM_TYPES.items() if any(pattern.search(n) for n in names)]
        if not types:
            continue
        misplaced = [
            i for i in items if i.id not in flagged and all(i.category in NEVER_IN[kind] for kind in types)
        ]  # fmt: skip
        if not misplaced:
            continue
        what = " / ".join(ROOM_WORDS.get(kind, kind) for kind in types)
        typical = any(i.category in TYPICAL[kind] for i in items if i not in misplaced for kind in types)
        b.add(
            "misplaced_furniture", [i.id for i in misplaced],
            f"{_what(misplaced)} stand{'s' if len(misplaced) == 1 else ''} in {' / '.join(names)} (a {what}), "
            f"where {'it does' if len(misplaced) == 1 else 'they do'} not belong"
            + ("." if typical else f"; nothing else there is typical of a {what}."),
            [CheckOption(id="remove", description=f"Remove {_what(misplaced)} (misidentified, or not part of this "
                                                  "room)", remove_furniture=[i.id for i in misplaced]),
             CheckOption(id="keep", description="Keep it: the room's label is misplaced (it names a neighbouring "
                                                "room) or wrong")],
            "remove" if typical else "keep",
        )  # fmt: skip


OUTSIDE_HULL_MARGIN = 0.3  # m beyond the building's convex outline before furniture counts as outside
OUTSIDE_FURNITURE_GAP = 1.5  # m from any wall: outdoor furniture this far out is removed by default


def _outside_findings(b: _Builder) -> None:
    """Furniture beyond the building's footprint (the convex outline of its walls): drawing artefacts
    such as legends or symbol libraries, or outdoor furniture on a terrace."""
    walls = b.building.walls
    hull = _hull([corner for _, box in wall_boxes(walls) for corner in _corners(box)])
    for item in b.building.furniture:
        if _outside_hull(item.position, hull) <= OUTSIDE_HULL_MARGIN:
            continue
        gap = min((point_segment_distance(item.position, w.start, w.end) - w.thickness / 2 for w in walls), default=0)
        b.add(
            "furniture_outside", [item.id],
            f"{item.category} {item.id} ({item.width:.2f} x {item.depth:.2f} m, block {item.source_block!r}) stands "
            f"outside the building, {gap:.1f} m from the nearest wall.",
            [CheckOption(id="remove", description="Remove it (a drawing artefact: legend, symbol library, other sheet)",
                         remove_furniture=[item.id]),
             CheckOption(id="keep", description="Keep it (furniture on a balcony, terrace or garden)")],
            "remove" if gap > OUTSIDE_FURNITURE_GAP else "keep",
        )  # fmt: skip


SILENT_SHIFT = 0.03  # m: smaller moves are applied without asking the AI


def _furniture_findings(b: _Builder, fixes: list[FurnitureFix]) -> None:
    """Findings for furniture `make_walkable` had to move, shrink or remove.

    Tiny moves (under SILENT_SHIFT) are applied without asking. Each finding offers accepting the fix,
    removing the item instead, or removing one of the pieces it collided with.
    """
    items = {f.id: f for f in b.building.furniture}
    for fix in fixes:
        if fix.action != "removed" and fix.shift < SILENT_SHIFT and fix.scale >= 1:
            continue
        others = [c for c in fix.conflicts if c in items]
        options = [CheckOption(id="accept", description=fix.summary)]
        if fix.action != "removed":
            options.append(
                CheckOption(id="remove", description=f"Remove {fix.category} {fix.item_id} instead",
                            remove_furniture=[fix.item_id])
            )  # fmt: skip
        for other in others[:2]:
            options.append(
                CheckOption(id=f"remove_other:{other}",
                            description=f"Remove {items[other].category} {other} instead and keep {fix.item_id}",
                            remove_furniture=[other])
            )  # fmt: skip
        item = items[fix.item_id]
        drawn = item.drawn or item
        b.add(
            "furniture_conflict", [fix.item_id, *others],
            f"{fix.category} {fix.item_id} (block {item.source_block!r}, drawn {drawn.width:.2f} x {drawn.depth:.2f} m"
            f" at {drawn.position}) cuts into {', '.join(fix.conflicts[:3])}.",
            options, "accept",
        )  # fmt: skip

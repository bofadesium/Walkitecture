"""DXF -> canonical building model (walls with openings, rooms, furniture).

Entities are classified by `classify.DrawingClassifier` (layer names, block names, geometry), then:

* Walls   - wall-layer lines (plus top-level layer "0" linework when the wall layers are sparse,
            which is how the example call-center drawing is organized). 'auto' wall style detects
            double-line drawings; pairing takes the *widest* parallel gap first and absorbs any
            lines inside that band, so multi-leaf (cavity/plastered) walls become one wall.
* Openings - door/window blocks or linework, projected onto their host wall. Wall pieces broken at
            an opening (and small gaps at T-junctions) are merged back into one wall.
* Rooms   - closed outlines on room layers; names from text inside them (or room-like words).
* Furniture - furniture blocks matched to the GLB library and oriented away from the nearest wall.

Declared drawing units are sanity-checked against the building size (real files often lie).
"""

import math
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from itertools import pairwise
from typing import NamedTuple

from ezdxf.disassemble import recursive_decompose, to_primitives
from ezdxf.entities import DXFGraphic
from ezdxf.enums import InsertUnits
from ezdxf.math import Vec3
from ezdxf.units import conversion_factor

from app.config import Settings
from app.schemas.building import Building, Opening, Point2, Room, Wall
from app.schemas.parse import ParseOptions
from app.services.classify import (
    FILLED_TYPES,
    LINEAR_TYPES,
    LINTEL_LAYER,
    WALL_TYPES,
    DrawingClassifier,
    is_annotation_layer,
    is_closed_shape,
    polyline_points,
)
from app.services.drawing_reader import DrawingReadError, read_dxf
from app.services.drawn_doors import hang_as_drawn, leave_open
from app.services.furniture_catalog import category_from_size
from app.services.furniture_placement import FurnitureCandidate, place_furniture
from app.services.geometry import (
    MIN_HEADER,
    MIN_OPENING_WIDTH,
    MIN_WALL_LENGTH,
    SegmentGrid,
    add,
    bounding_box,
    cross,
    dot,
    line_intersection,
    point_in_polygon,
    point_segment_distance,
    polygon_centroid,
    project_param,
    scale,
    segments_intersect,
    sub,
    unit,
    validate_building,
)
from app.services.layers import layer_patterns
from app.services.plain_lines import OF_OTHER_PROGRAMS, around_area
from app.services.room_labels import Label, labels, names_a_room, room_tag
from app.services.round_walls import Arc, RoundWall, arc_through, round_walls, split_windows, through_openings
from app.services.window_walls import jambs, window_walls

UNIT_FACTORS = {"mm": 0.001, "cm": 0.01, "m": 1.0, "in": 0.0254, "ft": 0.3048}
UNIT_PREFERENCE = ("m", "mm", "cm", "in", "ft")  # tried in order when the header is implausible
PLAUSIBLE_EXTENT = (2.0, 300.0)  # meters across: a room ... a large building
TEXT_TYPES = {"TEXT", "MTEXT"}
SKIP_IN_POINTS = {"TEXT", "MTEXT", "ATTRIB", "ATTDEF", "DIMENSION", "HATCH"}
MAX_INSERT_DEPTH = 8
MAX_COPIES = 2000  # of a block that one reference puts in rows: more are tiles, or a file made to hurt
SNAP_TOLERANCE = 0.01  # m: endpoints closer than this are merged
MAX_BRIDGE_GAP = 4.0  # m: largest wall gap an opening may bridge
LAYER0_SPARSE_RATIO = 0.25  # use layer "0" lines too when wall layers hold < 25% of their length
# Floor tiles drawn as 0.25 m line grids on the wall layer used to pair with a real wall's face (ranked
# widest-gap-first they claimed slices of it) and block the real partition. Pairs overlapping less than
# MIN_PAIR_OVERLAP are "short": they rank after all long pairs, and count only when they cover most of both
# lines (a pier's two short faces), not a short line against a long face.
MIN_PAIR_OVERLAP = 0.3
SHORT_PAIR_SHARE = 0.6
# Beside a door or a window, what is left of a wall is often shorter than the wall is thick. The shape of such a stub
# doesn't tell which of its lines are the faces and which the ends, so it counts where it goes on from a longer piece.
MIN_STUB = 0.03
DOUBLE_LINE_SHARE = 0.4  # 'auto': double-line when >= 40% of wall-line length pairs up
FREE_SHARE = 0.6  # of a pair of lines that another wall may have used a part of: with less, they are no wall
PARALLEL_SIN = math.sin(math.radians(2.0))


class ParseError(Exception):
    """The drawing could not be turned into a building model."""


@dataclass
class ParseResult:
    """What `parse_dxf` returns: the building, warnings for the user, parse statistics, and furniture
    blocks it could not classify (left for the LLM classifier).
    """

    building: Building
    warnings: list[str]
    stats: dict
    unresolved_furniture: list[FurnitureCandidate] = field(default_factory=list)


@dataclass
class _Centerline:
    """A wall as a center line from a to b with a thickness, before it becomes a Wall."""

    a: Point2
    b: Point2
    thickness: float
    round: bool = False  # a piece of a round wall

    @property
    def length(self) -> float:
        """Length of the center line."""
        return math.dist(self.a, self.b)


@dataclass
class _Collected:
    """Entities sorted by what the layer and block classifier thinks they are, gathered by `_collect`."""

    walls: list[DXFGraphic] = field(default_factory=list)
    lintels: list[DXFGraphic] = field(default_factory=list)  # those of `walls` that only show the wall above a doorway
    filled_walls: list[DXFGraphic] = field(default_factory=list)  # areas on the layers for walls
    layer0_lines: list[DXFGraphic] = field(default_factory=list)
    unclassified_lines: list[DXFGraphic] = field(default_factory=list)
    openings: list[tuple[str, DXFGraphic]] = field(default_factory=list)
    furniture: list[tuple[str | None, str, DXFGraphic]] = field(default_factory=list)  # (category, matched_by, e)
    room_shapes: list[DXFGraphic] = field(default_factory=list)
    texts: list[Label | tuple[DXFGraphic, bool]] = field(default_factory=list)  # (entity, surely about a room)
    layer_counts: Counter = field(default_factory=Counter)
    unreadable: Counter = field(default_factory=Counter)  # kinds of objects


# --- Public entry point ----------------------------------------------------------------


def parse_dxf(data: bytes, options: ParseOptions, settings: Settings) -> ParseResult:
    """Turn a DXF drawing into a Building: walls, doors and windows, rooms and furniture.

    Units are taken from `options`, the drawing header, or guessed from the building's size. Raises
    ParseError when the file cannot be read or holds no usable wall geometry.
    """
    try:
        doc = read_dxf(data)
    except DrawingReadError as exc:
        raise ParseError(str(exc)) from exc

    warnings: list[str] = []
    patterns = layer_patterns(settings, options)
    classifier = DrawingClassifier(doc, patterns)
    collected = _Collected()
    _collect(doc.modelspace(), classifier, collected, warnings)
    warnings += _left_out(collected)

    wall_entities = _wall_candidates(collected, warnings)
    raw_segments: list[tuple[Point2, Point2]] = []
    raw_curves: list[tuple[str, list[Point2]]] = []
    raw_widths: dict[tuple[Point2, Point2], float] = {}
    for entity in wall_entities:
        straight, curves = _outline(entity)
        raw_segments.extend(straight)
        raw_widths.update(dict.fromkeys(straight, _line_width(entity)))
        raw_curves.extend((entity.dxftype(), points) for points in curves)
    along_curves = [step for _, points in raw_curves for step in pairwise(points)]

    insunits = int(doc.header.get("$INSUNITS", 0) or 0)
    factor, units_label = _unit_factor(insunits, options, raw_segments + along_curves, warnings)

    widths = {(scale(a, factor), scale(b, factor)): width * factor for (a, b), width in raw_widths.items()}
    meters = [(scale(a, factor), scale(b, factor)) for a, b in raw_segments]
    meters = _dedupe([(a, b) for a, b in meters if math.dist(a, b) >= 0.02])
    ends = [p for segment in meters for p in segment] + [scale(p, factor) for step in along_curves for p in step]
    if not meters and not any(math.dist(a, b) * factor >= 0.02 for a, b in along_curves):
        raise ParseError("All wall segments are degenerate after unit conversion. Check the drawing units.")
    origin = (min(x for x, _ in ends), min(y for _, y in ends))

    def to_plan(p: Point2) -> Point2:
        """Drawing coordinates to plan meters, with the plan's origin at the walls' lower-left corner."""
        return (p[0] * factor - origin[0], p[1] * factor - origin[1])

    segments = [(sub(a, origin), sub(b, origin)) for a, b in meters]
    arcs, bulges = _wall_arcs([(kind, [to_plan(p) for p in points]) for kind, points in raw_curves], segments)
    opening_points = [(kind, [to_plan(p) for p in _entity_points(e)]) for kind, e in collected.openings]
    # Door swings: (hinge, latch candidates) per arc, to hang each door on the wall it really sits in.
    loose = [e for kind, e in collected.openings if kind == "door" and e.dxftype() != "INSERT"]
    leaves = _Lines([line for e in loose for line in _straight_lines(e, to_plan)])
    swings = [_swing_arcs(e, to_plan, leaves) if kind == "door" else [] for kind, e in collected.openings]
    parts = _parts_of_doors(collected.openings, [pts for _, pts in opening_points], swings)
    for k, of in _other_halves(swings, segments).items():
        opening_points[of][1].extend(opening_points[k][1])
        swings[of] += swings[k]
        parts.add(k)
    drawn_with = [
        _straight_lines(e, to_plan) if kind == "window" or not s else []
        for (kind, e), s in zip(collected.openings, swings, strict=True)
    ]
    glass = [k for k, (kind, _) in enumerate(opening_points) if kind == "window" and drawn_with[k]]
    for k, of in jambs([drawn_with[k] for k in glass], options.max_wall_thickness).items():
        opening_points[glass[of]][1].extend(opening_points[glass[k]][1])
        drawn_with[glass[of]] += drawn_with[glass[k]]
        parts.add(glass[k])
    whole = [k for k, (_, pts) in enumerate(opening_points) if pts and k not in parts]
    drawn_with = [drawn_with[k] for k in whole]
    swings, opening_points = [swings[k] for k in whole], [opening_points[k] for k in whole]
    lintels = [(to_plan(a), to_plan(b)) for e in collected.lintels for a, b in _outline(e)[0]]
    passages = _passages(lintels, [pts for _, pts in opening_points], options)
    opening_points += [("door", pts) for pts in passages]
    swings += [[] for _ in passages]
    # What the gaps between two pieces of a wall are for. A door is in its gap when it is closed.
    gaps = [pts for (_, pts), found in zip(opening_points, swings, strict=True) if not found]
    gaps += [list(line) for line in _doorways(swings)]

    style = options.wall_style
    paired: list[_Centerline] = []
    rounds: list[RoundWall] = []
    if style in ("auto", "double_line"):
        pair_warnings: list[str] = []
        min_t, max_t = options.min_wall_thickness, options.max_wall_thickness
        rounds, faces = round_walls(arcs, min_t, max_t)
        lines = segments + [arcs[k].ends for k in bulges if k not in faces]
        paired = _pair_double_lines(lines, min_t, max_t, pair_warnings, gaps) if lines else []
        total = sum(math.dist(a, b) for a, b in lines) + sum(arcs[k].length for k in faces)
        share = 2 * sum(w.length for w in [*paired, *(r.middle for r in rounds)]) / total if total else 0.0
        if style == "auto":
            style = "double_line" if share >= DOUBLE_LINE_SHARE else "centerline"
        if style == "double_line":
            warnings.extend(pair_warnings)
            if not paired and not rounds:
                raise ParseError(
                    "Double-line mode found no parallel wall-face pairs. Try wallStyle='centerline' or adjust "
                    "min/maxWallThickness."
                )

    thickness = options.wall_thickness or settings.default_wall_thickness
    centerlines = paired
    if style == "centerline":
        centerlines = [_Centerline(a, b, thickness) for a, b in segments]
        for wall, line in zip(centerlines, meters, strict=False):  # those made of arcs come after the others
            if not options.wall_thickness and options.min_wall_thickness <= widths[line] <= options.max_wall_thickness:
                wall.thickness = widths[line]
        rounds = [RoundWall(arc, thickness) for arc in arcs if not _is_a_swing(arc, segments)]
    max_gap = options.max_wall_thickness if style == "double_line" else thickness

    # A single arc has no point at its hinge, on the other side of the doorway.
    filled = [
        (kind, points + [p for swing in found for p in (swing.hinge, swing.closed)])
        for (kind, points), found in zip(opening_points, swings, strict=True)
    ]
    rounds = through_openings(rounds, filled, MAX_BRIDGE_GAP)
    centerlines += [_Centerline(*wall.line(piece), wall.thickness, True) for wall in rounds for piece in wall.pieces()]
    in_parts = split_windows(rounds, opening_points)
    windows, doorways = [], [[line] for line in _doorways(swings)]
    for k, lines in enumerate(drawn_with):
        if lines and k not in in_parts:
            (windows if opening_points[k][0] == "window" else doorways).append(lines)
    drawn_walls = [(c.a, c.b, c.thickness) for c in centerlines]
    glazed = window_walls(windows, doorways, drawn_walls, options.max_wall_thickness)
    centerlines += [_Centerline(a, b, t) for a, b, t in glazed]
    opening_points = [part for k, opening in enumerate(opening_points) for part in in_parts.get(k, [opening])]
    swings = [found for k, found in enumerate(swings) for _ in in_parts.get(k, [found])]

    _extend_to_corners(centerlines)
    centerlines = _bridge_gaps(centerlines, gaps, max_gap)
    _snap_endpoints(centerlines)
    centerlines = [c for c in centerlines if c.length >= MIN_WALL_LENGTH]

    ceiling = options.ceiling_height or settings.default_ceiling_height
    walls = [
        Wall(id=f"wall_{i}", start=_r(c.a), end=_r(c.b), thickness=round(c.thickness, 4), height=ceiling)
        for i, c in enumerate(centerlines, start=1)
    ]
    # Real drawings often hold other sheets/details beside the plan: ignore anything outside the walls.
    inside = _building_box(walls)
    outside = 0
    kept = [i for i, (_, pts) in enumerate(opening_points) if any(inside(p) for p in pts)]
    outside += len(opening_points) - len(kept)
    above = {id(e) for e in collected.lintels}
    faces_drawn = [(to_plan(a), to_plan(b)) for e in wall_entities if id(e) not in above for a, b in _outline(e)[0]]
    drawn = _Lines(faces_drawn + [face for wall in rounds for face in wall.faces()])
    for i in kept:
        if across := _between_walls(swings[i], swings, walls, drawn):
            walls.append(across.model_copy(update={"id": f"wall_{len(walls) + 1}"}))
    kept_openings = [(opening_points[i][0], _door_line(swings[i], walls, drawn) or opening_points[i][1]) for i in kept]
    if extended := _extend_into_openings(walls, kept_openings):
        warnings.append(f"Extended {extended} wall(s) through windows/doors that filled a gap up to another wall.")
    _place_openings(walls, kept_openings, options, settings, warnings)
    hang_as_drawn(walls, [swing[:3] for i in kept for swing in swings[i]])
    leave_open(walls, passages)
    rooms, dropped_rooms = _build_rooms(collected, to_plan, inside, walls)
    outside += dropped_rooms

    candidates = []
    for category, matched_by, e in collected.furniture if options.place_furniture else []:
        points = [to_plan(p) for p in _entity_points(e)]
        if not points:
            continue
        candidate = FurnitureCandidate(
            block=e.dxf.get("name", "?"),
            layer=e.dxf.get("layer", "0"),
            category=category,
            matched_by=matched_by,
            points=points,
            round_shape=_has_circle(e),
            rotation=_direction(e, float(e.dxf.get("rotation", 0.0))),
        )
        if not inside(candidate.center):
            outside += 1
            continue
        if candidate.category is None:
            guess = category_from_size(*candidate.local_size, candidate.layer, candidate.block)
            candidate.category, candidate.matched_by = guess, "size" if guess else candidate.matched_by
        candidates.append(candidate)
    if outside:
        warnings.append(f"Ignored {outside} openings/rooms/furniture outside the building (other sheets or details).")
    resolved = [c for c in candidates if c.category]
    unresolved = [c for c in candidates if not c.category]
    furniture = place_furniture(resolved, walls, warnings, rooms=rooms)

    building = Building(ceiling_height=ceiling, walls=walls, rooms=rooms, furniture=furniture)
    for problem in validate_building(building):
        warnings.append(f"Validation: {problem.message}")

    xs = [p[0] for w in walls for p in (w.start, w.end)]
    ys = [p[1] for w in walls for p in (w.start, w.end)]
    stats = {
        "detectedUnits": units_label,
        "unitFactor": factor,
        "planOrigin": [round(origin[0], 6), round(origin[1], 6)],  # drawing units * factor - origin = plan
        "wallStyle": style,
        "extent": [round(max(xs, default=0), 3), round(max(ys, default=0), 3)],
        "wallCount": len(walls),
        "windowCount": sum(o.type == "window" for w in walls for o in w.openings),
        "doorCount": sum(o.type == "door" for w in walls for o in w.openings),
        "roomCount": len(rooms),
        "furnitureCount": len(furniture),
        "unresolvedFurnitureBlocks": sorted({c.block for c in unresolved}),
        "layers": dict(sorted(collected.layer_counts.items())),
    }
    return ParseResult(building=building, warnings=warnings, stats=stats, unresolved_furniture=unresolved)


# --- Entity collection -------------------------------------------------------------------


def _collect(
    entities, classifier: DrawingClassifier, out: _Collected, warnings: list[str], inherited: str | None = None,
    depth: int = 0,
) -> None:  # fmt: skip
    """Sort `entities` into `out`, recursing into block references that are not doors, windows or furniture.

    Entities on layer "0" inside a block take the layer of the block reference, as in CAD programs.
    """
    for entity in entities:
        if isinstance(entity, OF_OTHER_PROGRAMS):
            out.unreadable[entity.dxftype()] += 1
            continue
        layer = entity.dxf.get("layer", "0")
        if layer == "0" and inherited:
            layer = inherited
            entity.dxf.layer = inherited
        out.layer_counts[layer] += 1
        cls = classifier.classify(entity, layer)
        dxftype = entity.dxftype()

        if dxftype == "INSERT":
            if 1 < entity.mcount <= MAX_COPIES:  # rows of one block
                out.layer_counts[layer] -= 1
                _collect(entity.multi_insert(), classifier, out, warnings, inherited=inherited, depth=depth)
            elif cls.category in ("window", "door"):
                out.openings.append((cls.category, entity))
            elif cls.category == "furniture":
                out.furniture.append((cls.furniture_category, cls.matched_by, entity))
            else:
                tag = room_tag(entity, classifier.patterns.match(layer) == "room", cls.category == "annotation")
                if tag:
                    out.texts.append(tag)
                if not cls.explode or depth >= MAX_INSERT_DEPTH or (tag and tag.about_a_room):
                    continue  # the frame around a room's name would pass for the room's outline
                try:
                    children = list(entity.virtual_entities())
                except Exception as exc:  # malformed blocks should not abort the whole parse
                    warnings.append(f"Skipped block reference {entity.dxf.get('name', '?')}: {exc}")
                    continue
                _collect(children, classifier, out, warnings, inherited=layer, depth=depth + 1)
            continue

        match cls.category:
            case "wall" if dxftype in WALL_TYPES:
                out.walls.append(entity)
                if LINTEL_LAYER.search(layer):
                    out.lintels.append(entity)
            case "hatch" | "other" if dxftype in FILLED_TYPES and classifier.patterns.match(layer) == "wall":
                out.filled_walls.append(entity)
            case "window" | "door":
                out.openings.append((cls.category, entity))
            case "room":
                out.room_shapes.append(entity)
            case "room_label":
                out.texts.append((entity, True))
            case "annotation" if dxftype in TEXT_TYPES:
                out.texts.append((entity, False))
            case "other" if dxftype in LINEAR_TYPES and depth == 0:
                out.unclassified_lines.append(entity)
                if layer == "0":
                    out.layer0_lines.append(entity)


def _wall_candidates(collected: _Collected, warnings: list[str]) -> list[DXFGraphic]:
    """The entities to build walls from, falling back to layer "0" or unclassified lines, with a warning.

    Raises ParseError when there is no line geometry at all.
    """
    if collected.filled_walls:  # usually with lines around them, which say the same
        wall_length, around = (sum(_length(e) for e in walls) for walls in (collected.walls, collected.filled_walls))
        if wall_length < around / 2:
            return collected.walls + collected.filled_walls
    if collected.walls:
        wall_length = sum(_length(e) for e in collected.walls)
        layer0_length = sum(_length(e) for e in collected.layer0_lines)
        if collected.layer0_lines and wall_length < LAYER0_SPARSE_RATIO * layer0_length:
            warnings.append(
                f"Wall layers hold little geometry ({wall_length:.0f} vs {layer0_length:.0f} drawing units on "
                "layer '0'); layer '0' linework was also treated as walls."
            )
            return collected.walls + collected.layer0_lines
        return collected.walls
    if not collected.unclassified_lines:
        message = (
            'No wall geometry found: there are no lines on a layer named after walls, such as "WALLS", and no others '
            f"that could be walls. Layers in the drawing: {_some(sorted(collected.layer_counts))}."
        )
        raise ParseError(" ".join([message, *_left_out(collected)]))
    lines = [e for e in collected.unclassified_lines if not is_annotation_layer(e.dxf.layer)]
    lines = lines or collected.unclassified_lines
    used = sorted({e.dxf.layer for e in lines})
    warnings.append(
        f'No layer with lines is named after walls, such as "WALLS". {len(lines)} lines on these layers were taken for '
        f"walls: {_some(used)}."
    )
    return lines


def _left_out(collected: _Collected) -> list[str]:
    """What to say about objects that only the program that made them can read, if there are any."""
    if not collected.unreadable:
        return []
    kinds = _some([f"{kind} ({n})" for kind, n in sorted(collected.unreadable.items())])
    return [
        f"Objects that only the program that made them can read were left out: {kinds}. In AutoCAD, the command "
        "EXPORTTOAUTOCAD saves a copy of the drawing with lines in their place."
    ]


def _some(names: list[str], most: int = 20) -> str:
    """The names for a message: a drawing can have hundreds of layers."""
    return ", ".join(names[:most]) + (f" and {len(names) - most} more" if len(names) > most else "") or "none"


def _line_width(entity: DXFGraphic) -> float:
    """How wide a polyline is drawn, in drawing units. Some walls are one line as wide as the wall is thick."""
    if entity.dxftype() == "LWPOLYLINE":
        return float(entity.dxf.get("const_width", 0.0) or max(entity[0][2:4], default=0.0)) if len(entity) else 0.0
    if entity.dxftype() == "POLYLINE" and entity.vertices:
        return float(entity.dxf.get("default_start_width", 0.0) or entity.vertices[0].dxf.get("start_width", 0.0))
    return 0.0


def _length(entity: DXFGraphic) -> float:
    """Total length of an entity's lines and arcs, in drawing units."""
    lines, curves = _outline(entity)
    return sum(math.dist(a, b) for a, b in lines + [step for points in curves for step in pairwise(points)])


def _outline(entity: DXFGraphic) -> tuple[list[tuple[Point2, Point2]], list[list[Point2]]]:
    """The straight lines of a line, a polyline (closed ones closed) or around an area, and points along each arc.

    Mesh polylines have neither.
    """
    dxftype = entity.dxftype()
    if dxftype == "LINE":
        s, e = entity.dxf.start, entity.dxf.end
        return [((s.x, s.y), (e.x, e.y))], []
    if dxftype in ("ARC", "CIRCLE"):
        return [], [[(v.x, v.y) for v in _curve_points(entity)]]
    if dxftype in FILLED_TYPES:
        return around_area(entity)
    if dxftype == "POLYLINE" and (entity.is_poly_face_mesh or entity.is_polygon_mesh):
        return [], []
    if entity.has_arc:
        parts = [_outline(part) for part in entity.virtual_entities()]
        return [line for lines, _ in parts for line in lines], [curve for _, curves in parts for curve in curves]
    points = polyline_points(entity)
    closed = entity.closed if dxftype == "LWPOLYLINE" else entity.is_closed
    if closed and len(points) > 2:
        points.append(points[0])
    return list(pairwise(points)), []


CURVES = {"ARC", "CIRCLE", "ELLIPSE"}
CURVE_SAMPLES = 17  # points per arc/circle/ellipse: plenty for a footprint, and bounded


def _entity_points(entity: DXFGraphic) -> list[Point2]:
    """Points outlining an entity (for footprints). Curves are sampled at fixed angles: ezdxf's adaptive
    flattening can stall on degenerate arcs inside furniture blocks (a sink with 127 tiny arcs did)."""
    parts = [e for e in recursive_decompose([entity]) if e.dxftype() not in SKIP_IN_POINTS]
    points: list[Point2] = []
    for curve in (e for e in parts if e.dxftype() in CURVES):
        points.extend((v.x, v.y) for v in _curve_points(curve))
    for primitive in to_primitives([e for e in parts if e.dxftype() not in CURVES]):
        points.extend((v.x, v.y) for v in primitive.vertices())
    return points


def _curve_points(curve: DXFGraphic):
    """CURVE_SAMPLES points along an arc, circle or ellipse."""
    kind = curve.dxftype()
    if kind == "ELLIPSE":
        start, end = curve.dxf.start_param, curve.dxf.end_param
        span = (end - start) % math.tau or math.tau
        return curve.vertices(start + span * i / (CURVE_SAMPLES - 1) for i in range(CURVE_SAMPLES))
    if kind == "CIRCLE":
        return curve.vertices(360 * i / CURVE_SAMPLES for i in range(CURVE_SAMPLES))
    start, end = curve.dxf.start_angle, curve.dxf.end_angle
    span = (end - start) % 360 or 360
    return curve.vertices(start + span * i / (CURVE_SAMPLES - 1) for i in range(CURVE_SAMPLES))


def _direction(entity: DXFGraphic, angle: float) -> float:
    """An angle of an entity in the drawing's coordinates: of what some programs mirror, we see the back."""
    return Vec3(entity.ocs().to_wcs(Vec3.from_deg_angle(angle))).angle_deg


def _has_circle(entity: DXFGraphic) -> bool:
    """Does the entity (or the block it references) contain a circle? Used to spot round furniture."""
    return any(e.dxftype() == "CIRCLE" for e in recursive_decompose([entity]))


def _unit_factor(
    insunits: int, options: ParseOptions, segments: list[tuple[Point2, Point2]], warnings: list[str]
) -> tuple[float, str]:
    """Factor from drawing units to meters, and a label for the stats.

    Order of preference: an explicit scale, explicit units, the declared $INSUNITS when they give a
    plausible building size, then the first unit that does. Guesses add a warning.
    """
    if options.scale:
        return options.scale, "custom scale"
    if options.units != "auto":
        return UNIT_FACTORS[options.units], options.units

    xs = [p[0] for seg in segments for p in seg]
    ys = [p[1] for seg in segments for p in seg]
    extent = max(max(xs) - min(xs), max(ys) - min(ys)) if xs else 0.0
    lo, hi = PLAUSIBLE_EXTENT

    declared: tuple[float, str] | None = None
    if insunits:
        try:
            unit_enum = InsertUnits(insunits)
            declared = (conversion_factor(unit_enum, InsertUnits.Meters), unit_enum.name.lower())
        except (ValueError, KeyError, ZeroDivisionError):
            warnings.append(f"Unsupported $INSUNITS value {insunits}; guessing units from the building size.")
    if declared and lo <= extent * declared[0] <= hi:
        return declared

    guess = next((u for u in UNIT_PREFERENCE if lo <= extent * UNIT_FACTORS[u] <= hi), "m")
    if declared:
        warnings.append(
            f"The drawing declares {declared[1]}, which would make the building {extent * declared[0]:.3g} m "
            f"across; using '{guess}' ({extent * UNIT_FACTORS[guess]:.1f} m) instead. Pass 'units' to override."
        )
    else:
        warnings.append(
            f"Drawing has no units ($INSUNITS unset); assumed '{guess}' from its {extent:.0f}-unit extent. "
            "Pass 'units' or 'scale' to override."
        )
    return UNIT_FACTORS[guess], f"{guess} (guessed)"


def _dedupe(segments: list[tuple[Point2, Point2]]) -> list[tuple[Point2, Point2]]:
    """Drop exact duplicates (the same line drawn on two layers)."""
    seen: set[tuple] = set()
    out = []
    for a, b in segments:
        key = tuple(sorted(((round(a[0], 3), round(a[1], 3)), (round(b[0], 3), round(b[1], 3)))))
        if key not in seen:
            seen.add(key)
            out.append((a, b))
    return out


# --- Wall reconstruction -----------------------------------------------------------------


def _wall_arcs(
    curves: list[tuple[str, list[Point2]]], segments: list[tuple[Point2, Point2]]
) -> tuple[list[Arc], list[int]]:
    """The arcs of the walls, and which of them are parts of polylines. Those that are as good as straight join the
    `segments`."""
    arcs, bulges = {}, set()
    for kind, points in curves:
        arc = arc_through(points)
        if arc is None:
            if math.dist(points[0], points[-1]) >= 0.02:
                segments.append((points[0], points[-1]))
            continue
        if kind == "CIRCLE":
            arc = arc._replace(start=0.0, span=math.tau)
        key = tuple(round(v, 3) for v in (*arc.center, arc.radius, arc.start, arc.span))
        arcs.setdefault(key, arc)  # the same arc may be there twice, on two layers
        if kind not in CURVES:
            bulges.add(key)
    return list(arcs.values()), [k for k, key in enumerate(arcs) if key in bulges]


def _is_a_swing(arc: Arc, segments: list[tuple[Point2, Point2]]) -> bool:
    """Whether an arc between single lines is no round wall but a door's swing, with its hinge at the end of a line, or
    a column."""
    if arc.span > math.tau - 1e-6:
        return arc.radius < DOOR_RADIUS[1]
    ends = (p for segment in segments for p in segment)
    return arc.radius <= DOOR_RADIUS[1] and any(math.dist(p, arc.center) <= 0.05 for p in ends)


def _pair_double_lines(
    segments: list[tuple[Point2, Point2]],
    min_t: float,
    max_t: float,
    warnings: list[str],
    openings: list[list[Point2]] = (),
) -> list[_Centerline]:
    """Pair parallel face lines into centerlines, widest gap first.

    A long face may pair with several shorter ones. Lines lying inside an accepted wall band
    (inner leaves of cavity walls) are absorbed so they cannot form extra, thinner walls. `openings` are the points of
    each door and window: some outer walls are nothing but windows with short piers between them.
    """
    dirs = [unit(sub(b, a)) for a, b in segments]
    neighbors: list[list[tuple[int, float]]] = [[] for _ in segments]  # (other, signed offset from i)
    candidates, stubs = [], []
    # Partners lie within max_t of each other, so only nearby segments need the exact checks below
    # (all-pairs was ~36M comparisons on a 44k-entity drawing).
    grid = SegmentGrid(segments, cell=max(1.0, 2 * max_t))
    for i, (a, b) in enumerate(segments):
        di, li = dirs[i], math.dist(a, b)
        box = (min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1]))
        for j in grid.near(*box, margin=max_t + 0.05):
            if j <= i:
                continue
            c, d = segments[j]
            if abs(cross(di, dirs[j])) > PARALLEL_SIN:
                continue
            off_c, off_d = cross(di, sub(c, a)), cross(di, sub(d, a))
            if off_c * off_d <= 0 or abs(off_c - off_d) > 0.02:
                continue
            offset = (off_c + off_d) / 2
            gap = abs(offset)
            if gap > max_t:
                continue
            tc, td = dot(sub(c, a), di), dot(sub(d, a), di)
            lo, hi = max(0.0, min(tc, td)), min(li, max(tc, td))
            if hi - lo <= 0.01:
                continue
            neighbors[i].append((j, offset))
            neighbors[j].append((i, cross(dirs[j], sub(a, c))))
            overlap, side = hi - lo, math.copysign(1.0, offset)
            short = overlap < MIN_PAIR_OVERLAP
            # A short line against a long face is pattern work (tiles), not a wall piece.
            pattern = short and overlap < SHORT_PAIR_SHARE * max(li, math.dist(c, d))
            if gap < min_t or overlap < MIN_STUB:
                continue
            if pattern or overlap < 1.02 * gap:
                stubs.append((-gap, -overlap, i, j, lo, hi, side))
            if not pattern and overlap >= max(MIN_WALL_LENGTH, gap):
                candidates.append((short or overlap < 1.02 * gap, -gap, -overlap, i, j, lo, hi, side))

    used: list[list[tuple[float, float]]] = [[] for _ in segments]
    centerlines: list[_Centerline] = []
    faces_of: list[list[_Centerline]] = [[] for _ in segments]  # the walls that a line is a face of

    def beside_opening(stub: _Centerline) -> bool:
        """Whether a stub ends where an opening begins that is in no wall yet. Some drawings have only the glass on the
        layer for windows, and the frame around it elsewhere."""
        near = without_wall.near(stub)
        for end, start in ((stub.a, stub.b), (stub.b, stub.a)) if near else ():
            d = unit(sub(end, start))
            spans = [_span_on(end, d, stub.thickness, points) for points in near]
            if any(span and -0.05 <= span[0] <= 0.3 for span in spans):
                lines = [segments[k] for k in grid.near(*end, *end, margin=stub.thickness / 2 + 0.05)]
                if any(_closes(end, d, stub.thickness, shape) for shape in (*lines, *near)):
                    return not is_end_of_other(stub)
        return False

    def is_end_of_other(stub: _Centerline) -> bool:
        """Whether a stub is the last piece of a wall across, between a door and the windows at both sides of it."""
        middle, d = scale(add(stub.a, stub.b), 0.5), unit(sub(stub.b, stub.a))
        side = scale((-d[1], d[0]), stub.thickness / 2)
        across = _Centerline(add(middle, side), sub(middle, side), stub.length)
        return any(_goes_on(across, wall) for wall in before if wall.length > max(2 * wall.thickness, MIN_PAIR_OVERLAP))

    def goes_on(stub: _Centerline) -> bool:
        """Whether a stub is on the same line as a wall found before."""
        far = scale(unit(sub(stub.b, stub.a)), MAX_BRIDGE_GAP)
        (x0, y0), (x1, y1) = sub(stub.a, far), add(stub.b, far)
        near = grid.near(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1), margin=stub.thickness)
        return any(_goes_on(stub, wall) for k in near for wall in faces_of[k])

    def accept(gap: float, i: int, j: int, lo: float, hi: float, side: float, stub: bool = False) -> None:
        """Make a wall of the lines i and j, unless one of them belongs to another wall already."""
        a, di = segments[i][0], dirs[i]
        c, dj = segments[j][0], dirs[j]
        taken = [*used[i], *(_param_range(segments[i], di, *(add(c, scale(dj, t)) for t in span)) for span in used[j])]
        start, end = _longest_free(lo, hi, taken)
        if end - start < FREE_SHARE * (hi - lo):
            return
        lo, hi = start, end
        pa, pb = add(a, scale(di, lo)), add(a, scale(di, hi))
        shift = scale((-di[1], di[0]), side * gap / 2)
        wall = _Centerline(add(pa, shift), add(pb, shift), gap)
        if stub and not goes_on(wall) and not beside_opening(wall):
            return
        centerlines.append(wall)
        faces_of[i].append(wall)
        faces_of[j].append(wall)
        used[i].append((lo, hi))
        used[j].append(_param_range(segments[j], dj, pa, pb))
        # Absorb lines strictly inside this band over the accepted interval.
        for k, offset in neighbors[i]:
            if k == j or not 0.005 < offset * side < gap - 0.005:
                continue
            c, d = segments[k]
            tk = sorted((dot(sub(c, a), di), dot(sub(d, a), di)))
            olo, ohi = max(lo, tk[0]), min(hi, tk[1])
            if ohi - olo > 0.01:
                used[k].append(_param_range(segments[k], dirs[k], add(a, scale(di, olo)), add(a, scale(di, ohi))))
        # The lines across its ends are no faces, though such a jamb often has another line beside it.
        for end in (wall.a, wall.b):
            for k in grid.near(*end, *end, margin=gap / 2 + 0.01):
                c, d = segments[k]
                if abs(dot(dirs[k], di)) < PARALLEL_SIN and _within(c, wall, 0.01) and _within(d, wall, 0.01):
                    used[k].append((0.0, math.dist(c, d)))

    # Long pairs claim their faces first (widest gap first among them, so cavity walls stay whole), then stubs of the
    # walls found so far; short pairs (piers beside windows) only get lines nobody else took.
    candidates.sort()
    stubs.sort()

    def choose() -> None:
        """Find the walls."""
        centerlines.clear()
        for of_line in (*used, *faces_of):
            of_line.clear()
        at = 0
        for short, neg_gap, _neg_overlap, *pair in [*candidates, (True, 0.0, 0.0)]:
            while at < len(stubs) and (short or stubs[at][0] < neg_gap - 0.005):
                accept(-stubs[at][0], *stubs[at][2:], stub=True)
                at += 1
            if pair:
                accept(-neg_gap, *pair)

    without_wall, before = _Openings([]), []
    choose()
    if left := _Openings(openings).without_wall(centerlines):
        without_wall, before = _Openings(left), list(centerlines)
        choose()

    unpaired = sum(1 for (a, b), u in zip(segments, used, strict=True) if not u and math.dist(a, b) > max_t)
    if unpaired:
        warnings.append(f"{unpaired} wall lines had no parallel partner within {min_t}-{max_t} m and were ignored.")
    return centerlines


class _Openings:
    """The points of doors and windows, to look up those near a wall."""

    def __init__(self, openings: list[list[Point2]]):
        self.openings = openings
        boxes = [bounding_box(points) for points in openings]
        self.grid = SegmentGrid([((x0, y0), (x1, y1)) for x0, y0, x1, y1 in boxes], cell=1.0)

    def near(self, wall: _Centerline) -> list[list[Point2]]:
        """Those that may be in a wall, or beside its ends."""
        margin = wall.thickness / 2 + JAMB_REACH
        return [self.openings[k] for k in self.grid.near(*bounding_box((wall.a, wall.b)), margin=margin)]

    def without_wall(self, walls: list[_Centerline]) -> list[list[Point2]]:
        """Those that no wall goes through, and that don't have a piece of one at each side."""
        ways: dict[int, list[Point2]] = defaultdict(list)  # from an opening to the walls on its line
        for wall in walls:
            d = unit(sub(wall.b, wall.a))
            for points in self.near(wall):
                if not (span := _span_on(wall.a, d, wall.thickness, points)):
                    continue
                lo, hi = span
                middle = (lo + hi) / 2
                if min(hi, wall.length) - max(lo, 0.0) > (hi - lo) / 2:
                    ways[id(points)] += [d, scale(d, -1.0)]
                elif middle < 0.0 and hi >= -JAMB_REACH:
                    ways[id(points)].append(d)
                elif middle > wall.length and lo <= wall.length + JAMB_REACH:
                    ways[id(points)].append(scale(d, -1.0))
        return [points for points in self.openings if all(dot(d, ways[id(points)][0]) > 0 for d in ways[id(points)])]


def _span_on(start: Point2, d: Point2, thickness: float, opening: list[Point2]) -> tuple[float, float] | None:
    """From where to where an opening goes along the line of a wall, or None if it lies beside it or across."""
    offsets = [sub(p, start) for p in opening]
    ts, across = [dot(q, d) for q in offsets], [cross(d, q) for q in offsets]
    inside = [t for t, off in zip(ts, across, strict=True) if abs(off) <= thickness / 2 + 0.02]
    if not inside:
        return None
    lo, hi = min(inside), max(inside)
    # Its sill may stick out of the wall.
    least = max(MIN_OPENING_WIDTH, 0.8 * (max(ts) - min(ts)), max(across) - min(across))
    return (lo, hi) if hi - lo >= least else None


def _closes(end: Point2, d: Point2, thickness: float, shape: Iterable[Point2]) -> bool:
    """Whether a line or a window goes from face to face at the end of a wall."""
    side = scale((-d[1], d[0]), thickness / 2)
    return all(any(math.dist(p, corner) <= 0.05 for p in shape) for corner in (add(end, side), sub(end, side)))


def _goes_on(stub: _Centerline, wall: _Centerline) -> bool:
    """Whether a stub is on the same line as another piece of wall and as thick, at most an opening away."""
    if abs(stub.thickness - wall.thickness) > 0.02:
        return False
    d = unit(sub(wall.b, wall.a))
    ts = [dot(sub(p, wall.a), d) for p in (stub.a, stub.b)]
    return (
        all(abs(cross(d, sub(p, wall.a))) <= 0.02 for p in (stub.a, stub.b))
        and max(ts) >= -MAX_BRIDGE_GAP
        and min(ts) <= wall.length + MAX_BRIDGE_GAP
    )


def _within(p: Point2, wall: _Centerline, margin: float) -> bool:
    """Whether a point lies in a wall, or at most `margin` outside."""
    d = unit(sub(wall.b, wall.a))
    along, across = dot(sub(p, wall.a), d), cross(d, sub(p, wall.a))
    return -margin <= along <= wall.length + margin and abs(across) <= wall.thickness / 2 + margin


def _param_range(segment: tuple[Point2, Point2], direction: Point2, p: Point2, q: Point2) -> tuple[float, float]:
    """Positions of p and q along `direction` from the segment's start, smaller first."""
    start = segment[0]
    return tuple(sorted((dot(sub(p, start), direction), dot(sub(q, start), direction))))  # type: ignore[return-value]


def _longest_free(lo: float, hi: float, taken: list[tuple[float, float]]) -> tuple[float, float]:
    """The longest part of [lo, hi] that none of the intervals takes. They may reach 1 cm into it."""
    if not any(lo < h - 0.01 and hi > l + 0.01 for l, h in taken):
        return lo, hi
    best, at = (lo, lo), lo
    for l, h in sorted([*taken, (hi, hi)]):  # noqa: E741
        if min(l, hi) - at > best[1] - best[0]:
            best = (at, min(l, hi))
        at = max(at, h)
    return best


def _extend_to_corners(centerlines: list[_Centerline]) -> None:
    """Move each wall end to the nearest intersection with another wall's line, if it is close.

    Joins L-corners and T-junctions whose centerlines stop short (typical for double-line drawings).
    """
    if not centerlines:
        return
    # A usable intersection needs the end within 2 x reach (<= 2 x max thickness) of the other wall,
    # and ends already moved by at most one thickness: a 3 x max-thickness margin keeps this exact
    # while skipping far-away walls (all-pairs was ~67M intersections on a 44k-entity drawing).
    max_t = max(c.thickness for c in centerlines)
    margin = 3 * max_t + 0.01
    grid = SegmentGrid([(c.a, c.b) for c in centerlines], cell=max(1.0, margin))
    for wall in centerlines:
        for end, opposite in (("a", "b"), ("b", "a")):
            point, start = getattr(wall, end), getattr(wall, opposite)
            best: tuple[float, Point2] | None = None
            for index in grid.near(point[0], point[1], point[0], point[1], margin=margin):
                other = centerlines[index]
                if other is wall:
                    continue
                if (wall.round or other.round) and min(math.dist(point, other.a), math.dist(point, other.b)) < 0.02:
                    best = None  # a round wall goes on here
                    break
                reach = max(wall.thickness, other.thickness)
                hit = line_intersection(wall.a, wall.b, other.a, other.b)
                if hit is None:
                    continue
                distance = math.dist(point, hit)
                if distance < 1e-6 or distance > reach:
                    continue
                if point_segment_distance(hit, other.a, other.b) > reach:
                    continue
                # Never collapse the wall: the hit must not lie at the opposite end or past it, nor nearer to it.
                if dot(sub(hit, start), unit(sub(point, start))) < max(MIN_STUB, distance - 1e-6):
                    continue
                if best is None or distance < best[0]:
                    best = (distance, hit)
            if best:
                setattr(wall, end, best[1])


def _bridge_gaps(
    centerlines: list[_Centerline], opening_sets: list[list[Point2]], small_gap: float
) -> list[_Centerline]:
    """Merge collinear wall pieces split by an opening, or by a small gap (e.g. at a T-junction)."""
    walls = list(centerlines)
    merged = True
    while merged:
        merged = False
        i = 0
        while i < len(walls):
            j = i + 1
            while j < len(walls):
                joined = _try_bridge(walls[i], walls[j], opening_sets, small_gap)
                if joined:
                    walls[i] = joined
                    del walls[j]
                    merged = True
                else:
                    j += 1
            i += 1
    return walls


def _try_bridge(
    w1: _Centerline, w2: _Centerline, opening_sets: list[list[Point2]], small_gap: float
) -> _Centerline | None:
    """Join two collinear wall pieces of the same thickness into one, or None.

    They join when they overlap, when the gap between them is at most `small_gap`, or when doors and windows fill
    most of it (up to MAX_BRIDGE_GAP). The open leaf of a door around the corner may reach into a wide opening, which
    stays open.
    """
    if abs(w1.thickness - w2.thickness) > 0.02:
        return None
    d1 = unit(sub(w1.b, w1.a))
    if abs(cross(d1, unit(sub(w2.b, w2.a)))) > PARALLEL_SIN:
        return None
    tol = max(0.02, w1.thickness / 4)
    if abs(cross(d1, sub(w2.a, w1.a))) > tol or abs(cross(d1, sub(w2.b, w1.a))) > tol:
        return None
    t2 = sorted((dot(sub(w2.a, w1.a), d1), dot(sub(w2.b, w1.a), d1)))
    l1 = w1.length

    def joined() -> _Centerline:
        """One center line covering both pieces."""
        lo, hi = min(0.0, t2[0]), max(l1, t2[1])
        return _Centerline(add(w1.a, scale(d1, lo)), add(w1.a, scale(d1, hi)), w1.thickness)

    if t2[0] >= l1 - 0.01:
        gap_lo, gap_hi = l1, t2[0]
    elif t2[1] <= 0.01:
        gap_lo, gap_hi = t2[1], 0.0
    else:
        # Overlapping collinear pieces are one wall. Kept apart, a door is cut into only one of them and the
        # other still fills the doorway: e.g. threshold lines across each doorway pair into short wall pieces,
        # and the chains bridging grows from them end up overlapping, sealing every door along the wall.
        return joined()
    gap = gap_hi - gap_lo

    if gap <= small_gap + 0.01:
        return joined()
    if gap > MAX_BRIDGE_GAP:
        return None
    reach = max(w1.thickness, 0.3)
    spans = []
    for points in opening_sets:
        ts = [dot(sub(p, w1.a), d1) for p in points if abs(cross(d1, sub(p, w1.a))) <= reach]
        if ts and max(ts) > gap_lo and min(ts) < gap_hi:
            spans.append((max(min(ts), gap_lo), min(max(ts), gap_hi)))
    filled, at = 0.0, gap_lo
    for lo, hi in sorted(spans):
        filled += max(0.0, hi - max(lo, at))
        at = max(at, hi)
    return joined() if filled >= gap / 2 else None


def _snap_endpoints(centerlines: list[_Centerline]) -> None:
    """Merge wall ends closer than SNAP_TOLERANCE into their mean point, in place."""
    refs = [(c, end) for c in centerlines for end in ("a", "b")]
    clusters: list[list[tuple[_Centerline, str]]] = []
    for ref in refs:
        point = getattr(*ref)
        for cluster in clusters:
            if math.dist(point, getattr(*cluster[0])) <= SNAP_TOLERANCE:
                cluster.append(ref)
                break
        else:
            clusters.append([ref])
    for cluster in clusters:
        if len(cluster) > 1:
            xs, ys = zip(*(getattr(*ref) for ref in cluster), strict=True)
            mean = (sum(xs) / len(xs), sum(ys) / len(ys))
            for c, end in cluster:
                setattr(c, end, mean)


# --- Openings and rooms ------------------------------------------------------------------


def _place_openings(
    walls: list[Wall],
    opening_sets: list[tuple[str, list[Point2]]],
    options: ParseOptions,
    settings: Settings,
    warnings: list[str],
) -> None:
    """Cut each door and window entity into the wall it sits on, as an Opening with a fresh ID.

    Entities on no wall, or narrower than MIN_OPENING_WIDTH, are skipped with a warning.
    """
    spans: dict[str, list[tuple[str, float, float]]] = {w.id: [] for w in walls}
    skipped = 0
    for kind, points in opening_sets:
        host = _host_wall(points, walls)
        if host is None:
            skipped += 1
            continue
        ts = [project_param(p, host.start, host.end) for p in points]
        lo, hi = max(0.0, min(ts)), min(host.length, max(ts))
        if hi - lo < MIN_OPENING_WIDTH:
            skipped += 1
            continue
        spans[host.id].append((kind, lo, hi))
    if skipped:
        warnings.append(f"{skipped} window/door entities were not on any wall (or too narrow) and were skipped.")

    counters = {"window": 0, "door": 0}
    window_h = options.window_height or settings.default_window_height
    sill = options.window_sill_height if options.window_sill_height is not None else settings.default_window_sill_height
    door_h = options.door_height or settings.default_door_height
    for wall in walls:
        for kind, lo, hi in _merge_spans(spans[wall.id], wall.id, warnings):
            counters[kind] += 1
            max_top = wall.height - MIN_HEADER
            if kind == "window":
                height, sill_h = min(window_h, max(max_top - sill, 0.3)), min(sill, max_top - 0.3)
            else:
                height, sill_h = min(door_h, max_top), 0.0
            wall.openings.append(
                Opening(
                    id=f"{kind}_{counters[kind]}",
                    type=kind,
                    offset=round(lo, 4),
                    width=round(hi - lo, 4),
                    height=round(height, 4),
                    sill_height=round(sill_h, 4),
                )
            )


MIN_PASSAGE = 0.6  # m: nobody walks through a narrower one


def _passages(
    lintels: list[tuple[Point2, Point2]], openings: list[list[Point2]], options: ParseOptions
) -> list[list[Point2]]:
    """Doorways without a door: some drawings show the wall above every opening with two lines on a layer of their own,
    and here nothing else is drawn between them. Each as the corners of the doorway."""
    pairs: list[_Centerline] = []
    grid = SegmentGrid(lintels, cell=1.0)
    for k, (a, b) in enumerate(lintels):
        d, length = unit(sub(b, a)), math.dist(a, b)
        for j in grid.near(*bounding_box((a, b)), margin=options.max_wall_thickness):
            off = [cross(d, sub(p, a)) for p in lintels[j]]
            lo, hi = sorted(dot(sub(p, a), d) for p in lintels[j])
            gap = abs(sum(off)) / 2
            if (
                j > k
                and abs(off[0] - off[1]) < 0.02
                and options.min_wall_thickness <= gap <= options.max_wall_thickness
                and min(length, hi) - max(0.0, lo) >= max(MIN_PASSAGE, 0.9 * max(length, hi - lo))
            ):
                shift = scale((-d[1], d[0]), sum(off) / 4)
                pairs.append(_Centerline(add(a, shift), add(b, shift), gap))

    boxes = [bounding_box(points) for points in openings]
    drawn = SegmentGrid([((x0, y0), (x1, y1)) for x0, y0, x1, y1 in boxes], cell=1.0)

    def filled(pair: _Centerline) -> bool:
        """Whether a door or window is drawn in it."""
        d, reach = unit(sub(pair.b, pair.a)), pair.thickness / 2 + 0.1
        for j in drawn.near(*bounding_box((pair.a, pair.b)), margin=reach):
            ts = [dot(q, d) for p in openings[j] if abs(cross(d, q := sub(p, pair.a))) <= reach]
            if ts and min(max(ts), pair.length) - max(min(ts), 0.0) >= pair.length / 2:
                return True
        return False

    empty = [pair for pair in pairs if not filled(pair)]
    if 2 * len(empty) > len(pairs):  # "PROY" may stand for the walls that are to be built as well
        return []
    corners = []
    for pair in empty:
        d = unit(sub(pair.b, pair.a))
        side = scale((-d[1], d[0]), pair.thickness / 2)
        corners.append([add(pair.a, side), sub(pair.a, side), add(pair.b, side), sub(pair.b, side)])
    return corners


DOOR_RADIUS = (0.45, 1.3)  # m: swing arcs of real doors (smaller arcs are handles, bigger ones not doors)


class _Swing(NamedTuple):
    """The swing of a door, from its arc. Unless the leaf is drawn, too, `closed` and `leaf` may be swapped."""

    hinge: Point2
    closed: Point2  # the latch side of the closed door, on the wall's line through the hinge
    leaf: Point2  # the end of the open leaf
    leaf_drawn: bool = False


def _straight_lines(entity: DXFGraphic, to_plan) -> list[tuple[Point2, Point2]]:
    """The straight lines that a door or window is drawn with, in plan coordinates."""
    parts = [part for part in recursive_decompose([entity]) if part.dxftype() in LINEAR_TYPES]
    lines = [(to_plan(a), to_plan(b)) for part in parts for a, b in _outline(part)[0]]
    return [(a, b) for a, b in lines if math.dist(a, b) > 0.01]


def _swing_arcs(entity: DXFGraphic, to_plan, leaves: "_Lines") -> list[_Swing]:
    """Every door-sized arc in a door block, in plan coordinates. If the arc isn't in a block, its leaf is one of the
    loose lines on the layers for doors."""
    parts: list[DXFGraphic] = []
    for part in recursive_decompose([entity]):
        in_polyline = part.dxftype() in ("LWPOLYLINE", "POLYLINE") and part.has_arc
        parts.extend(part.virtual_entities() if in_polyline else [part])
    lines = [(to_plan(a), to_plan(b)) for e in parts if e.dxftype() in LINEAR_TYPES for a, b in _outline(e)[0]]
    out = []
    for part in parts:
        if part.dxftype() not in ("ARC", "ELLIPSE"):  # an ellipse in a block that is stretched to the door's width
            continue
        try:
            # In a mirrored block, an arc counts x the other way.
            hinge = part.ocs().to_wcs(part.dxf.center) if part.dxftype() == "ARC" else part.dxf.center
            center, a, b = (to_plan((v.x, v.y)) for v in (hinge, part.start_point, part.end_point))
        except Exception:  # noqa: BLE001 - odd arcs (non-planar, broken) just give no hint
            continue
        if all(DOOR_RADIUS[0] <= math.dist(center, end) <= DOOR_RADIUS[1] for end in (a, b)) and math.dist(a, b) > 0.2:
            if entity.dxftype() != "INSERT":
                lines = [leaves.lines[k] for k in leaves.grid.near(*bounding_box((center, a, b)), margin=0.1)]
            along = [_has_line(center, end, lines) for end in (a, b)]
            out.append(_Swing(center, *((b, a) if along[0] else (a, b)), leaf_drawn=along[0] != along[1]))
    return out


def _has_line(a: Point2, b: Point2, lines: list[tuple[Point2, Point2]]) -> bool:
    """Whether a line is drawn from a to b, or one beside it: the open leaf of a door is about 4 cm thick."""
    d, length = unit(sub(b, a)), math.dist(a, b)
    for c, e in lines:
        if all(abs(cross(d, sub(p, a))) <= 0.08 for p in (c, e)):
            t0, t1 = sorted(dot(sub(p, a), d) for p in (c, e))
            if min(length, t1) - max(0.0, t0) > 0.7 * length:
                return True
    return False


def _parts_of_doors(
    openings: list[tuple[str, DXFGraphic]],
    outlines: list[list[Point2]],
    swings: list[list[_Swing]],
) -> set[int]:
    """Which of the loose lines on door layers belong to a door whose swing arc is there, too: its open leaf, its frame.

    Beside a corner, an open leaf lies along the next wall, and would be another door there.
    """
    arcs = [
        (hinge, sub(a, hinge), sub(b, hinge))
        for (_, entity), found in zip(openings, swings, strict=True)
        if entity.dxftype() != "INSERT"
        for hinge, a, b, _ in found
        if abs(cross(unit(sub(a, hinge)), unit(sub(b, hinge)))) > 0.3
    ]
    boxes = [
        [f(q[n] for q in (o, add(o, a), add(o, b), add(o, add(a, b)))) for f in (min, max) for n in (0, 1)]
        for o, a, b in arcs
    ]
    grid = SegmentGrid([((x0, y0), (x1, y1)) for x0, y0, x1, y1 in boxes], cell=1.0)

    def within(p: Point2, hinge: Point2, a: Point2, b: Point2) -> bool:
        """Whether p lies in the square between the closed door and its open leaf, give or take its frame."""
        q, size = sub(p, hinge), cross(a, b)
        return all(-0.15 <= share <= 1.15 for share in (cross(q, b) / size, cross(a, q) / size))

    parts = set()
    for k, ((kind, entity), points) in enumerate(zip(openings, outlines, strict=True)):
        if kind != "door" or swings[k] or entity.dxftype() == "INSERT" or not points:
            continue
        if any(all(within(p, *arcs[n]) for p in points) for n in grid.near(*bounding_box(points), margin=0.2)):
            parts.add(k)
    return parts


MEETING = 0.1  # m: between the two leaves of a double door, when they are closed


def _other_halves(swings: list[list[_Swing]], walls: list[tuple[Point2, Point2]]) -> dict[int, int]:
    """Which openings are the other half of a double door that is drawn as two doors, and of which opening. The leaves
    meet when they are closed, open to the same side, and no wall ends between them."""
    halves = [(k, *swing[:3]) for k, found in enumerate(swings) if len(found) == 1 for swing in _as_drawn(found[0])]
    latches = SegmentGrid([(closed, closed) for _, _, closed, _ in halves], cell=1.0)
    lines = SegmentGrid(walls, cell=1.0)
    others: dict[int, int] = {}
    for n, (of, hinge, closed, leaf) in enumerate(halves):
        d, width = unit(sub(closed, hinge)), math.dist(closed, hinge)
        near = [walls[w] for w in lines.near(*closed, *closed, margin=MEETING)]
        across = [line for line in near if abs(cross(d, unit(sub(line[1], line[0])))) > 0.3]
        if any(point_segment_distance(closed, *line) <= MEETING for line in across):
            continue
        for k, *other in (halves[m] for m in latches.near(*closed, *closed, margin=MEETING) if m > n):
            # how far on along the door from where the first leaf ends, and how far beside it
            (hinge_on, hinge_off), (latch_on, latch_off), (_, leaf_off) = (
                (dot(d, sub(p, closed)), cross(d, sub(p, closed))) for p in other
            )
            if (
                k != of
                and not {k, of} & {*others, *others.values()}
                and abs(latch_on) <= MEETING
                and max(abs(latch_off), abs(hinge_off)) <= 0.05
                and width / 2 <= hinge_on - latch_on <= width * 2
                and cross(d, sub(leaf, hinge)) * leaf_off > 0
            ):
                others[k] = of
    return others


def _as_drawn(swing: _Swing) -> list[_Swing]:
    """A swing in each way that it can be meant: `closed` and `leaf` may be swapped if the leaf isn't drawn. None, if
    nothing tells: the arc is a quarter circle then, and may as well belong to a door in the next wall."""
    hinge, closed, leaf, leaf_drawn = swing
    if leaf_drawn:
        return [swing]
    ajar = dot(unit(sub(closed, hinge)), unit(sub(leaf, hinge))) > 0.3
    return [swing, _Swing(hinge, leaf, closed)] if ajar else []


class _Lines:
    """The lines that the walls were made of, to see whether a wall was drawn without a gap somewhere."""

    def __init__(self, lines: list[tuple[Point2, Point2]] = ()):
        self.lines = lines
        self.grid = SegmentGrid(lines, cell=1.0)

    def close(self, wall: Wall, p: Point2, q: Point2) -> bool:
        """Whether both faces of a wall (or its one line) go through from p to q beside or in it."""
        d = unit(sub(wall.end, wall.start))
        (lo, hi), half = sorted(dot(sub(e, wall.start), d) for e in (p, q)), wall.thickness / 2
        near = self.grid.near(*bounding_box(add(wall.start, scale(d, t)) for t in (lo, hi)), margin=half + 0.05)
        drawn = dict.fromkeys((-half, 0.0, half), 0.0)
        for c, e in (self.lines[k] for k in near):
            offsets = [cross(d, sub(x, wall.start)) for x in (c, e)]
            t0, t1 = sorted(dot(sub(x, wall.start), d) for x in (c, e))
            for face in drawn:
                if all(abs(offset - face) <= 0.03 for offset in offsets):
                    drawn[face] += max(0.0, min(hi, t1) - max(lo, t0))
        most = 0.7 * (hi - lo)
        return drawn[0.0] > most or (drawn[-half] > most and drawn[half] > most)


def _doorways(swings: list[list[_Swing]]) -> list[tuple[Point2, Point2]]:
    """Where the closed doors are, each from the hinge to the latch: twice, if the arc alone doesn't tell which way."""
    return [
        (swing.hinge, end)
        for found in swings
        for swing in found
        for end in (swing.closed, swing.leaf)[: 1 if swing.leaf_drawn else 2]
    ]


def _door_line(swings: list[_Swing], walls: list[Wall], lines: _Lines | None = None) -> list[Point2] | None:
    """The door's jamb-to-jamb points on the wall line it sits in, from its swing arcs: the hinge and the
    arc end that lie on one wall's line (a double door's two leaves share the line).
    A door block's leaf and arc make a square outline that touches walls on two sides, so hosting by the
    outline alone hung doors on the wrong wall. None when the block has no usable arc.

    Beside a corner, the open leaf lies along the next wall, and both ends of the arc are on a wall's line. The door's
    wall has a gap there, then, or ends beside the door's frame, and the other one doesn't."""
    best: tuple[tuple[bool, float, bool, float], Wall] | None = None
    for hinge, closed, leaf, leaf_drawn in swings:
        for end in (closed, leaf):
            for wall in walls:
                if wall.length <= 0:
                    continue
                d = unit(sub(wall.end, wall.start))
                reach = max(wall.thickness, 0.3)
                offsets = [abs(cross(d, sub(p, wall.start))) for p in (hinge, end)]
                if max(offsets) > reach:
                    continue
                ts = [dot(sub(p, wall.start), d) for p in (hinge, end)]
                beyond = max(0.0, min(ts) - wall.length, -max(ts))  # how far the door lies past the wall's ends
                if beyond > MAX_BRIDGE_GAP:
                    continue
                gap = beyond == 0 and lines is not None and not lines.close(wall, hinge, end)
                if 0 < beyond <= FRAME:  # the wall ends at one side of the door, and the next one is at the other
                    _, far = max((max(t - wall.length, -t), p) for t, p in zip(ts, (hinge, end), strict=True))
                    gap = _wall_across(far, d, walls) is not None
                outside = sum(max(0.0, offset - wall.thickness / 2) for offset in offsets)
                score = (not gap, round(beyond + outside, 2), leaf_drawn and end is leaf, sum(offsets))
                if best is None or score < best[0]:
                    best = (score, wall)
    if best is None:
        return None
    wall = best[1]
    d = unit(sub(wall.end, wall.start))
    reach = max(wall.thickness, 0.3)
    points = [p for swing in swings for p in swing[:3] if abs(cross(d, sub(p, wall.start))) <= reach]
    return points if len(points) >= 2 else None


FRAME = 0.12  # m: between the end of a swing arc and the wall that the door's frame is fixed to


def _between_walls(door: list[_Swing], doors: list[list[_Swing]], walls: list[Wall], lines: _Lines) -> Wall | None:
    """A thin wall for a door that fills a hallway or a closet from side to side, with no wall drawn beside it.

    Its open leaf lies along the wall on one side, and the door would become a hole in that. A double door may be two of
    the drawing's `doors`.
    """
    for hinge, closed, leaf, leaf_drawn in door:
        for end, other in ((closed, leaf), (leaf, closed))[: 1 if leaf_drawn else 2]:
            d = unit(sub(end, hinge))
            arcs = [arc[:3] for found in doors for arc in found if any(math.dist(end, p) <= 0.1 for p in arc[1:3])]
            on_line = [p for arc in arcs for p in arc if abs(cross(d, sub(p, hinge))) <= 0.05]
            last = max(on_line, key=lambda p: dot(sub(p, hinge), d))  # noqa: B023
            sides = [_wall_across(p, d, walls) for p in (hinge, last)]
            if None in sides or sides[0] is sides[1] or not lines.close(sides[0], hinge, other):
                continue
            corners = [line_intersection(hinge, end, side.start, side.end) for side in sides]
            if None in corners or _wall_along(*corners, walls):
                continue
            thickness = min(*(side.thickness for side in sides), 0.1)
            return Wall(id="", start=_r(corners[0]), end=_r(corners[1]), thickness=thickness, height=sides[0].height)
    return None


def _wall_across(p: Point2, d: Point2, walls: list[Wall]) -> Wall | None:
    """The wall that something going in direction d is fixed to at p."""
    near = [
        (distance, k)
        for k, wall in enumerate(walls)
        if wall.length > 0
        and abs(dot(d, unit(sub(wall.end, wall.start)))) < 0.5
        and (distance := point_segment_distance(p, wall.start, wall.end) - wall.thickness / 2) <= FRAME
    ]
    return walls[min(near)[1]] if near else None


def _wall_along(a: Point2, b: Point2, walls: list[Wall]) -> bool:
    """Whether a wall goes on from a or b, or fills the way between them."""
    d, length = unit(sub(b, a)), math.dist(a, b)
    for wall in walls:
        ends = [sub(p, a) for p in (wall.start, wall.end)]
        if wall.length > 0 and all(abs(cross(d, p)) <= max(wall.thickness, 0.3) for p in ends):
            ts = sorted(dot(p, d) for p in ends)
            if ts[0] < length + JAMB_REACH and ts[1] > -JAMB_REACH:
                return True
    return False


JAMB_REACH = 0.45  # m: an extended wall end this close to another wall has reached the far jamb
COVERED_SHARE = 0.6  # of the opening's extent along its host: less means it hangs off the host's end


def _covered(points: list[Point2], walls: list[Wall]) -> bool:
    """Does the opening sit on a wall (rather than hang off a wall's end into a gap)?"""
    host = _host_wall(points, walls)
    if host is None:
        return False
    ts = [project_param(p, host.start, host.end) for p in points]
    span = min(host.length, max(ts)) - max(0.0, min(ts))
    return span >= MIN_OPENING_WIDTH and span >= COVERED_SHARE * (max(ts) - min(ts))


def _extend_into_openings(walls: list[Wall], opening_sets: list[tuple[str, list[Point2]]]) -> int:
    """A window or door often fills the gap between a wall's end and the next wall (glazing between a
    facade's piers, a doorway beside a corner) with no wall piece drawn beyond it, so gap bridging, which
    needs a piece on both sides, cannot close it: the opening is dropped and the wall shows a hole.
    Extend the wall through such an opening when its new end meets another wall (the far jamb) and the
    way there crosses no wall. Returns how many walls were extended."""
    extended = 0
    for _kind, points in opening_sets:
        if _covered(points, walls):
            continue
        best: tuple[tuple[int, float], Wall, bool, Point2] | None = None
        for wall in walls:
            length = wall.length
            if length <= 0:
                continue
            d = unit(sub(wall.end, wall.start))
            reach = max(wall.thickness, 0.3)
            near = [dot(sub(p, wall.start), d) for p in points if abs(cross(d, sub(p, wall.start))) <= reach]
            if len(near) < 2 or max(near) - min(near) < MIN_OPENING_WIDTH:
                continue
            lo, hi = min(near), max(near)
            for at_end in (True, False):
                stretch = hi - length if at_end else -lo
                touches = lo <= length + JAMB_REACH if at_end else hi >= -JAMB_REACH
                if not (0.1 < stretch <= MAX_BRIDGE_GAP and touches):
                    continue
                old = wall.end if at_end else wall.start
                new = add(wall.start, scale(d, hi if at_end else lo))
                outward = d if at_end else scale(d, -1.0)
                path = (add(old, scale(outward, 0.05)), add(new, scale(outward, -0.05)))
                others = [o for o in walls if o is not wall]
                met = [o for o in others if point_segment_distance(new, o.start, o.end) <= o.thickness / 2 + JAMB_REACH]
                blocked = any(segments_intersect(*path, o.start, o.end) for o in others)
                if met and not blocked:
                    score = (-len(near), stretch)
                    if best is None or score < best[0]:
                        best = (score, wall, at_end, _up_to(new, outward, met))
        if best:
            _, wall, at_end, new = best
            if at_end:
                wall.end = _r(new)
            else:
                wall.start = _r(new)
            extended += 1
    return extended


def _up_to(end: Point2, d: Point2, walls: list[Wall]) -> Point2:
    """Where a wall that goes in direction d ends, which has a door up to `end`: there, or at the middle of the next
    wall if there is still a bit of space, as for the door's frame."""
    for wall in walls:
        middle = line_intersection(end, add(end, d), wall.start, wall.end)
        if middle and 0.01 < dot(sub(middle, end), d) - wall.thickness / 2 <= JAMB_REACH:
            if point_segment_distance(middle, wall.start, wall.end) <= 0.01:
                return middle
    return end


def _host_wall(points: list[Point2], walls: list[Wall]) -> Wall | None:
    """The wall an opening sits in: one that all its points are in, or else the one most of them are near, then the
    closest on average.

    A window's end, drawn as a loose line across a thick wall, can be closer to the middle of a thin wall beside it.
    """
    best: tuple[tuple[bool, int, float], Wall] | None = None
    for wall in walls:
        reach = max(wall.thickness, 0.3)
        distances = [point_segment_distance(p, wall.start, wall.end) for p in points]
        near = sum(d <= reach for d in distances)
        if near == 0:
            continue
        inside = max(distances) <= wall.thickness / 2 + 0.02
        score = (inside, near, -sum(distances) / len(distances))
        if best is None or score > best[0]:
            best = (score, wall)
    return best[1] if best else None


def _merge_spans(
    spans: list[tuple[str, float, float]], wall_id: str, warnings: list[str]
) -> list[tuple[str, float, float]]:
    """The openings of one wall without overlaps, in their order. What overlaps and is of one kind becomes one.

    Where a door and a window overlap, the door stays as it is and the window ends beside it. In a glass front, the
    window goes on behind the door.
    """
    joined: dict[str, list[tuple[float, float]]] = {"door": [], "window": []}
    for kind, lo, hi in sorted(spans, key=lambda s: s[1]):
        so_far = joined[kind]
        if so_far and lo < so_far[-1][1] - 1e-4:
            so_far[-1] = (so_far[-1][0], max(so_far[-1][1], hi))
        else:
            so_far.append((lo, hi))
    merged = [("door", lo, hi) for lo, hi in joined["door"]]
    for lo, hi in joined["window"]:
        ends = [lo, *(t for door in joined["door"] if door[0] < hi and lo < door[1] for t in door), hi]
        free = [(a, b) for a, b in zip(ends[::2], ends[1::2], strict=True) if b - a >= MIN_OPENING_WIDTH]
        if not free:
            warnings.append(f"A window on {wall_id} is where a door is; kept the door.")
        merged += [("window", a, b) for a, b in free]
    return sorted(merged, key=lambda s: s[1])


def _building_box(walls: list[Wall], margin: float = 1.0):
    """A test "is this point within `margin` of the walls' bounding box?" (always true without walls)."""
    xs = [p[0] for w in walls for p in (w.start, w.end)]
    ys = [p[1] for w in walls for p in (w.start, w.end)]
    if not xs:
        return lambda _p: True
    x0, x1, y0, y1 = min(xs) - margin, max(xs) + margin, min(ys) - margin, max(ys) + margin
    return lambda p: x0 <= p[0] <= x1 and y0 <= p[1] <= y1


def _build_rooms(collected: _Collected, to_plan, inside, walls: list[Wall]) -> tuple[list[Room], int]:
    """Rooms inside the building, plus the number of outlines/labels dropped for lying outside it."""

    def free(p: Point2) -> bool:
        """Whether a place is in the building and not in one of its walls."""
        return inside(p) and all(point_segment_distance(p, w.start, w.end) > w.thickness / 2 for w in walls)

    def apart(p: Point2, q: Point2) -> bool:
        """Whether a wall is between two texts."""
        return any(segments_intersect(to_plan(p), to_plan(q), w.start, w.end) for w in walls)

    shapes = [[_r(to_plan(p)) for p in polyline_points(e)] for e in collected.room_shapes if is_closed_shape(e)]
    shapes = [s[:-1] if len(s) > 3 and s[0] == s[-1] else s for s in shapes]
    shapes = [s for s in shapes if len(s) >= 3]
    dropped = sum(not inside(polygon_centroid(s)) for s in shapes)
    shapes = [s for s in shapes if inside(polygon_centroid(s))]

    # (name, position, priority): room-layer text 0, room-like words 1, any other name-like text 2
    named: list[tuple[str, Point2, int]] = []
    for label in labels(collected.texts, apart):
        priority = 0 if label.about_a_room else 1 if names_a_room(label.name) else 2
        places = [to_plan(p) for p in (label.middle, label.start)]
        found = next((p for p in places if inside(p)), None)
        if found and priority <= 1:  # a long name may reach into the next room, or start there
            found = next((p for p in places if free(p)), found)
        if found:
            named.append((label.name, found, priority))

    rooms: list[Room] = []
    unused = named
    for polygon in shapes:
        label = min((lab for lab in unused if point_in_polygon(lab[1], polygon)), key=lambda lab: lab[2], default=None)
        if label:
            unused.remove(label)
        rooms.append(
            Room(
                id=f"room_{len(rooms) + 1}",
                name=label[0] if label else f"Room {len(rooms) + 1}",
                polygon=polygon,
                label_position=_r(label[1]) if label else _r(polygon_centroid(polygon)),
            )
        )
    # Text-only rooms (no outlines in the drawing): keep labels that look like room names.
    for text, position, priority in unused:
        if priority <= 1:
            rooms.append(Room(id=f"room_{len(rooms) + 1}", name=text, label_position=_r(position)))
    return rooms, dropped


def _r(p: Point2) -> Point2:
    """Point rounded to 0.1 mm, with -0.0 turned into 0.0 for stable output."""
    return (round(p[0], 4) + 0.0, round(p[1], 4) + 0.0)

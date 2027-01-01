"""Objects in a drawing that aren't lines, as the lines that one sees (ARCHITECTURE.md §4.4).

Many offices draw walls, and some their windows, with multilines: AutoCAD's way to draw both faces of a wall in one go.
Programs that know what a wall is, such as AutoCAD Architecture, save objects of their own together with the lines that
others are to show for them. And in some drawings a wall is only a filled area.
"""

import math
from collections.abc import Iterator
from contextlib import suppress
from itertools import pairwise

from ezdxf.document import Drawing
from ezdxf.entities import ACADProxyEntity, DXFGraphic, MLine
from ezdxf.entities.dxfentity import DXFTagStorage
from ezdxf.math import Vec3
from ezdxf.path import Command, from_hatch
from ezdxf.proxygraphic import ProxyGraphicError

from app.schemas.building import Point2
from app.services.geometry import add, scale, sub, unit

SHORTEST = 1e-6  # in drawing units: what is shorter is no line
OF_OTHER_PROGRAMS = DXFTagStorage | ACADProxyEntity  # objects that only the program that made them can read


def with_plain_lines(doc: Drawing) -> Drawing:
    """Put plain lines in the place of such objects, on their layers. Those that nothing is known of stay."""
    for layout in [doc.modelspace(), *(block for block in doc.blocks if not block.is_any_layout)]:
        for entity in [e for e in layout if isinstance(e, MLine | OF_OTHER_PROGRAMS)]:
            if isinstance(entity, MLine):
                for a, b in multiline(entity):
                    layout.add_line(a, b, dxfattribs={"layer": entity.dxf.get("layer", "0")})
            elif parts := _shown(entity):
                for part in parts:
                    layout.add_entity(part)
            else:
                continue
            entity.destroy()
        layout.purge()
    return doc


def multiline(entity: MLine) -> Iterator[tuple[Point2, Point2]]:
    """The lines of a multiline. Where a door or window is, there often is a gap in them, made with "cut all"."""
    corners = [(_xy(v.location), _xy(v.miter_direction), v.line_params) for v in entity.vertices]
    if len(corners) < 2 or len({len(params) for *_, params in corners}) > 1:
        return
    ends = corners[1:] + corners[:1] if entity.is_closed else corners[1:]
    for (at, across, params), (to, across_there, params_there) in zip(corners, ends, strict=False):
        for own, there in zip(params, params_there, strict=True):
            # How far the line is from the corner, and then where along the line it begins, stops, goes on...
            a, b = (
                add(p, scale(d, offsets[0] if offsets else 0.0))
                for p, d, offsets in ((at, across, own), (to, across_there, there))
            )
            length = math.dist(a, b)
            if length <= SHORTEST:
                continue
            d = unit(sub(b, a))
            stops = [*(own[1:] or (0.0,)), length]
            for start, stop in zip(stops[::2], stops[1::2], strict=False):
                if min(stop, length) - start > SHORTEST:
                    yield add(a, scale(d, start)), add(a, scale(d, min(stop, length)))
    if not entity.is_closed and (style := entity.style):
        flags = style.dxf.flags
        for corner, drawn in ((corners[0], style.START_SQUARE), (corners[-1], style.END_SQUARE)):
            offsets = [params[0] for params in corner[2] if params]
            if flags & drawn and offsets and max(offsets) - min(offsets) > SHORTEST:
                yield tuple(add(corner[0], scale(corner[1], offset)) for offset in (min(offsets), max(offsets)))


def _shown(entity: DXFTagStorage | ACADProxyEntity) -> list[DXFGraphic]:
    """What an object of another program looks like. Many have no lines saved with them, some have broken ones."""
    layer = entity.graphic_properties().get("layer", "0")
    parts = []
    with suppress(ProxyGraphicError):
        for part in entity.virtual_entities():
            if part.dxf.get("layer", "0") == "0":
                part.dxf.layer = layer
            parts.append(part)
    return parts


def _xy(v) -> Point2:
    return v.x, v.y


def around_area(entity: DXFGraphic) -> tuple[list[tuple[Point2, Point2]], list[list[Point2]]]:
    """The straight lines around a filled area, and points along each of its curves."""
    if entity.dxftype() in ("SOLID", "TRACE"):
        return list(pairwise(_xy(v) for v in entity.wcs_vertices(close=True))), []
    straight, curves = [], []
    for path in from_hatch(entity):
        at = path.start
        for command in path.commands():
            if command.type == Command.LINE_TO:
                straight.append((_xy(at), _xy(command.end)))
            elif command.type != Command.MOVE_TO:
                inner = (command.ctrl1, command.ctrl2) if command.type == Command.CURVE4_TO else (command.ctrl,)
                curves.append([_xy(p) for p in _bezier([at, *inner, command.end])])
            at = command.end
        if not path.is_closed:
            straight.append((_xy(at), _xy(path.start)))
    return [(a, b) for a, b in straight if math.dist(a, b) > SHORTEST], curves


def _bezier(points: list[Vec3], steps: int = 8) -> list[Vec3]:
    """Points along the curve that begins at the first point, ends at the last one and is drawn to those between."""
    out = []
    for k in range(steps + 1):
        left = points
        while len(left) > 1:
            left = [a.lerp(b, k / steps) for a, b in pairwise(left)]
        out.append(left[0])
    return out

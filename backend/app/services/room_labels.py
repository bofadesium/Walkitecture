"""The names of rooms as they are written on a drawing (ARCHITECTURE.md §4.4): in texts of one or several lines, and in
the tags of American plans. What makes a word a room's name is in room_names.py.
"""

import re
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from typing import NamedTuple

import numpy as np
from ezdxf.disassemble import recursive_decompose
from ezdxf.entities import DXFGraphic
from ezdxf.math import Vec3

from app.schemas.building import Point2
from app.services.classify import TEXT_TYPES
from app.services.room_names import ROOM_WORDS

LONGEST_NAME = 6  # words: more is a note ("PROVIDE A 2 HOUR WALL AROUND THE GARAGE"), except on a room layer
MOST_LINES = 3  # of a name: more texts under each other are a list
MOST_SPACING = 2.2  # from one line of a name to the next, compared with the height of the text
LETTER = 0.8  # how wide a letter is in most CAD fonts, compared with the height of the text
NOT_A_NAME = re.compile(
    # Written below a room's name: its area, its size, the height of its ceiling.
    r"^\s*(sup\.?|s\.?u\.?|area|superficie|per[íi]met\w*)\b|^([\W\d_]|c?m|ft|in|x)*$|"
    r"(?<![a-z])(sq\.?\s*(ft|feet|m)|square\s+(feet|meters)|s\.\s*f)\b|\bclg\b|\bceiling\b|"
    # Written on stairs, ramps and holes in the floor.
    r"^\W*(ramp\W+)?(up|dn|down)\b|^\W*(open(ing)?\W+)?(to\W+)?(above|below)\W*$|^\W*open\W*$|"
    # The title of the plan.
    r"\bfloor\W*(plans?\W*)?$|\brevis(ed|ions?)\b|\b(drawn|checked)\W+by\b|^\W*(scale|date|sheet)\W*(\d|no\b|$)",
    re.IGNORECASE,
)
ONE_DIGIT = re.compile(r"\W*[1-9]\W*")  # "BEDROOM" and below it "2": a part of the name, unlike a room's number ("101")
ROOM_NUMBER = re.compile(r"[A-Z]{0,3}-?\d{1,4}(-?[A-Z])?", re.IGNORECASE)  # "101", "151L", "H-1009"
# Where a name goes on in the next line: "CUARTO DE", "LIVING &", "/ DINING"
LINKS = r"de|del|la|da|di|do|dos|du|des|of|and|with|y|e|et|a|[àá]|para|per|pour|f[üu]r|und|con|com|en"
GOES_ON = (
    re.compile(rf"\b({LINKS})\W*$|[-/&+,]\s*$", re.IGNORECASE),
    re.compile(rf"^\W*({LINKS})\b|^\s*[-/&+]", re.IGNORECASE),
)
# Tags of the attributes in a room tag, the best place for the room's name first.
NAME_ATTRIBUTES = tuple(
    re.compile(p, re.IGNORECASE)
    for p in (r"name|nombre|nome?\b", r"room|space|estancia|local|stanza|ambiente|pi[èe]ce|raum")
)
NUMBER_ATTRIBUTE = re.compile(r"num|no\b|nr\b|#|^room$|^rm$", re.IGNORECASE)
ROOM_TAG = re.compile(r"room|(?<![a-z])rm|space|(?<![a-z])area|estancia", re.IGNORECASE)


@dataclass(frozen=True)
class Label:
    """A name on a drawing, in the drawing's coordinates."""

    name: str
    about_a_room: bool  # it is on a layer for rooms, or in a room's tag
    middle: Point2  # about: how wide the letters are depends on the font
    start: Point2  # where the text was put in, which is mostly its lower left end
    only_a_number: bool = False  # "Room 101", for a room that has no other name


def names_a_room(name: str) -> bool:
    """Whether a text on any layer is a room's name."""
    return len(name.split()) <= LONGEST_NAME and bool(ROOM_WORDS.search(name))


def name_in(entity: DXFGraphic) -> str:
    """The name in a TEXT, MTEXT or attribute, in one line of at most 80 characters; "" if there is none.

    Lines that only give a number, a size or a height don't belong to it: "BEDROOM 2 / 12'-0" x 11'-6" / 9'-0" CLG."
    """
    name: list[str] = []
    for line in _lines(entity):
        if _is_name(line) or (name and ONE_DIGIT.fullmatch(line)):
            name.append(line)
    return " ".join(name)[:80]


def _lines(entity: DXFGraphic) -> list[str]:
    multiline = entity.dxftype() == "ATTRIB" and entity.has_embedded_mtext_entity
    text = entity.plain_mtext() if multiline else entity.plain_text()
    return [" ".join(line.split()) for line in text.splitlines()]


def _is_name(line: str) -> bool:
    letters = sum(2 if ch >= "\u2e80" else 1 for ch in line if ch.isalpha())  # a Chinese word has two characters
    return (letters >= 3 or bool(ROOM_WORDS.search(line))) and not NOT_A_NAME.search(line)


@dataclass(frozen=True)
class _Frame:
    """The box around a text, about, in the drawing's coordinates. In a mirrored block, texts have others."""

    middle: Vec3
    start: Vec3
    along: Vec3  # the direction it is written in
    up: Vec3
    width: float
    height: float  # of one line


def _frame(text: DXFGraphic) -> _Frame:
    dxf = text.dxf
    if text.dxftype() == "MTEXT":
        lines, height = text.plain_text(split=True) or [""], dxf.char_height
        width = max(map(len, lines)) * LETTER * height
        if dxf.get("width", 0) > 0:
            width = min(width, dxf.width)
        row, column = divmod(dxf.get("attachment_point", 1) - 1, 3)
        right, down = 1 - column, 1 - row  # the way to the middle: from the left to the right, from the top down
        rotated = Vec3.from_deg_angle(dxf.get("rotation", 0))
        start, along = Vec3(dxf.insert), Vec3(dxf.get("text_direction", rotated)).normalize()
        up = Vec3(dxf.extrusion).cross(along)
        middle = start + along * (right * width / 2) - up * (down * height * (1 + (len(lines) - 1) * 5 / 3) / 2)
        return _Frame(middle, start, along, up, width, height)

    width, height = len(text.plain_text()) * LETTER * dxf.height * dxf.width, dxf.height
    halign, valign = dxf.get("halign", 0), dxf.get("valign", 0)
    aligned = (halign or valign) and dxf.hasattr("align_point")
    start = Vec3(dxf.align_point if aligned else dxf.insert)  # the other point may be anywhere
    right, down = {0: 1, 2: -1}.get(halign, 0), {2: 0, 3: 1}.get(valign, -1)
    if aligned and halign in (3, 5):  # written from one point to the other
        start = start.lerp(Vec3(dxf.insert))
    elif aligned and halign == 4:
        down = 0
    if text.is_backward:
        right = -right
    if text.is_upside_down:
        down = -down
    ocs, along = text.ocs(), Vec3.from_deg_angle(dxf.get("rotation", 0))
    start, along, up = (Vec3(ocs.to_wcs(v)) for v in (start, along, along.orthogonal()))
    return _Frame(start + along * (right * width / 2) - up * (down * height / 2), start, along, up, width, height)


class _Line(NamedTuple):
    """A plain text, which is a name or a part of one."""

    index: int
    name: str
    about_a_room: bool
    layer: str
    frame: _Frame


def labels(
    texts: list[Label | tuple[DXFGraphic, bool]], apart: Callable[[Point2, Point2], bool] = lambda _a, _b: False
) -> list[Label]:
    """The names among some texts, each of which comes with whether it is about a room for sure.

    Lines of one name that are texts of their own, such as "LIVING" above "ROOM", are joined, unless a wall keeps them
    `apart`.
    """
    found: dict[int, Label] = {}
    lines: list[_Line] = []
    for index, item in enumerate(texts):
        if isinstance(item, Label):
            if not item.only_a_number:
                found[index] = item
            continue
        text, about_a_room = item
        name = name_in(text)
        if text.dxftype() == "TEXT" and (name or ONE_DIGIT.fullmatch(text.plain_text())):
            name = name or text.plain_text().strip()
            lines.append(_Line(index, name, about_a_room, text.dxf.get("layer", "0"), _frame(text)))
        elif name:
            frame = _frame(text)
            found[index] = Label(name, about_a_room, _flat(frame.middle), _flat(frame.start))

    for block in _blocks_of_lines(lines, apart):
        names = [[block[0]]]
        for line in block[1:]:
            if len(block) <= MOST_LINES and _goes_on(" ".join(part.name for part in names[-1]), line):
                names[-1].append(line)
            else:
                names.append([line])
        for parts in names:
            name, first, last = " ".join(part.name for part in parts), parts[0], parts[-1]
            if not ONE_DIGIT.fullmatch(name):
                middle = first.frame.middle.lerp(last.frame.middle)
                found[first.index] = Label(name[:80], first.about_a_room, _flat(middle), _flat(first.frame.start))
    return [found[index] for index in sorted(found)]


def numbers(texts: list[Label | tuple[DXFGraphic, bool]]) -> list[Label]:
    """The numbers of rooms among some texts, as names for those that have no other one. In the plans of offices and
    universities, that is most of them. Only texts that are about a room for sure count: others are sizes."""
    tags = [item for item in texts if isinstance(item, Label) and item.only_a_number]
    return tags + [label for item in texts if not isinstance(item, Label) and item[1] and (label := _number(item[0]))]


def _number(text: DXFGraphic) -> Label | None:
    if number := next((line for line in _lines(text) if ROOM_NUMBER.fullmatch(line)), None):
        frame = _frame(text)
        return Label(f"Room {number.upper()}", True, _flat(frame.middle), _flat(frame.start), only_a_number=True)
    return None


def room_tag(insert: DXFGraphic, name: str, on_room_layer: bool, is_tag: bool) -> Label | None:
    """The room's name in a block that is called `name`, or its number, or None.

    American plans name rooms with tags: blocks with the name in an attribute, beside the room's number, area and
    finishes, or in plain texts.
    """
    about_a_room = on_room_layer or bool(is_tag and ROOM_TAG.search(name))
    names: list[tuple[int, bool, Label]] = []
    visible = [text for text in insert.attribs if not text.is_invisible]
    for text in visible:
        if not (written := name_in(text)):
            continue
        tag = text.dxf.get("tag", "")
        rank = next((i for i, words in enumerate(NAME_ATTRIBUTES) if words.search(tag)), len(NAME_ATTRIBUTES))
        like_a_room = bool(ROOM_WORDS.search(written))
        if about_a_room or (like_a_room and rank < len(NAME_ATTRIBUTES)):
            frame = _frame(text)
            label = Label(written, about_a_room, _flat(frame.middle), _flat(frame.start))
            names.append((rank, not like_a_room, label))
    if about_a_room and is_tag and not visible:
        texts = [(e, True) for e in recursive_decompose([insert]) if e.dxftype() in TEXT_TYPES]
        return min(labels(texts), key=lambda label: not ROOM_WORDS.search(label.name), default=None) or _first(texts)
    rank, unlike_a_room, label = min(names, key=lambda n: n[:2], default=(0, False, None))
    if about_a_room and (not label or (rank == len(NAME_ATTRIBUTES) and unlike_a_room)):  # such as "CARPET"
        by_number = [(text, True) for text in visible if NUMBER_ATTRIBUTE.search(text.dxf.get("tag", ""))]
        label = _first(by_number) or label
    return label


def _first(texts: list[tuple[DXFGraphic, bool]]) -> Label | None:
    """The first number of a room in some texts."""
    return next(iter(numbers(texts)), None)


def _goes_on(name: str, line: _Line) -> bool:
    """Whether a line belongs to the name above it."""
    if ONE_DIGIT.fullmatch(line.name):
        return line.about_a_room or names_a_room(name)
    if line.about_a_room:
        return True
    if not names_a_room(f"{name} {line.name}"):
        return False
    more = names_a_room(line.name) or GOES_ON[0].search(name) or GOES_ON[1].search(line.name)
    return bool(more) or not names_a_room(name)  # "KITCHEN" is a name, and "TILE FLOOR" below it something else


def _blocks_of_lines(lines: list[_Line], apart: Callable[[Point2, Point2], bool]) -> list[list[_Line]]:
    """Lines that are written alike and closely under each other, from the first to the last."""
    alike: dict[tuple, list[_Line]] = defaultdict(list)
    for line in lines:
        along, up = line.frame.along, line.frame.up
        alike[line.layer, f"{line.frame.height:.1e}", round(along.angle_deg, 1) % 360, along.cross(up).z > 0].append(
            line
        )

    below: dict[int, _Line] = {}
    taken: set[int] = set()
    for group in alike.values():
        along, up, height = group[0].frame.along, group[0].frame.up, group[0].frame.height
        group.sort(key=lambda line: (-up.dot(line.frame.middle), line.index))
        down = np.array([-up.dot(line.frame.middle) for line in group])
        side = np.array([along.dot(line.frame.middle) for line in group])
        width = np.array([line.frame.width for line in group])
        for k, line in enumerate(group):
            first, last = np.searchsorted(down, down[k] + np.array((0.9, MOST_SPACING)) * height)
            shifts = np.abs(side[first:last] - side[k]) - np.abs(width[first:last] - width[k]) / 2
            for n in first + np.flatnonzero(shifts <= height):
                if group[n].index not in taken:
                    if not apart(_flat(line.frame.middle), _flat(group[n].frame.middle)):
                        below[line.index] = group[n]
                        taken.add(group[n].index)
                    break
    blocks = []
    for line in lines:
        if line.index in taken:
            continue
        block = [line]
        while block[-1].index in below:
            block.append(below[block[-1].index])
        blocks.append(block)
    return blocks


def _flat(v: Vec3) -> Point2:
    return v.x, v.y

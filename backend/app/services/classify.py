"""Decide what each drawing entity represents: wall, window, door, room, furniture, annotation, other.

Signals, strongest first:
1. INSERT block names (multilingual keywords: door/puerta, window/ventana, bed/cama, ...).
2. Layer names (configurable glob patterns; the defaults know the usual names in seven languages).
3. Geometry: on mixed "openings" layers (e.g. CARPINTERIA), a block that contains an ARC (a door
   swing) is a door, otherwise a window.
"""

import fnmatch
import re
from dataclasses import dataclass
from functools import lru_cache

from ezdxf.document import Drawing
from ezdxf.entities import DXFGraphic

from app.services.furniture_catalog import FALSE_FRIENDS, category_for
from app.services.visible import HiddenLayers, block_name

# Rooms that a door or window is named after: "PUERTA COCINA" and "WC DOOR" are doors, not a kitchen unit and a toilet.
# Other furniture words still win ("wardrobe door" is part of a wardrobe).
ROOM_WORDS = re.compile(
    r"(?<![a-z])(?:(?:kitchen|cocina|cucina|cuisine|cozinha|cuina|w\W?c|toilets?|closet|placard|bath)(?![a-z])"
    r"|(?:k(?:ü|ue?)chen|toiletten)(?=t(?:ü|ue)r|fenster))",
    re.IGNORECASE,
)
# A cryptic "door-like" name with an arc is not a door on a sanitary/fixture layer: "pd" on SANITARIOS is a
# round shower tray (its curved front is the arc). Clear names ("PUERTA ...") still win anywhere.
FIXTURE_LAYER = re.compile(r"sanit|plumb|fontaner|ducha|shower|aparato|fixture", re.IGNORECASE)

# Layers that only write about walls, doors, windows or furniture. In the American layer standard, and so in every
# drawing that Revit exports, A-DOOR-IDEN holds the doors' numbers in their circles and A-WALL-PATT the hatching.
ANNOTATION_WORDS = frozenset(
    "IDEN TAG TAGS LABEL LABELS NUM NUMB NUMBER NUMBERS TEXT TEXTS TXT NOTE NOTES ANNO DIM DIMS DIMENSION "
    "DIMENSIONS PATT PATTERN HATCH SCHEDULE TEXTO TEXTOS NOTA NOTAS COTA COTAS SOMBREADO ETIQUETA ETIQUETAS "
    "QUOTE QUOTATURE TESTO TESTI TRATTEGGIO TRATTEGGI RETINI COTES COTATION COTATIONS TEXTE TEXTES HACHURE HACHURES "
    "BEMASSUNG BEMASSUNGEN BESCHRIFTUNG SCHRAFFUR SCHRAFFUREN COTAGEM HACHURA HACHURAS".split()
)
# Layers for the pieces of wall above a doorway: "MURO-PROY", "A-WALL-HEAD", "MURI PROIEZIONE", "WALLS ABOVE". Not
# "MUROS PROYECTO", the walls that are to be built.
LINTEL_LAYER = re.compile(
    r"(?<![a-z])(?:pro[yj](?:ecci[oó]n(?:es)?|ections?|e[çc](?:[ãa]o|[õo]es))?|proiezion[ei]|over\W?head|ovhd|above|head"
    r"|headers?|lintels?|dintel(?:es)?|linteau[xs]?|architrav[ei]|st(?:u|ü|ue)rze?|vergas?|llindes?)(?![a-z])",
    re.IGNORECASE,
)
# "PLAN$0$A-WALL", "PLAN|A-WALL": the name of the drawing that a layer or block came in with goes before its own.
XREF_PREFIX = re.compile(r"^.*(?:\||\$\d+\$)")
# Blocks that name or number something: "DOOR TAG", "Aec7_Window_Tag", "RMTAG", "DOOR_NUMBER", "WIN-NO".
TAG_BLOCK = re.compile(
    r"(?<![a-z])(?:tag|label|etiqueta)s?(?![a-z])"
    r"|(?:door|dr|window|win|room|rm|wall|space|area)[\W_]*"
    r"(?:(?:tag|label|number|mark|bubble)s?(?![a-z])|(?:num|nos?|id)[\W\d_]*$)",
    re.IGNORECASE,
)

# In French, a "porte" is a door, but a "porte-serviettes" a towel rail and a "portemanteau" a coat rack.
DOOR_BLOCK = re.compile(
    r"door|puerta|porte(?![\W_]*(?:serviette|manteau|papier|savon|parapluie))|t(?:ü|ue)r(?!z)", re.IGNORECASE
)
# Cryptic abbreviations (P40, PC40, pp, pndo, NPBAÑO, D900) only count as doors if the block has a swing arc. So does
# "porta", which is a door in Italian, Portuguese and Catalan, but a holder in "porta rollos" (toilet paper).
WEAK_DOOR_BLOCK = re.compile(
    r"^p\d|^pc\d|^pp?\d*$|^pndo|^np|^pd$|^dr?[\W_]?\d{2,4}(?!\d)|(?<![a-z])portas?(?![a-z])", re.IGNORECASE
)
WINDOW_BLOCK = re.compile(r"window|ventana|fenster|fen[eê]tre|finestr|janela|glaz|^v\d|^vent", re.IGNORECASE)
TEXT_TYPES = {"TEXT", "MTEXT", "ATTRIB", "ATTDEF"}
ANNOTATION_TYPES = TEXT_TYPES | {"DIMENSION", "LEADER", "MULTILEADER", "TOLERANCE"}
LINEAR_TYPES = {"LINE", "LWPOLYLINE", "POLYLINE"}
WALL_TYPES = LINEAR_TYPES | {"ARC", "CIRCLE"}  # what a wall is drawn with: those two are the faces of round ones
FILLED_TYPES = {"HATCH", "MPOLYGON", "SOLID", "TRACE"}

CATEGORIES = ("wall", "window", "door", "room", "room_label", "furniture", "annotation", "hatch", "other")


def polyline_points(entity: DXFGraphic) -> list[tuple[float, float]]:
    """The vertices of an LWPOLYLINE or POLYLINE in world coordinates, as (x, y) pairs."""
    vertices = entity.vertices_in_wcs() if entity.dxftype() == "LWPOLYLINE" else entity.points_in_wcs()
    return [(v.x, v.y) for v in vertices]


def is_closed_shape(entity: DXFGraphic) -> bool:
    """Closed flag set, or first and last vertex coincide (common in real drawings)."""
    if entity.dxftype() not in ("LWPOLYLINE", "POLYLINE"):
        return False
    if entity.is_closed:
        return True
    points = polyline_points(entity)
    return len(points) >= 4 and abs(points[0][0] - points[-1][0]) < 1e-6 and abs(points[0][1] - points[-1][1]) < 1e-6


def is_annotation_layer(layer: str) -> bool:
    """Does this layer only write about things ("A-DOOR-IDEN", "Wall Text", "COTAS")?"""
    return not ANNOTATION_WORDS.isdisjoint(re.split(r"[\W\d_]+", layer.upper()))


@dataclass(frozen=True)
class LayerPatterns:
    wall: tuple[str, ...]
    window: tuple[str, ...]
    door: tuple[str, ...]
    opening: tuple[str, ...]  # mixed doors + windows; the block decides which
    room: tuple[str, ...]
    furniture: tuple[str, ...]
    # (BLOCK NAME upper-cased, role) pairs from ParseOptions.block_overrides; checked before any rule.
    block_overrides: tuple[tuple[str, str], ...] = ()

    def match(self, layer: str) -> str | None:
        """The role of a layer name ("wall", "window", ...) by case-insensitive glob, first match wins; else None."""
        return _role(self, layer)


@lru_cache(maxsize=4096)  # asked for every entity of a drawing
def _role(patterns: LayerPatterns, layer: str) -> str | None:
    names = {layer.upper(), XREF_PREFIX.sub("", layer.upper())}
    # The tags of rooms are what we want from them. Of the others, only a layer given by its full name counts.
    annotation = is_annotation_layer(layer)
    for kind in ("wall", "opening", "window", "door", "room", "furniture"):  # "DOORS & WINDOWS" before "DOOR*"
        for pattern in getattr(patterns, kind):
            if annotation and kind != "room" and "*" in pattern:
                continue
            if any(fnmatch.fnmatchcase(name, pattern.upper()) for name in names):
                return kind
    return None


@dataclass(frozen=True)
class Classification:
    category: str  # one of CATEGORIES
    reason: str
    furniture_category: str | None = None  # bed, chair, sofa, desk, table, closet, toilet (None = unknown)
    matched_by: str = "block_name"  # block_name | layer | manual (block override)
    explode: bool = True  # False: an ignored block's contents must not be reclassified either


class DrawingClassifier:
    """Decides what each entity of a drawing is (wall, door, window, room label, furniture...) from its
    type, layer and block name, applying the user's block overrides first.
    """

    def __init__(self, doc: Drawing, patterns: LayerPatterns):
        self.doc = doc
        self.patterns = patterns
        self.hidden = HiddenLayers(doc)
        self._block_has_arc = lru_cache(maxsize=None)(self._compute_block_has_arc)
        self._overrides = dict(patterns.block_overrides)

    def classify(self, entity: DXFGraphic, layer: str | None = None) -> Classification:
        """Classify one entity; `layer` overrides the entity's own layer (for entities inside blocks)."""
        layer = layer if layer is not None else entity.dxf.get("layer", "0")
        dxftype = entity.dxftype()
        layer_kind = self.patterns.match(layer)

        if dxftype == "INSERT":
            return self._classify_insert(entity, layer, layer_kind)
        if layer_kind == "wall" and dxftype in WALL_TYPES:
            return Classification("wall", f"line on wall layer {layer!r}")
        if layer_kind in ("window", "door") and dxftype not in ANNOTATION_TYPES:
            return Classification(layer_kind, f"{dxftype} on {layer_kind} layer {layer!r}")
        if layer_kind == "room":
            if dxftype in TEXT_TYPES:
                return Classification("room_label", f"text on room layer {layer!r}")
            if dxftype in ("LWPOLYLINE", "POLYLINE") and is_closed_shape(entity) and not is_annotation_layer(layer):
                return Classification("room", f"closed polyline on room layer {layer!r}")
        if dxftype in ANNOTATION_TYPES:
            return Classification("annotation", dxftype.lower())
        if layer_kind == "furniture":
            return Classification("furniture", f"{dxftype} on furniture layer {layer!r} (loose linework)")
        if dxftype == "HATCH":
            return Classification("hatch", "fill pattern")
        return Classification("other", f"{dxftype} on unclassified layer {layer!r}")

    def _classify_insert(self, entity: DXFGraphic, layer: str, layer_kind: str | None) -> Classification:
        """Classify a block reference: overrides, then the layer, then the block's name and contents."""
        name, drawn = block_name(entity, self.doc), entity.dxf.get("name", "")
        override = self._overrides.get(name.upper())
        plain = FALSE_FRIENDS.sub(" ", XREF_PREFIX.sub("", name)).strip()
        if override == "ignore":
            return Classification("other", f"block {name!r} ignored by override", explode=False)
        if override in ("door", "window"):
            return Classification(override, f"block {name!r} overridden as {override}", matched_by="manual")
        if override:
            return Classification("furniture", f"block {name!r} overridden as {override}", override, "manual")
        if TAG_BLOCK.search(name):
            return Classification("annotation", f"block {name!r} is a tag", explode=False)
        if layer_kind in ("window", "door"):
            return Classification(layer_kind, f"block {name!r} on {layer_kind} layer {layer!r}")
        without_room = ROOM_WORDS.sub(" ", plain)
        if WINDOW_BLOCK.search(plain) and not category_for(without_room):
            return Classification("window", f"block name {name!r} looks like a window")
        if DOOR_BLOCK.search(plain) and not category_for(without_room):
            return Classification("door", f"block name {name!r} looks like a door")
        if WEAK_DOOR_BLOCK.search(plain) and not FIXTURE_LAYER.search(layer) and self._block_has_arc(drawn):
            return Classification("door", f"block {name!r} has a door-like name and a swing arc")
        if layer_kind == "opening":
            if self._block_has_arc(drawn):
                return Classification("door", f"block {name!r} on openings layer {layer!r} has a swing arc")
            return Classification("window", f"block {name!r} on openings layer {layer!r} has no swing arc")
        furniture = category_for(plain)
        if furniture:
            return Classification("furniture", f"block name {name!r} matches {furniture!r}", furniture)
        if layer_kind == "furniture":
            return Classification(
                "furniture", f"block {name!r} on furniture layer {layer!r}", category_for(layer) or None, "layer"
            )
        if layer_kind == "wall":
            return Classification("wall", f"block {name!r} on wall layer {layer!r}")
        return Classification("other", f"block {name!r} on unclassified layer {layer!r}")

    def _compute_block_has_arc(self, name: str, depth: int = 0) -> bool:
        """Does the block, or a block nested in it (8 levels at most), contain an arc or ellipse? Cached per name."""
        block = self.doc.blocks.get(name)
        if block is None or depth > 8:
            return False
        for e in block:
            if e.dxftype() in ("ARC", "ELLIPSE"):
                return True
            if e.dxftype() == "INSERT" and self._compute_block_has_arc(e.dxf.name, depth + 1):
                return True
        return False

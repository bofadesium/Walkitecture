"""What one sees of a CAD drawing (ARCHITECTURE.md §4.4).

There is more in most drawings than on the screen: layers that are off or frozen, with walls that were torn down or with
another way to furnish the rooms, and in AutoCAD's dynamic blocks, all of their variants.
"""

from functools import lru_cache

from ezdxf.document import Drawing
from ezdxf.dynblkhelper import get_dynamic_block_definition
from ezdxf.entities import DXFGraphic

MAX_DEPTH = 8  # of blocks in blocks


def without_invisible(doc: Drawing) -> Drawing:
    """Take out what a drawing says that it doesn't show, such as a door that opens to the left in a block where one can
    choose between left and right."""
    for layout in [doc.modelspace(), *(block for block in doc.blocks if not block.is_any_layout)]:
        invisible = [e for e in layout if e.dxf.is_supported("invisible") and e.dxf.get("invisible", 0)]
        for entity in invisible:
            entity.destroy()
        if invisible:
            layout.purge()
    return doc


def block_name(insert: DXFGraphic, doc: Drawing) -> str:
    """What the block is called that is put in here. When somebody chooses another variant of a dynamic block, or
    stretches it, AutoCAD makes a new one of it with a name such as "*U23"."""
    name = insert.dxf.get("name", "")
    if name.startswith("*") and (block := get_dynamic_block_definition(insert, doc)):
        return block.name
    return name


class Dashes:
    """Which lines of a drawing have gaps. Such lines show what is above, behind or torn down."""

    def __init__(self, doc: Drawing):
        self.doc = doc
        self._pattern = lru_cache(maxsize=None)(self._pattern_of)

    def apart(self, entity: DXFGraphic) -> float:
        """How far it is from one dash to the same one again, in units of the drawing. 0 where there are no gaps."""
        name = entity.dxf.get("linetype", "BYLAYER")
        if name.upper() == "BYLAYER" and (layer := entity.dxf.get("layer", "0")) in self.doc.layers:
            name = self.doc.layers.get(layer).dxf.get("linetype", "")
        return self._pattern(name) * self.doc.header.get("$LTSCALE", 1.0) * entity.dxf.get("ltscale", 1.0)

    def _pattern_of(self, name: str) -> float:
        """How long the pattern of a kind of line is. The gaps in it are negative numbers."""
        if name not in self.doc.linetypes:
            return 0.0
        parts = [tag.value for tag in self.doc.linetypes.get(name).pattern_tags.tags if tag.code == 49]
        return sum(map(abs, parts)) if any(part < 0 for part in parts) else 0.0


class HiddenLayers:
    """The layers that are off or frozen, and what can't be seen because of that."""

    def __init__(self, doc: Drawing):
        self.doc = doc
        self.frozen = {layer.dxf.name.upper() for layer in doc.layers if layer.is_frozen()}
        self.names = self.frozen | {layer.dxf.name.upper() for layer in doc.layers if layer.is_off()}
        self._shows = lru_cache(maxsize=None)(self._any_visible)

    def hide(self, entity: DXFGraphic, layer: str) -> bool:
        """Whether nothing of an entity can be seen. `layer`: what it is on, which is that of the block around it if
        the entity itself is on layer "0"."""
        if not self.names:
            return False
        off = layer.upper() in self.names
        if entity.dxftype() != "INSERT" or layer.upper() in self.frozen:
            return off
        return not self._shows(entity.dxf.get("name", ""), off, 0)

    def _any_visible(self, name: str, off: bool, depth: int) -> bool:
        """Whether one sees anything of a block. A layer that is `off` hides only what is on it, a frozen one also the
        blocks that were put on it, with all that is in them."""
        block = self.doc.blocks.get(name)
        if block is None or depth > MAX_DEPTH or not len(block):
            return not off
        for entity in block:
            layer = entity.dxf.get("layer", "0").upper()
            if entity.dxftype() == "INSERT" and layer not in self.frozen:
                if self._shows(entity.dxf.get("name", ""), off if layer == "0" else layer in self.names, depth + 1):
                    return True
            elif not (off if layer == "0" else layer in self.names):
                return True
        return False

    def take_out(self) -> None:
        """Take what is hidden out of the blocks that one sees something of."""
        if not self.names:
            return
        for block in self.doc.blocks:
            if block.is_any_layout or not self._shows(block.name, False, 0):
                continue
            hidden = [entity for entity in block if self.hide(entity, entity.dxf.get("layer", "0"))]
            for entity in hidden:
                entity.destroy()
            if hidden:
                block.purge()

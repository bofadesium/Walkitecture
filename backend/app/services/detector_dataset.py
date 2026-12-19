"""Training images for the furniture detector, labeled automatically from DWG/DXF drawings.

A drawing already says where each piece of furniture is: the parser turns furniture blocks into
footprints (dxf_parser + furniture_placement). This module renders the drawing as it looks on paper
(black lines on white, like a scanned or exported plan) at a fixed scale, and turns each footprint into
a box in YOLO format, so a detector can learn to find the same furniture in plain images.

Pure CPU work on bytes, no database and no AI: run it from scripts/make_detector_dataset.py.
"""

import io
import math
from dataclasses import dataclass, field

import matplotlib

matplotlib.use("Agg")

from ezdxf import bbox as dxf_bbox  # noqa: E402
from ezdxf.addons.drawing import Frontend, RenderContext  # noqa: E402
from ezdxf.addons.drawing.config import BackgroundPolicy, ColorPolicy, Configuration  # noqa: E402
from ezdxf.addons.drawing.matplotlib import MatplotlibBackend  # noqa: E402
from matplotlib import pyplot as plt  # noqa: E402
from PIL import Image  # noqa: E402

from app.schemas.building import Building, FurnitureItem, Point2  # noqa: E402
from app.schemas.parse import FURNITURE_CATEGORIES  # noqa: E402
from app.services.drawing_reader import read_dxf  # noqa: E402

CLASSES: tuple[str, ...] = FURNITURE_CATEGORIES  # class id = index in this tuple
PX_PER_M = 40  # a 0.4 m toilet is 16 px, a 2 m bed 80 px
MARGIN_M = 0.6
MAX_SIDE_PX = 8000  # very large sites are scaled down instead of rendering huge images
TILE_PX = 1024
TILE_OVERLAP_PX = 192
MIN_VISIBLE = 0.6  # a box cut by a tile edge is kept only if this share of it is inside the tile
DPI = 100


@dataclass
class Label:
    cls: int
    x0: float  # pixels, image coordinates (origin top left)
    y0: float
    x1: float
    y1: float


@dataclass
class Sample:
    name: str
    png: bytes
    width: int
    height: int
    labels: list[Label] = field(default_factory=list)

    def yolo(self) -> str:
        """One line per box: `class cx cy w h`, normalised to the image size."""
        lines = []
        for lb in self.labels:
            cx, cy = (lb.x0 + lb.x1) / 2 / self.width, (lb.y0 + lb.y1) / 2 / self.height
            w, h = (lb.x1 - lb.x0) / self.width, (lb.y1 - lb.y0) / self.height
            lines.append(f"{lb.cls} {cx:.6f} {cy:.6f} {w:.6f} {h:.6f}")
        return "\n".join(lines) + ("\n" if lines else "")


def footprint_corners(item: FurnitureItem) -> list[Point2]:
    """The footprint as drawn (before any guardrail move), as four plan-space corners."""
    if item.drawn is not None:
        (cx, cy), width, depth = item.drawn.position, item.drawn.width, item.drawn.depth
    else:
        (cx, cy), width, depth = item.position, item.width, item.depth
    fx, fy = item.facing
    ux, uy = -fy, fx  # across the front
    hu, hv = width / 2, depth / 2
    return [(cx + su * hu * ux + sv * hv * fx, cy + su * hu * uy + sv * hv * fy) for su, sv in
            ((-1, -1), (1, -1), (1, 1), (-1, 1))]  # fmt: skip


def plan_extent(building: Building) -> tuple[float, float, float, float] | None:
    points = [p for w in building.walls for p in (w.start, w.end)]
    points += [c for item in building.furniture for c in footprint_corners(item)]
    if not points:
        return None
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    return min(xs) - MARGIN_M, min(ys) - MARGIN_M, max(xs) + MARGIN_M, max(ys) + MARGIN_M


def labels_for(building: Building, extent: tuple[float, float, float, float], px_per_m: float) -> list[Label]:
    x0, _y0, _x1, y1 = extent
    out = []
    for item in building.furniture:
        if item.category not in CLASSES:
            continue
        corners = footprint_corners(item)
        px = [(x - x0) * px_per_m for x, _ in corners]
        py = [(y1 - y) * px_per_m for _, y in corners]  # image y grows downwards
        out.append(Label(CLASSES.index(item.category), min(px), min(py), max(px), max(py)))
    return out


def render_plan(dxf: bytes, extent: tuple[float, float, float, float], factor: float, origin: Point2,
                px_per_m: float) -> Image.Image:  # fmt: skip
    """The drawing inside `extent` (plan meters), black on white, exactly `px_per_m` pixels per meter."""
    x0, y0, x1, y1 = extent
    w_px, h_px = max(1, round((x1 - x0) * px_per_m)), max(1, round((y1 - y0) * px_per_m))
    to_drawing = lambda x, y: ((x + origin[0]) / factor, (y + origin[1]) / factor)  # noqa: E731
    (dx0, dy0), (dx1, dy1) = to_drawing(x0, y0), to_drawing(x1, y1)
    doc = read_dxf(dxf)

    def inside(entity) -> bool:
        try:
            box = dxf_bbox.extents([entity], fast=True)
        except Exception:  # noqa: BLE001
            return True
        if not box.has_data:
            return False
        return box.extmax.x >= dx0 and box.extmin.x <= dx1 and box.extmax.y >= dy0 and box.extmin.y <= dy1

    fig = plt.figure(figsize=(w_px / DPI, h_px / DPI), dpi=DPI)
    ax = fig.add_axes((0, 0, 1, 1))
    ax.set_axis_off()
    config = Configuration(background_policy=BackgroundPolicy.WHITE, color_policy=ColorPolicy.BLACK,
                           min_lineweight=0.5)  # fmt: skip
    Frontend(RenderContext(doc), MatplotlibBackend(ax, adjust_figure=False), config=config).draw_layout(
        doc.modelspace(), finalize=False, filter_func=inside
    )
    ax.set_xlim(dx0, dx1)
    ax.set_ylim(dy0, dy1)
    ax.set_aspect("auto")  # the figure already has the plan's proportions: keep the limits exact
    out = io.BytesIO()
    fig.savefig(out, format="png", dpi=DPI, facecolor="white")
    plt.close(fig)
    image = Image.open(io.BytesIO(out.getvalue())).convert("L")
    if image.size != (w_px, h_px):
        image = image.resize((w_px, h_px))
    return image


def _starts(length: int) -> list[int]:
    if length <= TILE_PX:
        return [0]
    step = TILE_PX - TILE_OVERLAP_PX
    starts = list(range(0, length - TILE_PX, step))
    return starts + [length - TILE_PX]


def tile(name: str, image: Image.Image, labels: list[Label], *, keep_empty: bool = False) -> list[Sample]:
    """Cut a large plan into overlapping TILE_PX squares. Boxes mostly inside a tile are clipped to it."""
    samples = []
    for ty in _starts(image.height):
        for tx in _starts(image.width):
            crop = image.crop((tx, ty, min(tx + TILE_PX, image.width), min(ty + TILE_PX, image.height)))
            kept = []
            for lb in labels:
                cx0, cy0 = max(lb.x0, tx), max(lb.y0, ty)
                cx1, cy1 = min(lb.x1, tx + crop.width), min(lb.y1, ty + crop.height)
                if cx1 <= cx0 or cy1 <= cy0:
                    continue
                area = (lb.x1 - lb.x0) * (lb.y1 - lb.y0)
                if area <= 0 or (cx1 - cx0) * (cy1 - cy0) / area < MIN_VISIBLE:
                    continue
                kept.append(Label(lb.cls, cx0 - tx, cy0 - ty, cx1 - tx, cy1 - ty))
            if not kept and not keep_empty:
                continue
            out = io.BytesIO()
            crop.save(out, format="PNG", optimize=True)
            samples.append(Sample(f"{name}_{tx}_{ty}", out.getvalue(), crop.width, crop.height, kept))
    return samples


def samples_from_parse(name: str, dxf: bytes, building: Building, stats: dict, *,
                       keep_empty: bool = False) -> list[Sample]:  # fmt: skip
    """Labeled tiles for one parsed drawing; [] when the drawing has no usable furniture or scale."""
    factor, origin = stats.get("unitFactor"), stats.get("planOrigin")
    extent = plan_extent(building)
    if not factor or not origin or extent is None or not all(math.isfinite(v) for v in extent):
        return []
    px_per_m = min(PX_PER_M, MAX_SIDE_PX / max(extent[2] - extent[0], extent[3] - extent[1]))
    labels = labels_for(building, extent, px_per_m)
    if not labels:
        return []
    image = render_plan(dxf, extent, factor, tuple(origin), px_per_m)
    return tile(name, image, labels, keep_empty=keep_empty)

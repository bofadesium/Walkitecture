"""Auto-labeled training images for the furniture detector (services/detector_dataset.py)."""

import io

import ezdxf
from PIL import Image

from app.schemas.parse import ParseOptions
from app.services import detector_dataset as dd
from app.services.dxf_parser import parse_dxf
from app.services.sample_plan import build_demo_dxf


def _furnished_demo() -> bytes:
    """The 10 x 8 m demo apartment (mm) with a 2 x 1.6 m bed and a 0.4 x 0.7 m toilet as named blocks."""
    doc = ezdxf.read(io.StringIO(build_demo_dxf().decode()))
    for name, (w, d) in {"BED_DOUBLE": (1600, 2000), "TOILET": (400, 700)}.items():
        block = doc.blocks.new(name)
        block.add_lwpolyline([(0, 0), (w, 0), (w, d), (0, d)], close=True)
    msp = doc.modelspace()
    msp.add_blockref("BED_DOUBLE", (7000, 500), dxfattribs={"layer": "FURNITURE"})
    msp.add_blockref("TOILET", (8000, 7000), dxfattribs={"layer": "FURNITURE", "rotation": -90})
    out = io.StringIO()
    doc.write(out)
    return out.getvalue().encode()


def test_furniture_blocks_become_yolo_boxes_on_a_rendered_plan(settings):
    dxf = _furnished_demo()
    result = parse_dxf(dxf, ParseOptions(), settings)
    assert sorted(f.category for f in result.building.furniture) == ["bed", "toilet"]

    samples = dd.samples_from_parse("demo", dxf, result.building, result.stats)
    assert len(samples) == 1  # 11.2 x 9.2 m at 40 px/m fits one tile
    sample = samples[0]
    image = Image.open(io.BytesIO(sample.png))
    assert image.size == (sample.width, sample.height) == (448, 368)

    by_class = {dd.CLASSES[lb.cls]: lb for lb in sample.labels}
    bed = by_class["bed"]
    # 1.6 x 2.0 m -> 64 x 80 px, top-left at (7.0 + 0.6, 8.0 - 2.5 + 0.6) m from the crop corner
    assert abs((bed.x1 - bed.x0) - 64) < 1 and abs((bed.y1 - bed.y0) - 80) < 1
    assert abs(bed.x0 - 7.6 * 40) < 1 and abs(bed.y0 - (8.6 - 2.5) * 40) < 1

    # The bed's outline is drawn where its box says: dark pixels on the box edge, white well outside it.
    px = image.convert("L").load()
    assert min(px[round(bed.x0) + dx, round((bed.y0 + bed.y1) / 2)] for dx in (-1, 0, 1)) < 128
    assert px[round(bed.x0) - 20, round((bed.y0 + bed.y1) / 2)] > 200

    lines = sample.yolo().splitlines()
    assert len(lines) == 2
    cls, cx, cy, w, h = lines[0].split()
    assert 0 < float(cx) < 1 and 0 < float(cy) < 1 and 0 < float(w) < 1 and 0 < float(h) < 1


def test_large_plans_are_tiled_and_boxes_cut_by_an_edge_are_dropped():
    image = Image.new("L", (2500, 1100), 255)
    labels = [dd.Label(0, 100, 100, 180, 180), dd.Label(1, 960, 500, 1060, 560), dd.Label(2, 1000, 700, 1100, 760)]
    samples = dd.tile("big", image, labels, keep_empty=True)
    assert all(s.width <= dd.TILE_PX and s.height <= dd.TILE_PX for s in samples)
    assert len(samples) == 3 * 2
    first = next(s for s in samples if s.name == "big_0_0")
    # 960..1060 is 64 % inside 0..1024: kept and clipped; 1000..1100 is 24 % inside: dropped
    assert [lb.cls for lb in first.labels] == [0, 1]
    assert max(lb.x1 for lb in first.labels) <= dd.TILE_PX


def test_a_drawing_without_furniture_gives_no_samples(settings):
    dxf = build_demo_dxf()
    result = parse_dxf(dxf, ParseOptions(), settings)
    assert dd.samples_from_parse("empty", dxf, result.building, result.stats) == []

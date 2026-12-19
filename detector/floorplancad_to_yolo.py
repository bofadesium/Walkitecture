"""Convert FloorPlanCAD (https://floorplancad.github.io, CC BY-NC 4.0) to the detector's YOLO dataset.

    python floorplancad_to_yolo.py FLOORPLANCAD_DIR OUT_DIR [--px 1024] [--split train|val|test|auto]
    python floorplancad_to_yolo.py FLOORPLANCAD_DIR --inspect     # count semantic ids, change nothing

FloorPlanCAD drawings are SVGs whose path elements carry `semantic-id` (the symbol class) and
`instance-id` (which symbol the stroke belongs to; -1 for walls and other "stuff"). Every instance of a
furniture class becomes one box around all its strokes, mapped to Walkitecture's furniture categories
(backend/app/schemas/parse.py) so these images train the same detector as the self-labeled DWG tiles.
Each SVG is rendered black on white (cairosvg) with its long side at --px pixels. Doors, windows,
walls and classes Walkitecture has no 3D model for are left out.

Credit when publishing results: Fan et al., "FloorPlanCAD: A Large-Scale CAD Drawing Dataset for
Panoptic Symbol Spotting", ICCV 2021. Non-commercial use only.
"""

import argparse
import hashlib
import io
import sys
from collections import Counter, defaultdict
from pathlib import Path

# Walkitecture classes, same order as backend/app/services/detector_dataset.CLASSES.
CLASSES = ("bed", "chair", "sofa", "desk", "table", "closet", "toilet", "bathtub", "shower", "sink", "kitchen",
           "fridge", "cabinet", "dresser", "nightstand", "bookshelf")  # fmt: skip

# FloorPlanCAD semantic ids (1-based, as used by the dataset's reference code) -> Walkitecture class.
# Run --inspect on the download first: it prints the ids found so this table can be checked.
FPC_NAMES = {
    1: "single door", 2: "double door", 3: "sliding door", 4: "folding door", 5: "revolving door",
    6: "rolling door", 7: "window", 8: "bay window", 9: "blind window", 10: "opening symbol", 11: "sofa",
    12: "bed", 13: "chair", 14: "table", 15: "TV cabinet", 16: "wardrobe", 17: "cabinet", 18: "gas stove",
    19: "sink", 20: "refrigerator", 21: "airconditioner", 22: "bath", 23: "bath tub", 24: "washing machine",
    25: "squat toilet", 26: "urinal", 27: "toilet", 28: "stairs", 29: "elevator", 30: "escalator",
    31: "row chairs", 32: "parking spot", 33: "wall", 34: "curtain wall", 35: "railing",
}  # fmt: skip
FPC_TO_OURS = {
    11: "sofa", 12: "bed", 13: "chair", 14: "table", 15: "cabinet", 16: "closet", 17: "cabinet", 18: "kitchen",
    19: "sink", 20: "fridge", 22: "bathtub", 23: "bathtub", 25: "toilet", 27: "toilet",
}  # fmt: skip
MIN_BOX_PX = 3


def split_of(name: str) -> str:
    bucket = int(hashlib.sha1(name.encode()).hexdigest(), 16) % 10
    return "test" if bucket == 0 else "val" if bucket == 1 else "train"


def _int(value) -> int | None:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return None


def instances(svg_path: Path):
    """(svg width, svg height, {(semantic id, instance id): [x0, y0, x1, y1]}) in SVG user units."""
    import svgelements as se

    svg = se.SVG.parse(str(svg_path), reify=True)
    boxes: dict[tuple[int, int], list[float]] = {}
    for element in svg.elements():
        if not isinstance(element, se.Shape):
            continue
        values = getattr(element, "values", {}) or {}
        sem, inst = _int(values.get("semantic-id")), _int(values.get("instance-id"))
        if sem is None:
            continue
        try:
            bbox = element.bbox()
        except Exception:  # noqa: BLE001 - degenerate shapes
            bbox = None
        if not bbox:
            continue
        key = (sem, inst if inst is not None else -1)
        box = boxes.setdefault(key, [bbox[0], bbox[1], bbox[2], bbox[3]])
        box[0], box[1] = min(box[0], bbox[0]), min(box[1], bbox[1])
        box[2], box[3] = max(box[2], bbox[2]), max(box[3], bbox[3])
    vb = svg.viewbox
    width = float(vb.width) if vb else float(svg.width)
    height = float(vb.height) if vb else float(svg.height)
    origin = (float(vb.x), float(vb.y)) if vb else (0.0, 0.0)
    return width, height, origin, boxes


def render(svg_path: Path, long_side: int):
    import cairosvg
    from PIL import Image

    png = cairosvg.svg2png(url=str(svg_path), output_width=None, output_height=None, background_color="white",
                           scale=1.0)  # fmt: skip
    probe = Image.open(io.BytesIO(png))
    scale = long_side / max(probe.size)
    png = cairosvg.svg2png(url=str(svg_path), scale=scale, background_color="white")
    image = Image.open(io.BytesIO(png)).convert("L")
    # FloorPlanCAD strokes are coloured by layer: anything not white becomes black line work.
    return image.point(lambda v: 255 if v > 245 else 0)


def convert(svg_path: Path, out: Path, long_side: int, split: str) -> Counter:
    width, height, (ox, oy), boxes = instances(svg_path)
    image = render(svg_path, long_side)
    sx, sy = image.width / width, image.height / height
    lines, counts = [], Counter()
    for (sem, inst), (x0, y0, x1, y1) in boxes.items():
        ours = FPC_TO_OURS.get(sem)
        if ours is None or inst < 0:
            continue
        px0, py0 = max(0.0, (x0 - ox) * sx), max(0.0, (y0 - oy) * sy)
        px1, py1 = min(image.width, (x1 - ox) * sx), min(image.height, (y1 - oy) * sy)
        if px1 - px0 < MIN_BOX_PX or py1 - py0 < MIN_BOX_PX:
            continue
        cx, cy = (px0 + px1) / 2 / image.width, (py0 + py1) / 2 / image.height
        w, h = (px1 - px0) / image.width, (py1 - py0) / image.height
        lines.append(f"{CLASSES.index(ours)} {cx:.6f} {cy:.6f} {w:.6f} {h:.6f}")
        counts[ours] += 1
    if not lines:
        return counts
    name = f"fpc_{svg_path.stem}"
    split = split_of(name) if split == "auto" else split
    image.save(out / "images" / split / f"{name}.png", optimize=True)
    (out / "labels" / split / f"{name}.txt").write_text("\n".join(lines) + "\n")
    return counts


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("source", type=Path)
    p.add_argument("out", type=Path, nargs="?")
    p.add_argument("--px", type=int, default=1024)
    p.add_argument("--split", default="auto", choices=["auto", "train", "val", "test"])
    p.add_argument("--inspect", action="store_true")
    p.add_argument("--limit", type=int, default=0)
    args = p.parse_args()
    files = sorted(args.source.rglob("*.svg"))
    if args.limit:
        files = files[: args.limit]

    if args.inspect:
        seen = Counter()
        for f in files[:200]:
            seen.update(sem for sem, _ in instances(f)[3])
        for sem, n in sorted(seen.items()):
            print(f"{sem:>3} {FPC_NAMES.get(sem, '?'):<16} -> {FPC_TO_OURS.get(sem, '-'):<8} {n} instances")
        return
    if args.out is None:
        sys.exit("OUT_DIR is required unless --inspect")
    for split in ("train", "val", "test"):
        (args.out / "images" / split).mkdir(parents=True, exist_ok=True)
        (args.out / "labels" / split).mkdir(parents=True, exist_ok=True)
    total, used = Counter(), 0
    for n, f in enumerate(files, 1):
        try:
            counts = convert(f, args.out, args.px, args.split)
        except Exception as exc:  # noqa: BLE001 - one broken SVG must not stop the batch
            print(f"skip {f.name}: {type(exc).__name__}: {exc}")
            continue
        used += bool(counts)
        total.update(counts)
        if n % 200 == 0:
            print(f"[{n}/{len(files)}] {used} with furniture")
    print(f"{used} of {len(files)} drawings have furniture; boxes per class: {dict(total)}")


if __name__ == "__main__":
    main()

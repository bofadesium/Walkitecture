"""Convert FloorPlanCAD (https://floorplancad.github.io, CC BY-NC 4.0) to the detector's YOLO dataset.

    python floorplancad_to_yolo.py FLOORPLANCAD_DIR OUT_DIR   # one subfolder per archive: train-00, test-00... [--px 1024] [--split train|val|test|auto]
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
import os
import sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

# Walkitecture classes, same order as backend/app/services/detector_dataset.CLASSES.
CLASSES = ("bed", "chair", "sofa", "desk", "table", "closet", "toilet", "bathtub", "shower", "sink", "kitchen",
           "fridge", "cabinet", "dresser", "nightstand", "bookshelf")  # fmt: skip

# FloorPlanCAD semantic ids as found in the released SVGs -> Walkitecture class. Checked on the real download
# by drawing three boxes per id: the ids are the paper's class list shifted up by 2, with the kitchen block
# reordered. Ids not listed (doors, windows, stairs, ...) or marked "unsure" are left out. Run --inspect on
# a new download to check them again.
FPC_NAMES = {
    3: "door", 4: "door", 5: "door", 6: "door", 8: "window", 9: "window", 10: "window", 11: "window",
    13: "sofa", 14: "bed", 15: "chair", 16: "table", 17: "TV cabinet", 18: "wardrobe", 19: "cabinet (unsure)",
    20: "refrigerator (unsure)", 21: "air conditioner", 22: "gas stove", 23: "sink", 24: "shower", 25: "bathtub",
    26: "washing machine", 27: "squat toilet", 28: "urinal", 29: "toilet", 30: "stairs", 31: "elevator",
    32: "escalator",
}  # fmt: skip
FPC_TO_OURS = {
    13: "sofa", 14: "bed", 15: "chair", 16: "table", 17: "cabinet", 18: "closet", 22: "kitchen", 23: "sink",
    24: "shower", 25: "bathtub", 27: "toilet", 29: "toilet",
}  # fmt: skip
MIN_BOX_PX = 3


def split_of(name: str, archive: str) -> str:
    """FloorPlanCAD's own test set stays the test split (results compare with published ones); its train
    sets are split 90/10 into train and val by a hash of the name."""
    if archive.lower().startswith("test"):
        return "test"
    return "val" if int(hashlib.sha1(name.encode()).hexdigest(), 16) % 10 == 0 else "train"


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


def convert(svg_path: Path, out: Path, long_side: int, split: str, archive: str = "") -> Counter:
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
    # The archives reuse file names (378 are in both train and test): prefix the archive folder.
    name = f"fpc_{archive}_{svg_path.stem}" if archive else f"fpc_{svg_path.stem}"
    split = split_of(name, archive) if split == "auto" else split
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
    p.add_argument("--jobs", type=int, default=os.cpu_count() or 1, help="drawings converted in parallel")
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
    with ProcessPoolExecutor(args.jobs) as pool:
        futures = {}
        for f in files:
            rel = f.relative_to(args.source).parts
            archive = rel[0] if len(rel) > 1 else ""
            futures[pool.submit(convert, f, args.out, args.px, args.split, archive)] = f
        for n, fut in enumerate(as_completed(futures), 1):
            try:
                counts = fut.result()
            except Exception as exc:  # noqa: BLE001 - one broken SVG must not stop the batch
                print(f"skip {futures[fut].name}: {type(exc).__name__}: {exc}")
                continue
            used += bool(counts)
            total.update(counts)
            if n % 200 == 0:
                print(f"[{n}/{len(files)}] {used} with furniture")
    print(f"{used} of {len(files)} drawings have furniture; boxes per class: {dict(total)}")


if __name__ == "__main__":
    main()

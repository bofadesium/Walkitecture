"""Import a labeled floor plan dataset in YOLO format (for example a Roboflow Universe export) into the detector's dataset.

    python yolo_import.py SOURCE_DIR --inspect                     # list its class names and what they map to
    python yolo_import.py SOURCE_DIR OUT_DIR --prefix rf_allobj \\
        --license "CC BY 4.0" --credit "Floor Plan Rendering, Roboflow Universe" --url https://universe.roboflow.com/...

SOURCE_DIR is an unzipped "YOLOv8" (or YOLOv5/v11) export: a data.yaml with the class names and train/, valid/ and
test/ folders that each hold images/ and labels/. Box, polygon (segmentation) and oriented-box label lines are all
read; each becomes an axis-aligned box. Class names are matched to Walkitecture's furniture classes through ALIASES
(case, punctuation and trailing numbers ignored, so "Study Table", "sink2" and "Sofa_3P" all match); names that don't
match, such as doors, walls and room labels, are left out. Override or add a match with --map "Bedside drawer=nightstand",
or drop one with --map "Showcase Table=-".

Images keep their pixels and file type and are renamed PREFIX_SPLIT_NAME. Only images with at least one kept box are
copied. Each import adds a line to OUT_DIR/sources.jsonl (name, license, credit, URL, counts), which is what a
CC BY license asks you to keep, and writes OUT_DIR/data.yaml if there is none yet.

Partly labeled datasets teach the model that unlabeled furniture is background. Check with --inspect that the
dataset labels every piece of furniture it shows, or keep only datasets that label most of our classes.
"""

import argparse
import json
import re
import shutil
import sys
from collections import Counter
from datetime import date
from pathlib import Path

# Walkitecture classes, same order as backend/app/schemas/parse.FURNITURE_CATEGORIES.
CLASSES = ("bed", "chair", "sofa", "desk", "table", "closet", "toilet", "bathtub", "shower", "sink", "kitchen",
           "fridge", "cabinet", "dresser", "nightstand", "bookshelf")  # fmt: skip

# Normalised source class name -> our class. Room names ("kitchen", "bath", "bedroom", "library") are left out on
# purpose: in floor plan datasets they label areas, not furniture. So are mixed labels ("dinning table and chair").
ALIASES = {
    "bed": "bed", "single bed": "bed", "double bed": "bed", "queen bed": "bed", "king bed": "bed", "bunk bed": "bed",
    "crib": "bed", "baby crib": "bed",
    "chair": "chair", "armchair": "chair", "arm chair": "chair", "office chair": "chair", "dining chair": "chair",
    "lounge chair": "chair", "swivel chair": "chair",
    "sofa": "sofa", "couch": "sofa", "corner sofa": "sofa", "loveseat": "sofa", "love seat": "sofa",
    "sectional sofa": "sofa",
    "desk": "desk", "study table": "desk", "computer table": "desk", "computer desk": "desk", "private desk": "desk",
    "reading table": "desk", "writing desk": "desk", "office desk": "desk", "work desk": "desk", "study desk": "desk",
    "table": "table", "dining table": "table", "dinner table": "table", "dinning table": "table",
    "coffee table": "table", "center table": "table", "centre table": "table", "round table": "table",
    "meeting table": "table", "conference table": "table", "high table": "table",
    "closet": "closet", "wardrobe": "closet", "robes": "closet", "robe": "closet", "coat closet": "closet",
    "built in wardrobe": "closet",
    "toilet": "toilet", "wc": "toilet", "water closet": "toilet", "squat toilet": "toilet",
    "bathtub": "bathtub", "bath tub": "bathtub", "tub": "bathtub",
    "shower": "shower", "shower cab": "shower", "shower tray": "shower", "shower cabin": "shower",
    "sink": "sink", "wash basin": "sink", "washbasin": "sink", "basin": "sink", "double sink": "sink",
    "corner sink": "sink", "kitchen sink": "sink", "round sink": "sink",
    "gas stove": "kitchen", "stove": "kitchen", "oven stove": "kitchen", "cooktop": "kitchen", "hob": "kitchen",
    "kitchen counter": "kitchen", "counter top": "kitchen", "countertop": "kitchen",
    "fridge": "fridge", "refrigerator": "fridge", "refrigerater": "fridge", "freezer": "fridge",
    "commercial fridge": "fridge",
    "cabinet": "cabinet", "base cabinet": "cabinet", "wall cabinet": "cabinet", "tv cabinet": "cabinet",
    "tv unit": "cabinet", "storage cabinet": "cabinet",
    "dresser": "dresser", "chest of drawers": "dresser", "chest of drawer": "dresser", "drawer chest": "dresser",
    "nightstand": "nightstand", "night stand": "nightstand", "bedside table": "nightstand",
    "bedside drawer": "nightstand", "bedside cabinet": "nightstand", "night table": "nightstand",
    "bookshelf": "bookshelf", "book shelf": "bookshelf", "bookshelves": "bookshelf", "bookcase": "bookshelf",
    "book case": "bookshelf", "shelf": "bookshelf", "shelves": "bookshelf", "shelving": "bookshelf",
}  # fmt: skip
SPLITS = {"train": "train", "valid": "val", "val": "val", "test": "test"}
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".bmp", ".webp", ".tif", ".tiff"}


def normalise(name: str) -> str:
    """'Sofa_3P' -> 'sofa', 'sink2' -> 'sink', 'Study-Table' -> 'study table'."""
    words = re.sub(r"[^a-z0-9]+", " ", name.lower()).split()
    words = [re.sub(r"\d+$", "", w) for w in words if not re.fullmatch(r"\d+[a-z]?", w)]
    return " ".join(w for w in words if w)


def class_map(names: list[str], overrides: dict[str, str]) -> dict[int, str]:
    """Source class id -> our class name, for the ids that map to one."""
    over = {normalise(k): v for k, v in overrides.items()}
    out = {}
    for i, name in enumerate(names):
        key = normalise(name)
        ours = over.get(key, ALIASES.get(key))
        if ours and ours != "-":
            out[i] = ours
    return out


def read_names(source: Path) -> list[str]:
    import yaml

    yamls = sorted(source.glob("data.y*ml")) or sorted(source.glob("*.y*ml"))
    if not yamls:
        sys.exit(f"no data.yaml in {source}")
    names = yaml.safe_load(yamls[0].read_text())["names"]
    if isinstance(names, dict):  # {0: bed, 1: chair}
        names = [names[k] for k in sorted(names, key=int)]
    return [str(n) for n in names]


def box_of(values: list[float]) -> tuple[float, float, float, float] | None:
    """A YOLO label line's numbers (after the class) -> (cx, cy, w, h), all 0..1."""
    if len(values) == 4:
        cx, cy, w, h = values
        x0, y0, x1, y1 = cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2
    elif len(values) >= 6 and len(values) % 2 == 0:  # polygon or oriented box corners
        xs, ys = values[0::2], values[1::2]
        x0, y0, x1, y1 = min(xs), min(ys), max(xs), max(ys)
    else:
        return None
    x0, y0, x1, y1 = max(0.0, x0), max(0.0, y0), min(1.0, x1), min(1.0, y1)
    if x1 - x0 <= 0 or y1 - y0 <= 0:
        return None
    return (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0


def split_folders(source: Path):
    """(our split name, images dir, labels dir) for each split the export has."""
    for folder, ours in SPLITS.items():
        images, labels = source / folder / "images", source / folder / "labels"
        if images.is_dir() and labels.is_dir():
            yield ours, images, labels
    if (source / "images").is_dir() and (source / "labels").is_dir():  # images/train, labels/train layout
        for folder, ours in SPLITS.items():
            images, labels = source / "images" / folder, source / "labels" / folder
            if images.is_dir() and labels.is_dir():
                yield ours, images, labels


def write_data_yaml(out: Path) -> None:
    if (out / "data.yaml").exists():
        return
    names = "\n".join(f"  {i}: {c}" for i, c in enumerate(CLASSES))
    (out / "data.yaml").write_text(
        f"path: {out.resolve()}\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n{names}\n"
    )


def import_dataset(source: Path, out: Path, prefix: str, overrides: dict[str, str], force_split: str = "",
                   min_box: float = 0.002) -> tuple[Counter, Counter]:  # fmt: skip
    """Copy the images with mapped boxes and write their labels. Returns (boxes per class, images per split)."""
    mapping = class_map(read_names(source), overrides)
    boxes, images_per_split = Counter(), Counter()
    for split, images, labels in split_folders(source):
        split = force_split or split
        (out / "images" / split).mkdir(parents=True, exist_ok=True)
        (out / "labels" / split).mkdir(parents=True, exist_ok=True)
        for image in sorted(images.iterdir()):
            if image.suffix.lower() not in IMAGE_SUFFIXES:
                continue
            label = labels / f"{image.stem}.txt"
            if not label.exists():
                continue
            lines, counts = [], Counter()
            for raw in label.read_text().splitlines():
                parts = raw.split()
                if not parts or int(float(parts[0])) not in mapping:
                    continue
                box = box_of([float(v) for v in parts[1:]])
                if box is None or box[2] < min_box or box[3] < min_box:
                    continue
                ours = mapping[int(float(parts[0]))]
                lines.append(f"{CLASSES.index(ours)} " + " ".join(f"{v:.6f}" for v in box))
                counts[ours] += 1
            if not lines:
                continue
            name = f"{prefix}_{split}_{image.stem}"
            shutil.copyfile(image, out / "images" / split / f"{name}{image.suffix.lower()}")
            (out / "labels" / split / f"{name}.txt").write_text("\n".join(lines) + "\n")
            boxes.update(counts)
            images_per_split[split] += 1
    return boxes, images_per_split


def parse_map(items: list[str]) -> dict[str, str]:
    out = {}
    for item in items:
        name, _, ours = item.rpartition("=")
        if not name or (ours != "-" and ours not in CLASSES):
            sys.exit(f"--map wants 'source name=one of {', '.join(CLASSES)}' or 'source name=-', got {item!r}")
        out[name] = ours
    return out


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("source", type=Path)
    p.add_argument("out", type=Path, nargs="?")
    p.add_argument("--inspect", action="store_true", help="list class names and their matches, change nothing")
    p.add_argument("--prefix", help="file name prefix, one per source dataset (default: the folder name)")
    p.add_argument("--map", action="append", default=[], metavar="NAME=CLASS")
    p.add_argument("--split", default="", choices=["", "train", "val", "test"], help="put everything in one split")
    p.add_argument("--license", default="", help="the dataset's license, recorded in sources.jsonl")
    p.add_argument("--credit", default="", help="who to credit, recorded in sources.jsonl")
    p.add_argument("--url", default="")
    args = p.parse_args()
    overrides = parse_map(args.map)
    names = read_names(args.source)

    if args.inspect:
        mapping = class_map(names, overrides)
        seen = Counter()
        for _, _, labels in split_folders(args.source):
            for label in labels.glob("*.txt"):
                seen.update(int(float(ln.split()[0])) for ln in label.read_text().splitlines() if ln.strip())
        for i, name in enumerate(names):
            print(f"{i:>3} {name:<28} -> {mapping.get(i, '-'):<10} {seen[i]} boxes")
        return
    if args.out is None:
        sys.exit("OUT_DIR is required unless --inspect")
    if not args.license:
        print("warning: no --license given; check the dataset's terms before training on it", file=sys.stderr)
    prefix = re.sub(r"[^A-Za-z0-9]+", "_", args.prefix or args.source.name).strip("_")
    args.out.mkdir(parents=True, exist_ok=True)
    boxes, per_split = import_dataset(args.source, args.out, prefix, overrides, args.split)
    write_data_yaml(args.out)
    entry = {"prefix": prefix, "source": str(args.source), "url": args.url, "license": args.license,
             "credit": args.credit, "imported": date.today().isoformat(), "images": dict(per_split),
             "boxes": dict(boxes)}  # fmt: skip
    with (args.out / "sources.jsonl").open("a") as f:
        f.write(json.dumps(entry) + "\n")
    print(f"{sum(per_split.values())} images imported {dict(per_split)}; boxes per class: {dict(boxes)}")


if __name__ == "__main__":
    main()

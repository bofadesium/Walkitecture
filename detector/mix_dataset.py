"""Put YOLO datasets together for one training run, each with a share of its own, without copying images.

    python mix_dataset.py OUT_DIR PART [PART ...] [--test DIR] [--seed 0]

A PART is DIR[:SHARE[:PATTERN]]: that share (default 1) of the images in DIR/images/train and DIR/images/val whose
names match PATTERN (default all; "!synth*" means all but those), picked at random but the same every time. Round 3
used all real FloorPlanCAD drawings, about one generated plan per real one, and the shaded copies of both:

    python mix_dataset.py datasets/round3 'datasets/main:1:fpc_*' 'datasets/main:0.5:synth*' datasets/shaded

Writes OUT_DIR/train.txt and val.txt (absolute image paths: Ultralytics finds each label by putting /labels/ for
/images/ in the path), test.txt and data.yaml. The test split is DIR/images/test of --test (default: the first
part's DIR), all of it, so that test scores compare between rounds.
"""

import argparse
import fnmatch
import random
from collections import Counter
from pathlib import Path

from floorplancad_to_yolo import CLASSES


def matches(name: str, pattern: str) -> bool:
    """fnmatch, where a pattern that starts with ! matches all names but those."""
    return not fnmatch.fnmatch(name, pattern[1:]) if pattern.startswith("!") else fnmatch.fnmatch(name, pattern)


def parse_part(spec: str) -> tuple[Path, float, str]:
    directory, share, pattern = (spec.split(":", 2) + ["1", "*"])[:3]
    return Path(directory), float(share or 1), pattern or "*"


def images(directory: Path, split: str, share: float, pattern: str, seed: int) -> list[Path]:
    found = sorted(f.resolve() for f in (directory / "images" / split).glob("*.png") if matches(f.name, pattern))
    random.Random(f"{seed}:{directory.name}:{split}:{pattern}").shuffle(found)
    return sorted(found[: round(share * len(found))])


def mix(out: Path, parts: list[str], test: Path | None, seed: int) -> Counter:
    out.mkdir(parents=True, exist_ok=True)
    counts = Counter()
    for split in ("train", "val"):
        chosen: dict[Path, None] = {}  # ordered, and an image picked by two parts counts once
        for spec in parts:
            directory, share, pattern = parse_part(spec)
            for f in images(directory, split, share, pattern, seed):
                chosen.setdefault(f)
                counts[f"{split} {spec}"] += 1
        (out / f"{split}.txt").write_text("".join(f"{f}\n" for f in chosen))
        counts[split] = len(chosen)
    test_dir = test or parse_part(parts[0])[0]
    tests = sorted(f.resolve() for f in (test_dir / "images" / "test").glob("*.png"))
    (out / "test.txt").write_text("".join(f"{f}\n" for f in tests))
    counts["test"] = len(tests)
    names = "\n".join(f"  {i}: {c}" for i, c in enumerate(CLASSES))
    (out / "data.yaml").write_text(
        f"path: {out.resolve()}\ntrain: train.txt\nval: val.txt\ntest: test.txt\nnames:\n{names}\n"
    )
    return counts


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("out", type=Path)
    p.add_argument("parts", nargs="+", help="DIR[:SHARE[:PATTERN]]")
    p.add_argument("--test", type=Path, help="dataset whose images/test is the test split (default: the first part's)")
    p.add_argument("--seed", type=int, default=0)
    args = p.parse_args()
    for key, n in mix(args.out, args.parts, args.test, args.seed).items():
        print(f"{key}: {n}")


if __name__ == "__main__":
    main()

"""Build a YOLO furniture-detection dataset from a folder of DWG/DXF floor plans.

    uv run python scripts/make_detector_dataset.py PLANS_DIR OUT_DIR [--keep-empty]

Each drawing is parsed with the rule-based parser (no AI), rendered black on white at 40 px/m, cut into
1024 px tiles, and every furniture block the parser recognised becomes a labeled box. Drawings are split
train/val/test 80/10/10 by a hash of the file name, so tiles of one plan never land in two splits.
DWG files need LibreDWG's `dwg2dxf` on PATH. Writes OUT_DIR/data.yaml for Ultralytics YOLO and
OUT_DIR/report.json (per drawing: tiles, boxes per class, or why it was skipped).
"""

import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import Settings  # noqa: E402
from app.schemas.parse import ParseOptions  # noqa: E402
from app.services import detector_dataset as dd  # noqa: E402
from app.services.dxf_parser import ParseError, parse_dxf  # noqa: E402

SUFFIXES = {".dwg", ".dxf"}


def split_of(name: str) -> str:
    bucket = int(hashlib.sha1(name.encode()).hexdigest(), 16) % 10
    return "test" if bucket == 0 else "val" if bucket == 1 else "train"


def to_dxf(path: Path) -> bytes:
    if path.suffix.lower() == ".dxf":
        return path.read_bytes()
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "out.dxf"
        subprocess.run(["dwg2dxf", "-y", "-o", str(out), str(path)], capture_output=True, timeout=180)
        if not out.exists() or out.stat().st_size == 0:
            raise RuntimeError("dwg2dxf could not convert it")
        return out.read_bytes()


def process(path: Path, out_dir: Path, keep_empty: bool) -> dict:
    name = path.stem.replace(" ", "_")
    try:
        dxf = to_dxf(path)
        result = parse_dxf(dxf, ParseOptions(), Settings())
        samples = dd.samples_from_parse(name, dxf, result.building, result.stats, keep_empty=keep_empty)
    except (ParseError, RuntimeError, subprocess.TimeoutExpired) as exc:
        return {"file": path.name, "skipped": str(exc)}
    except Exception as exc:  # noqa: BLE001 - one bad drawing must not stop the batch
        return {"file": path.name, "skipped": f"{type(exc).__name__}: {exc}"}
    if not samples:
        return {"file": path.name, "skipped": "no recognised furniture"}
    split = split_of(name)
    counts = Counter()
    for s in samples:
        (out_dir / "images" / split / f"{s.name}.png").write_bytes(s.png)
        (out_dir / "labels" / split / f"{s.name}.txt").write_text(s.yolo())
        counts.update(dd.CLASSES[lb.cls] for lb in s.labels)
    return {"file": path.name, "split": split, "tiles": len(samples), "boxes": dict(counts)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("plans", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--keep-empty", action="store_true", help="also keep tiles without furniture (negatives)")
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()

    for split in ("train", "val", "test"):
        (args.out / "images" / split).mkdir(parents=True, exist_ok=True)
        (args.out / "labels" / split).mkdir(parents=True, exist_ok=True)
    files = sorted(p for p in args.plans.rglob("*") if p.suffix.lower() in SUFFIXES)
    report = []
    with ProcessPoolExecutor(args.jobs) as pool:
        futures = [pool.submit(process, f, args.out, args.keep_empty) for f in files]
        for n, fut in enumerate(as_completed(futures), 1):
            entry = fut.result()
            report.append(entry)
            status = entry.get("skipped") or f"{entry['tiles']} tiles"
            print(f"[{n}/{len(files)}] {entry['file']}: {status}")

    names = "\n".join(f"  {i}: {c}" for i, c in enumerate(dd.CLASSES))
    (args.out / "data.yaml").write_text(
        f"path: {args.out.resolve()}\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n{names}\n"
    )
    total = Counter()
    for e in report:
        total.update(e.get("boxes", {}))
    (args.out / "report.json").write_text(json.dumps({"boxes": dict(total), "drawings": report}, indent=2))
    used = sum(1 for e in report if "tiles" in e)
    print(f"{used} of {len(files)} drawings labeled; boxes per class: {dict(total)}")


if __name__ == "__main__":
    main()

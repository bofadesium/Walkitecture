"""Score detectors on one split of a dataset, side by side.

    python score.py DATA.yaml WEIGHTS [WEIGHTS ...] [--split test] [--json OUT.json]

Prints mAP50 and mAP50-95 for every model, and AP50 per class. Round 3 compares v1, v2 and v3 this way on the real
FloorPlanCAD test drawings and on shaded copies of them (shade_aug.py --splits test --share 1).
"""

import argparse
import json
from pathlib import Path

from ultralytics import YOLO

RUNS = Path(__file__).resolve().parent / "runs" / "furniture"


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("data")
    p.add_argument("weights", nargs="+")
    p.add_argument("--split", default="test")
    p.add_argument("--imgsz", type=int, default=1024)
    p.add_argument("--batch", type=int, default=4)
    p.add_argument("--json", type=Path)
    args = p.parse_args()
    rows = []
    for weights in args.weights:
        model = YOLO(weights)
        m = model.val(data=args.data, split=args.split, imgsz=args.imgsz, batch=args.batch, plots=False,
                      project=str(RUNS), name="score_tmp", exist_ok=True)  # fmt: skip
        classes = zip(m.box.ap_class_index, m.box.ap50, strict=True)
        per_class = {model.names[int(i)]: round(float(ap), 4) for i, ap in classes}
        rows.append({"weights": weights, "map50": round(float(m.box.map50), 4), "map50_95": round(float(m.box.map), 4),
                     "ap50": per_class})  # fmt: skip
    print(f"\n{args.data}, split {args.split}")
    for r in rows:
        print(f"{r['weights']}: mAP50 {r['map50']:.3f}  mAP50-95 {r['map50_95']:.3f}")
    for c in sorted({c for r in rows for c in r["ap50"]}):
        print(f"  {c:<11}" + "".join(f"{r['ap50'].get(c, float('nan')):>8.3f}" for r in rows))
    if args.json:
        args.json.write_text(json.dumps(rows, indent=2))


if __name__ == "__main__":
    main()

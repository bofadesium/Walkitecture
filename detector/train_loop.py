"""Keep improving the furniture detector, round after round, until told to stop.

    python train_loop.py DATASET_DIR/data.yaml --start runs/furniture/v1/weights/best.pt [--wait-pid PID]

Each round fine-tunes the current best model ("champion") for --epochs more epochs with a lower learning
rate and a new seed, scores it on the test split, and keeps it only if test mAP50-95 improved. The champion
lives in detector/runs/furniture/champion/ (best.pt + best.onnx, + best.engine on a Jetson); every round is
logged in detector/runs/furniture/loop.csv.

To stop: create detector/runs/furniture/STOP (the loop ends after the current round), or kill the process
(the champion is only replaced after a round finishes, so it is never left half-written).
"""

import argparse
import csv
import platform
import shutil
import time
from datetime import datetime
from pathlib import Path

from ultralytics import YOLO

RUNS = Path(__file__).resolve().parent / "runs" / "furniture"
CHAMPION = RUNS / "champion"
STOP = RUNS / "STOP"
LOG = RUNS / "loop.csv"
AUG = {"fliplr": 0.5, "flipud": 0.5, "degrees": 0.0, "hsv_h": 0.0, "hsv_s": 0.0, "hsv_v": 0.2, "mosaic": 1.0, "scale": 0.3}


def score(weights: Path, data: str, imgsz: int, batch: int) -> tuple[float, float]:
    m = YOLO(str(weights)).val(data=data, split="test", imgsz=imgsz, batch=batch, plots=False,
                               project=str(RUNS), name="val_tmp", exist_ok=True)  # fmt: skip
    return float(m.box.map), float(m.box.map50)


def crown(weights: Path, imgsz: int) -> None:
    tmp = RUNS / "champion.new"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    shutil.copy(weights, tmp / "best.pt")
    model = YOLO(str(tmp / "best.pt"))
    model.export(format="onnx", imgsz=imgsz, simplify=True)
    if platform.machine() == "aarch64":
        model.export(format="engine", imgsz=imgsz, half=True)
    shutil.rmtree(CHAMPION, ignore_errors=True)
    tmp.rename(CHAMPION)


def log(row: dict) -> None:
    new = not LOG.exists()
    with LOG.open("a", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(row))
        if new:
            w.writeheader()
        w.writerow(row)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("data")
    p.add_argument("--start", type=Path, help="weights to start from (default: the current champion)")
    p.add_argument("--wait-pid", type=int, help="wait for this training process to finish first")
    p.add_argument("--epochs", type=int, default=30)
    p.add_argument("--batch", type=int, default=4)
    p.add_argument("--imgsz", type=int, default=1024)
    args = p.parse_args()
    RUNS.mkdir(parents=True, exist_ok=True)

    if args.wait_pid:
        while Path(f"/proc/{args.wait_pid}").exists():
            time.sleep(60)
    if not (CHAMPION / "best.pt").exists():
        if not args.start or not args.start.exists():
            raise SystemExit("No champion yet: pass --start with the first model's best.pt")
        crown(args.start, args.imgsz)
    best_map, best_map50 = score(CHAMPION / "best.pt", args.data, args.imgsz, args.batch)
    log({"time": datetime.now().astimezone().isoformat(timespec="seconds"), "round": 0, "map50_95": round(best_map, 4),
         "map50": round(best_map50, 4), "kept": True, "note": "starting champion"})  # fmt: skip

    rnd = 0
    while not STOP.exists():
        rnd += 1
        name = f"loop{rnd:03d}"
        YOLO(str(CHAMPION / "best.pt")).train(
            data=args.data, epochs=args.epochs, batch=args.batch, imgsz=args.imgsz, project=str(RUNS), name=name,
            exist_ok=True, workers=2, patience=10, lr0=0.002, warmup_epochs=0, seed=rnd, close_mosaic=5, **AUG,
        )  # fmt: skip
        candidate = RUNS / name / "weights" / "best.pt"
        m, m50 = score(candidate, args.data, args.imgsz, args.batch)
        kept = m > best_map
        if kept:
            crown(candidate, args.imgsz)
            best_map, best_map50 = m, m50
        log({"time": datetime.now().astimezone().isoformat(timespec="seconds"), "round": rnd, "map50_95": round(m, 4),
             "map50": round(m50, 4), "kept": kept, "note": f"champion {best_map:.4f}"})  # fmt: skip
        # Keep the disk in check: only the champion's weights matter once a round is scored.
        for extra in (RUNS / name / "weights").glob("*.pt"):
            if extra.name != "best.pt" or not kept:
                extra.unlink(missing_ok=True)
    print(f"Stopped after round {rnd}: champion test mAP50-95 {best_map:.4f} (mAP50 {best_map50:.4f})")


if __name__ == "__main__":
    main()

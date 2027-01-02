"""Keep improving the furniture detector, round after round, until told to stop.

    python train_loop.py DATASET_DIR/data.yaml --start runs/furniture/v1/weights/best.pt [--wait-pid PID] [--resume]

Each round fine-tunes the current best model ("champion") for --epochs more epochs with a lower learning
rate (AdamW at 0.0002) and a new seed, and keeps it only if its validation mAP50-95 improved. The test split
is never used to choose a model, so its score (logged for every round) stays an honest estimate. The champion
lives in detector/runs/furniture/champion/ (best.pt + best.onnx, + best.engine on a Jetson); every round is
logged in detector/runs/furniture/loop.csv. Rounds are numbered on from the last one there (loop001, loop002, ...),
so the loop writes over none of them when it starts again.

Every training, score and export runs in a process of its own, which ends when it is done, so that the memory it
used is free for the next one. On a Jetson the GPU's memory is the computer's.

To stop: create detector/runs/furniture/STOP (the loop ends after the current round), or kill the process: the step
that runs ends with it (the champion is only replaced after a round finishes, so it is never left half-written). To
go on where a killed loop stopped, remove STOP and start it again with --resume: it first trains the round that was
cut short on from its last epoch, with the settings and optimizer state it had, and scores it.
"""

import argparse
import csv
import ctypes
import multiprocessing
import platform
import re
import shutil
import signal
import sys
import time
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any

RUNS = Path(__file__).resolve().parent / "runs" / "furniture"
CHAMPION = RUNS / "champion"
STOP = RUNS / "STOP"
LOG = RUNS / "loop.csv"
AUG = {"fliplr": 0.5, "flipud": 0.5, "degrees": 0.0, "hsv_h": 0.0, "hsv_s": 0.0, "hsv_v": 0.2, "mosaic": 1.0, "scale": 0.3}


def yolo(weights: Path) -> Any:
    """Ultralytics' YOLO model of these weights. It is imported here, so that only the steps load PyTorch, and not
    the loop that waits for them."""
    from ultralytics import YOLO

    return YOLO(str(weights))


def _step_begins() -> None:
    """Readies the process of a new step. On Linux, the kernel ends it when the loop's process ends, however that
    ends. And it starts processes of its own, such as PyTorch's data loaders, the way a program does by default:
    spawn is only how the loop starts its steps."""
    if sys.platform.startswith("linux"):
        ctypes.CDLL(None).prctl(1, signal.SIGTERM)  # 1 is PR_SET_PDEATHSIG
    multiprocessing.set_start_method(None, force=True)


def apart(step: Callable[..., Any], *args: Any) -> Any:
    """Runs a step that uses the GPU (a training, a score or an export) in a new process, and returns its result.
    On the Jetson, a round that was trained in the process that had just scored and exported the champion ran short
    of GPU memory in its validations; the round before it, trained in a process of its own, did not."""
    spawn = multiprocessing.get_context("spawn")
    with ProcessPoolExecutor(1, mp_context=spawn, initializer=_step_begins) as pool:
        return pool.submit(step, *args).result()


def score(weights: Path, data: str, imgsz: int, batch: int, split: str) -> tuple[float, float]:
    m = yolo(weights).val(data=data, split=split, imgsz=imgsz, batch=batch, plots=False,
                          project=str(RUNS), name="val_tmp", exist_ok=True)  # fmt: skip
    return float(m.box.map), float(m.box.map50)


def crown(weights: Path, imgsz: int) -> None:
    tmp = RUNS / "champion.new"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    shutil.copy(weights, tmp / "best.pt")
    model = yolo(tmp / "best.pt")
    model.export(format="onnx", imgsz=imgsz, simplify=True)
    if platform.machine() == "aarch64":
        try:  # TensorRT needs a lot of memory to build; the server only needs the ONNX file
            model.export(format="engine", imgsz=imgsz, half=True)
        except Exception as exc:  # noqa: BLE001 - a champion without an engine is still a champion
            print(f"TensorRT export failed, keeping the champion without it: {exc}")
    shutil.rmtree(CHAMPION, ignore_errors=True)
    tmp.rename(CHAMPION)


def log(row: dict) -> None:
    new = not LOG.exists()
    with LOG.open("a", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(row))
        if new:
            w.writeheader()
        w.writerow(row)


def number(run: Path) -> int | None:
    """A round's number, from the name of its folder (loop007 is 7); None for any other folder."""
    found = re.fullmatch(r"loop(\d+)", run.name)
    return int(found[1]) if found else None


def last_round() -> int:
    """The number of the last round in RUNS, 0 before the first one."""
    return max((n for run in RUNS.iterdir() if (n := number(run)) is not None), default=0)


def cut_short() -> Path | None:
    """The last round that ended before it was scored. Scoring a round deletes its last.pt, so it is the one
    that still has one."""
    left = [last.parents[1] for last in RUNS.glob("loop*/weights/last.pt") if number(last.parents[1]) is not None]
    return max(left, key=number, default=None)


def finish(run: Path) -> None:
    """Trains a round that was cut short on from its last epoch, with the settings and optimizer state it had.
    Ultralytics marks the checkpoint of a training that ended with epoch -1: such a round only needs its score."""
    model = yolo(run / "weights" / "last.pt")
    if model.ckpt.get("epoch", -1) >= 0:
        model.train(resume=True)


def train(name: str, rnd: int, args: argparse.Namespace) -> None:
    """Trains a new round: the champion, fine-tuned for --epochs more epochs with a seed of its own."""
    yolo(CHAMPION / "best.pt").train(
        data=args.data, epochs=args.epochs, batch=args.batch, imgsz=args.imgsz, project=str(RUNS), name=name,
        exist_ok=True, workers=2, patience=10, warmup_epochs=0, seed=rnd, close_mosaic=5, **AUG,
        # Named, because optimizer=auto ignores lr0 (it picked AdamW at 0.0005, the rate of a first training).
        optimizer="AdamW", lr0=0.0002,
    )  # fmt: skip


def settle(run: Path, rnd: int, best_map: float, args: argparse.Namespace) -> float:
    """Scores a trained round, crowns its best.pt if that beats the champion on the validation split, logs it and
    deletes the weights that aren't needed any more. Returns the champion's validation mAP50-95."""
    candidate = run / "weights" / "best.pt"
    m, _ = apart(score, candidate, args.data, args.imgsz, args.batch, "val")
    test, test50 = apart(score, candidate, args.data, args.imgsz, args.batch, "test")
    kept = m > best_map
    if kept:
        apart(crown, candidate, args.imgsz)
        best_map = m
    log({"time": datetime.now().astimezone().isoformat(timespec="seconds"), "round": rnd, "val_map50_95": round(m, 4),
         "test_map50_95": round(test, 4), "test_map50": round(test50, 4), "kept": kept,
         "note": f"champion val {best_map:.4f}"})  # fmt: skip
    # Keep the disk in check: only the champion's weights matter once a round is scored.
    for extra in (run / "weights").glob("*.pt"):
        if extra.name != "best.pt" or not kept:
            extra.unlink(missing_ok=True)
    return best_map


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser()
    p.add_argument("data")
    p.add_argument("--start", type=Path, help="weights to start from (default: the current champion)")
    p.add_argument("--wait-pid", type=int, help="wait for this training process to finish first")
    p.add_argument("--epochs", type=int, default=30)
    p.add_argument("--batch", type=int, default=4)
    p.add_argument("--imgsz", type=int, default=1024)
    p.add_argument("--resume", action="store_true", help="first finish the round that was cut short, and score it")
    args = p.parse_args(argv)
    RUNS.mkdir(parents=True, exist_ok=True)

    if args.wait_pid:
        while Path(f"/proc/{args.wait_pid}").exists():
            time.sleep(60)
    if not (CHAMPION / "best.pt").exists():
        if not args.start or not args.start.exists():
            raise SystemExit("No champion yet: pass --start with the first model's best.pt")
        apart(crown, args.start, args.imgsz)
    best_map, _ = apart(score, CHAMPION / "best.pt", args.data, args.imgsz, args.batch, "val")
    test, test50 = apart(score, CHAMPION / "best.pt", args.data, args.imgsz, args.batch, "test")
    log({"time": datetime.now().astimezone().isoformat(timespec="seconds"), "round": 0, "val_map50_95": round(best_map, 4),
         "test_map50_95": round(test, 4), "test_map50": round(test50, 4), "kept": True, "note": "starting champion"})  # fmt: skip

    rnd = last_round()
    if args.resume:
        if run := cut_short():
            apart(finish, run)
            best_map = settle(run, number(run), best_map, args)
        else:
            print("No round was cut short: starting a new one")
    while not STOP.exists():
        rnd += 1
        name = f"loop{rnd:03d}"
        apart(train, name, rnd, args)
        best_map = settle(RUNS / name, rnd, best_map, args)
    print(f"Stopped after round {rnd}: champion val mAP50-95 {best_map:.4f}; see loop.csv for its test score")


if __name__ == "__main__":
    main()

"""Train the floor plan furniture detector (Ultralytics YOLO) and export it for inference.

    python train.py DATASET_DIR/data.yaml [--model yolo11s.pt] [--epochs 100] [--batch 4] [--imgsz 1024]

Defaults fit a Jetson Orin Nano (8 GB shared memory). Writes detector/runs/furniture/<name>/ with weights/best.pt,
then exports best.onnx (for the Walkitecture server) and, on a Jetson, best.engine (TensorRT FP16),
and prints mAP per furniture class on the test split.
"""

import argparse
import platform
from pathlib import Path

from ultralytics import YOLO

# Absolute, so a machine-wide Ultralytics `runs_dir` setting (e.g. from another project) can't move the output.
RUNS = Path(__file__).resolve().parent / "runs" / "furniture"


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("data")
    p.add_argument("--model", default="yolo11s.pt")
    p.add_argument("--epochs", type=int, default=100)
    p.add_argument("--batch", type=int, default=4)
    p.add_argument("--imgsz", type=int, default=1024)
    p.add_argument("--name", default="v1")
    p.add_argument("--workers", type=int, default=2)
    args = p.parse_args()

    model = YOLO(args.model)
    model.train(
        data=args.data, epochs=args.epochs, batch=args.batch, imgsz=args.imgsz, project=str(RUNS),
        name=args.name, workers=args.workers, patience=20, cache=False, amp=True,
        # Floor plans are top-down line drawings: flips and 90-degree turns are all valid views,
        # colour changes are not (inputs are greyscale), and mosaic helps with small symbols.
        fliplr=0.5, flipud=0.5, degrees=0.0, hsv_h=0.0, hsv_s=0.0, hsv_v=0.2, mosaic=1.0, scale=0.3,
    )  # fmt: skip
    best = YOLO(str(RUNS / args.name / "weights" / "best.pt"))
    # Named, like the training above: without project=, Ultralytics saves into its global runs_dir, which on
    # the Jetson belongs to another project.
    metrics = best.val(data=args.data, split="test", imgsz=args.imgsz, batch=args.batch, project=str(RUNS),
                       name=f"{args.name}-test", exist_ok=True)  # fmt: skip
    print(f"test mAP50 {metrics.box.map50:.3f}  mAP50-95 {metrics.box.map:.3f}")
    for i, ap in zip(metrics.box.ap_class_index, metrics.box.maps[metrics.box.ap_class_index], strict=True):
        print(f"  {best.names[int(i)]:<12} mAP50-95 {ap:.3f}")
    best.export(format="onnx", imgsz=args.imgsz, dynamic=False, simplify=True)
    if platform.machine() == "aarch64":  # Jetson: TensorRT engine for fast on-device inference
        best.export(format="engine", imgsz=args.imgsz, half=True)


if __name__ == "__main__":
    main()

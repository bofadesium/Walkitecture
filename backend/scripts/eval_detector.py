"""Score furniture detectors on hand-labeled plan pictures, the way an upload runs them.

    uv run python scripts/eval_detector.py ../detector/eval/floor-plan-darkmode.json \
        --model ../detector/models/furniture-v1.onnx ../detector/models/furniture-v2.onnx [--draw OUT_DIR] [--json OUT]

Each picture is read as an upload is (raster_plan.parse_image), and each model sees it as on the server
(furniture_detector.detect_in_plan: clean and straight, at the size that the model knows furniture in, in
1024 px tiles, with the server's minimum score). app.services.detector_eval scores the boxes: per class, the
objects found and missed, and the boxes that are wrong. --draw writes each picture with the boxes: green
found, red wrong, orange missed.
"""

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

import cv2  # noqa: E402

from app.config import Settings  # noqa: E402
from app.schemas.parse import ParseOptions  # noqa: E402
from app.services import detector_eval, furniture_detector, plan_image, raster_plan  # noqa: E402

GREEN, RED, ORANGE = (60, 170, 60), (40, 40, 220), (0, 150, 255)  # BGR


def furniture_in(gray, plan, settings: Settings) -> list[furniture_detector.Detection]:
    """What an upload finds, as boxes in the picture's pixels."""
    boxes = []
    for kind, x0, y0, x1, y1, sure in furniture_detector.detect_in_plan(gray, plan.building, plan.stats, settings):
        xs, ys = zip(*raster_plan.in_picture(plan.stats, [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]), strict=True)
        boxes.append((kind, min(xs), min(ys), max(xs), max(ys), sure))
    return boxes


def draw(gray, score: detector_eval.Score, out: Path) -> None:
    img = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    for o in score.missed_objects:
        x0, y0, x1, y1 = map(round, o.box)
        cv2.rectangle(img, (x0, y0), (x1, y1), ORANGE, 2)
        cv2.putText(img, o.category, (x0, max(10, y0 - 3)), cv2.FONT_HERSHEY_SIMPLEX, 0.35, ORANGE, 1)
    for det, o in score.matches:
        x0, y0, x1, y1 = map(round, det[1:5])
        color = GREEN if o is not None else RED
        cv2.rectangle(img, (x0, y0), (x1, y1), color, 2)
        cv2.putText(img, f"{det[0]} {det[5]:.2f}", (x0, max(10, y0 - 3)), cv2.FONT_HERSHEY_SIMPLEX, 0.35, color, 1)
    cv2.imwrite(str(out), img)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("labels", type=Path, nargs="+", help="label files such as detector/eval/*.json")
    p.add_argument("--model", type=Path, nargs="+", default=[ROOT / "detector" / "models" / "furniture-v1.onnx"])
    p.add_argument("--min-score", type=float, help="default: the server's DETECTOR_MIN_SCORE")
    p.add_argument("--draw", type=Path, help="folder for the pictures with their boxes")
    p.add_argument("--json", type=Path, help="write the scores here")
    args = p.parse_args()
    pictures = []
    for labels in args.labels:
        image, objects = detector_eval.load_labels(labels)
        gray = plan_image.load((ROOT / image).read_bytes())
        pictures.append((image, objects, gray, raster_plan.parse_image(gray, ParseOptions(), Settings())))
    results = []
    for model in args.model:
        settings = Settings(detector_model_path=str(model.resolve()))
        if args.min_score is not None:
            settings.detector_min_score = args.min_score
        for image, objects, gray, plan in pictures:
            score = detector_eval.score(furniture_in(gray, plan, settings), objects)
            print(f"\n{model.name} on {image}\n{score.table()}")
            results.append({"model": model.name, "image": image, **score.summary()})
            if args.draw:
                args.draw.mkdir(parents=True, exist_ok=True)
                draw(gray, score, args.draw / f"{model.stem}--{Path(image).stem}.png")
    if args.json:
        args.json.write_text(json.dumps(results, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())

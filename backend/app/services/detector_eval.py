"""Score the furniture detector on hand-labeled plan pictures (detector/eval/*.json), the way the app runs it.

A label file lists the furniture in one picture, in that picture's pixels:

    {"image": "examples/floor-plan-darkmode.png",
     "objects": [{"class": "bed", "box": [x0, y0, x1, y1]},
                 {"class": "chair", "also": ["sofa"], "box": [...]},   # an armchair may come out as either
                 {"ignore": true, "box": [...]}]}                     # e.g. a kitchen island: neither right nor wrong

A detection is right when it overlaps a not yet matched object of its class (or one of its "also" classes) by
IoU >= 0.5, best scores first. A detection that is not right but lies mostly (>= 50% of its area) on an "ignore"
box is left out. Every other detection is wrong, and every object left unmatched is missed.
"""

import json
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from app.config import Settings
from app.services import furniture_detector, raster_plan
from app.services.dxf_parser import ParseResult

IOU = 0.5
IGNORE_SHARE = 0.5

Box = tuple[float, float, float, float]


@dataclass
class Labeled:
    category: str | None  # None: an ignore box
    box: Box
    also: tuple[str, ...] = ()

    def accepts(self, category: str) -> bool:
        return self.category is not None and (category == self.category or category in self.also)


@dataclass
class Score:
    """Per class: objects, right, wrong (detections of that class that match nothing), missed."""

    objects: Counter = field(default_factory=Counter)
    right: Counter = field(default_factory=Counter)
    wrong: Counter = field(default_factory=Counter)
    missed: Counter = field(default_factory=Counter)
    ignored: int = 0
    matches: list[tuple[tuple, Labeled | None]] = field(default_factory=list)  # (detection, object or None)
    missed_objects: list[Labeled] = field(default_factory=list)

    @property
    def precision(self) -> float:
        found = sum(self.right.values()) + sum(self.wrong.values())
        return sum(self.right.values()) / found if found else 0.0

    @property
    def recall(self) -> float:
        total = sum(self.objects.values())
        return sum(self.right.values()) / total if total else 0.0

    def table(self) -> str:
        rows = [f"{'class':<11} {'objects':>7} {'right':>5} {'missed':>6} {'wrong':>5}"]
        for c in sorted(set(self.objects) | set(self.wrong)):
            rows.append(f"{c:<11} {self.objects[c]:>7} {self.right[c]:>5} {self.missed[c]:>6} {self.wrong[c]:>5}")
        rows.append(
            f"{'all':<11} {sum(self.objects.values()):>7} {sum(self.right.values()):>5} "
            f"{sum(self.missed.values()):>6} {sum(self.wrong.values()):>5}"
        )
        rows.append(f"precision {self.precision:.2f}, recall {self.recall:.2f}, {self.ignored} on ignore boxes")
        return "\n".join(rows)

    def summary(self) -> dict:
        classes = sorted(set(self.objects) | set(self.wrong))
        return {
            "precision": round(self.precision, 3),
            "recall": round(self.recall, 3),
            "ignored": self.ignored,
            "classes": {
                c: {
                    "objects": self.objects[c],
                    "right": self.right[c],
                    "missed": self.missed[c],
                    "wrong": self.wrong[c],
                }
                for c in classes
            },
        }


def furniture_in(gray: np.ndarray, plan: ParseResult, settings: Settings) -> list[tuple]:
    """What an upload finds in the picture that `plan` was read from, as boxes in the picture's pixels."""
    boxes = []
    for kind, x0, y0, x1, y1, sure in furniture_detector.detect_in_plan(gray, plan.building, plan.stats, settings):
        xs, ys = zip(*raster_plan.in_picture(plan.stats, [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]), strict=True)
        boxes.append((kind, min(xs), min(ys), max(xs), max(ys), sure))
    return boxes


def load_labels(path: Path) -> tuple[str, list[Labeled]]:
    """The picture's path (relative to the repo root) and its labeled objects."""
    data = json.loads(path.read_text())
    objects = [
        Labeled(None if o.get("ignore") else o["class"], tuple(map(float, o["box"])), tuple(o.get("also", ())))
        for o in data["objects"]
    ]
    return data["image"], objects


def iou(a: Box, b: Box) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def share_inside(a: Box, b: Box) -> float:
    """How much of box a lies inside box b."""
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    area = (a[2] - a[0]) * (a[3] - a[1])
    return ix * iy / area if area > 0 else 0.0


def score(detections: list[tuple], objects: list[Labeled]) -> Score:
    """detections: (category, x0, y0, x1, y1, score), in the pixels that the labels are in."""
    s = Score()
    targets = [o for o in objects if o.category is not None]
    ignores = [o for o in objects if o.category is None]
    for o in targets:
        s.objects[o.category] += 1
    taken: set[int] = set()
    for det in sorted(detections, key=lambda d: -d[5]):
        category, box = det[0], tuple(det[1:5])
        best, best_iou = None, IOU
        for i, o in enumerate(targets):
            if i not in taken and o.accepts(category) and (v := iou(box, o.box)) >= best_iou:
                best, best_iou = i, v
        if best is not None:
            taken.add(best)
            s.right[targets[best].category] += 1
            s.matches.append((det, targets[best]))
        elif any(share_inside(box, o.box) >= IGNORE_SHARE for o in ignores):
            s.ignored += 1
        else:
            s.wrong[category] += 1
            s.matches.append((det, None))
    for i, o in enumerate(targets):
        if i not in taken:
            s.missed[o.category] += 1
            s.missed_objects.append(o)
    return s

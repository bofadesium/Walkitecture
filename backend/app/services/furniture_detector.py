"""Find furniture in a floor plan image with the trained YOLO detector (detector/README.md), via ONNX Runtime.

The models were trained on black-on-white plans in 1024 px tiles (line drawings, and since v3 shaded plans
too), so a plan of any size is cut into overlapping 1024 px tiles, each tile is detected separately, and the
boxes are merged per class with non-maximum suppression. Where boxes of two classes cover the same spot, only
the best stays (one_per_object). Output boxes are in the input image's pixels, ready for
raster_plan.parse_image.

The model is detector/models/furniture-v3.onnx unless DETECTOR_MODEL_PATH names another. Returns [] when it
is empty or the file is missing: image plans still build, only without detected furniture.
"""

import logging
from functools import lru_cache
from pathlib import Path

import numpy as np

from app.config import Settings
from app.schemas.parse import FURNITURE_CATEGORIES

logger = logging.getLogger(__name__)

TILE = 1024
OVERLAP = 192
NMS_IOU = 0.5
SAME_OBJECT_IOU = 0.8

Detection = tuple[str, float, float, float, float, float]  # category, x0, y0, x1, y1, score


@lru_cache(maxsize=2)
def _session(path: str):
    import onnxruntime as ort

    return ort.InferenceSession(path, providers=["CPUExecutionProvider"])


def model_available(settings: Settings) -> bool:
    return bool(settings.detector_model_path) and Path(settings.detector_model_path).is_file()


def _starts(length: int) -> list[int]:
    if length <= TILE:
        return [0]
    step = TILE - OVERLAP
    return [*range(0, length - TILE, step), length - TILE]


def _decode(raw: np.ndarray, min_score: float) -> np.ndarray:
    """YOLOv8/11 ONNX output (1, 4 + classes, anchors) -> rows of (x0, y0, x1, y1, score, class)."""
    preds = raw[0].T  # (anchors, 4 + classes)
    scores = preds[:, 4:]
    cls = scores.argmax(axis=1)
    best = scores[np.arange(len(cls)), cls]
    keep = best >= min_score
    if not keep.any():
        return np.zeros((0, 6), dtype=np.float32)
    cx, cy, w, h = preds[keep, 0], preds[keep, 1], preds[keep, 2], preds[keep, 3]
    return np.stack([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2, best[keep], cls[keep]], axis=1)


def _suppress(rows: np.ndarray, iou: float) -> list[np.ndarray]:
    """Best box first; a box that overlaps one already kept by IoU >= iou is dropped."""
    out = []
    r = rows[np.argsort(-rows[:, 4])]
    while len(r):
        top, r = r[0], r[1:]
        out.append(top)
        if not len(r):
            break
        ix0, iy0 = np.maximum(top[0], r[:, 0]), np.maximum(top[1], r[:, 1])
        ix1, iy1 = np.minimum(top[2], r[:, 2]), np.minimum(top[3], r[:, 3])
        inter = np.clip(ix1 - ix0, 0, None) * np.clip(iy1 - iy0, 0, None)
        area = (top[2] - top[0]) * (top[3] - top[1]) + (r[:, 2] - r[:, 0]) * (r[:, 3] - r[:, 1]) - inter
        r = r[inter / np.maximum(area, 1e-9) < iou]
    return out


def nms(rows: np.ndarray, iou: float = NMS_IOU) -> np.ndarray:
    """Per-class non-maximum suppression on rows of (x0, y0, x1, y1, score, class)."""
    out = [kept for c in (np.unique(rows[:, 5]) if len(rows) else []) for kept in _suppress(rows[rows[:, 5] == c], iou)]
    return np.array(out, dtype=np.float32).reshape(-1, 6)


def one_per_object(rows: np.ndarray, iou: float = SAME_OBJECT_IOU) -> np.ndarray:
    """Where boxes of two classes cover the same spot (IoU >= iou), keep the best one. The model was unsure what
    the piece is, a sofa or a bed, and the plan should get one piece there, not two inside each other. Different
    pieces don't overlap that much in a plan: a chair under a table or a sink in a counter covers a small part
    of it. On examples/floor-plan-darkmode.png, v3 put a bed on a sofa and on a table, both at IoU 0.98."""
    return np.array(_suppress(rows, iou) if len(rows) else [], dtype=np.float32).reshape(-1, 6)


def detect_in_tiles(gray: np.ndarray, run_tile, min_score: float) -> list[Detection]:
    """Tile `gray` (H x W uint8), call run_tile(tile float32 1x3x1024x1024) -> raw model output, merge."""
    h, w = gray.shape
    rows = []
    for ty in _starts(h):
        for tx in _starts(w):
            crop = gray[ty : ty + TILE, tx : tx + TILE]
            tile = np.full((TILE, TILE), 255, dtype=np.uint8)  # pad with white paper
            tile[: crop.shape[0], : crop.shape[1]] = crop
            x = np.repeat((tile.astype(np.float32) / 255.0)[None, None], 3, axis=1)
            found = _decode(run_tile(x), min_score)
            if len(found):
                found[:, [0, 2]] += tx
                found[:, [1, 3]] += ty
                rows.append(found)
    if not rows:
        return []
    merged = one_per_object(nms(np.concatenate(rows)))
    out = []
    for x0, y0, x1, y1, score, c in merged:
        x0, y0, x1, y1 = max(0.0, x0), max(0.0, y0), min(float(w), x1), min(float(h), y1)
        if x1 > x0 and y1 > y0 and int(c) < len(FURNITURE_CATEGORIES):
            out.append((FURNITURE_CATEGORIES[int(c)], float(x0), float(y0), float(x1), float(y1), float(score)))
    return out


def as_paper(gray: np.ndarray) -> np.ndarray:
    """Dark lines on light paper, as the model was trained on: a dark-mode plan (mostly dark) is inverted.
    On examples/floor-plan-darkmode.png this cuts the boxes from 21 to 7 (v1) and from 46 to 5 (v2): the
    extra ones were on the lettering."""
    return 255 - gray if float(gray.mean()) < 128 else gray


def detect_furniture(gray: np.ndarray, settings: Settings) -> list[Detection]:
    """Furniture boxes in image pixels, best first; [] without a model."""
    if not model_available(settings):
        return []
    session = _session(settings.detector_model_path)
    name = session.get_inputs()[0].name
    return detect_in_tiles(as_paper(gray), lambda x: session.run(None, {name: x})[0], settings.detector_min_score)

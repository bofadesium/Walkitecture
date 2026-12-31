"""Find furniture in a floor plan image with the trained YOLO detector (detector/README.md), via ONNX Runtime.

The model was trained on black-on-white line drawings in 1024 px tiles, so a plan of any size is cut into
overlapping 1024 px tiles, each tile is detected separately, and the boxes are merged per class with
non-maximum suppression. What the edge of a tile cuts in two counts only if no other tile shows more of it.
Output boxes are in the input image's pixels.

It only knows furniture at about the size it was trained with, SEEN_AT pixels per meter: in a picture with 40 it
finds next to nothing. So `detect_in_plan` shows it the plan at that size, clean and straight, once the walls and
the scale are known.

The model is detector/models/furniture-v1.onnx unless DETECTOR_MODEL_PATH names another. Returns [] when it
is empty or the file is missing: image plans still build, only without detected furniture.
"""

import logging
from functools import lru_cache
from pathlib import Path

import numpy as np

from app.config import Settings
from app.schemas.building import Building
from app.schemas.parse import FURNITURE_CATEGORIES
from app.services import plan_images, raster_plan

logger = logging.getLogger(__name__)

TILE = 1024
OVERLAP = 192
EDGE = 3  # px: a box that ends so close to the edge of a tile may go on beyond it
NMS_IOU = 0.5
SAME = 0.6  # of the smaller one of two boxes: so much of it is inside the other one, if both are the same object
SEEN_AT = 90.0  # pixels per meter
LONGEST = 6000.0  # px: a building of more than 67 m is shown smaller, to be done in time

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


def nms(rows: np.ndarray, iou: float = NMS_IOU) -> np.ndarray:
    """Per-class non-maximum suppression on rows of (x0, y0, x1, y1, score, class). A box that lies mostly inside a
    better one of its class, or around it, is the same object."""
    out = []
    for c in np.unique(rows[:, 5]) if len(rows) else []:
        r = rows[rows[:, 5] == c]
        r = r[np.argsort(-r[:, 4])]
        while len(r):
            top, r = r[0], r[1:]
            out.append(top)
            if not len(r):
                break
            ix0, iy0 = np.maximum(top[0], r[:, 0]), np.maximum(top[1], r[:, 1])
            ix1, iy1 = np.minimum(top[2], r[:, 2]), np.minimum(top[3], r[:, 3])
            inter = np.clip(ix1 - ix0, 0, None) * np.clip(iy1 - iy0, 0, None)
            own, others = (top[2] - top[0]) * (top[3] - top[1]), (r[:, 2] - r[:, 0]) * (r[:, 3] - r[:, 1])
            r = r[(inter < iou * (own + others - inter)) & (inter < SAME * np.minimum(own, others))]
    return np.array(out, dtype=np.float32).reshape(-1, 6)


def _without_halves(rows: np.ndarray, cut: np.ndarray) -> np.ndarray:
    """Without the boxes that the edge of a tile has cut off, where another tile shows the whole object."""
    keep = np.ones(len(rows), bool)
    for i in np.flatnonzero(cut):
        x0, y0, x1, y1, _, c = rows[i]
        whole = rows[~cut & (rows[:, 5] == c)]
        wide = np.minimum(x1, whole[:, 2]) - np.maximum(x0, whole[:, 0])
        high = np.minimum(y1, whole[:, 3]) - np.maximum(y0, whole[:, 1])
        shared = np.clip(wide, 0, None) * np.clip(high, 0, None)
        keep[i] = not np.any(shared >= SAME * (x1 - x0) * (y1 - y0))
    return rows[keep]


def detect_in_tiles(gray: np.ndarray, run_tile, min_score: float) -> list[Detection]:
    """Tile `gray` (H x W uint8), call run_tile(tile float32 1x3x1024x1024) -> raw model output, merge."""
    h, w = gray.shape
    rows, cut = [], []
    for ty in _starts(h):
        for tx in _starts(w):
            crop = gray[ty : ty + TILE, tx : tx + TILE]
            tile = np.full((TILE, TILE), 255, dtype=np.uint8)  # pad with white paper
            tile[: crop.shape[0], : crop.shape[1]] = crop
            x = np.repeat((tile.astype(np.float32) / 255.0)[None, None], 3, axis=1)
            found = _decode(run_tile(x), min_score)
            if len(found):
                left, top, right, bottom = found[:, :4].T
                cut.append(
                    (left <= EDGE) & (tx > 0) | (right >= TILE - EDGE) & (tx + TILE < w)
                    | (top <= EDGE) & (ty > 0) | (bottom >= TILE - EDGE) & (ty + TILE < h)
                )  # fmt: skip
                found[:, [0, 2]] += tx
                found[:, [1, 3]] += ty
                rows.append(found)
    if not rows:
        return []
    merged = nms(_without_halves(np.concatenate(rows), np.concatenate(cut)))
    out = []
    for x0, y0, x1, y1, score, c in merged:
        x0, y0, x1, y1 = max(0.0, x0), max(0.0, y0), min(float(w), x1), min(float(h), y1)
        if x1 > x0 and y1 > y0 and int(c) < len(FURNITURE_CATEGORIES):
            out.append((FURNITURE_CATEGORIES[int(c)], float(x0), float(y0), float(x1), float(y1), float(score)))
    return out


def detect_furniture(gray: np.ndarray, settings: Settings) -> list[Detection]:
    """Furniture boxes in image pixels, best first per class; [] without a model. `gray`: dark lines on white paper."""
    if not model_available(settings):
        return []
    session = _session(settings.detector_model_path)
    name = session.get_inputs()[0].name
    return detect_in_tiles(gray, lambda x: session.run(None, {name: x})[0], settings.detector_min_score)


def detect_in_plan(gray: np.ndarray, building: Building, stats: dict, settings: Settings) -> list[Detection]:
    """The furniture in the picture that raster_plan.parse_image made `building` and `stats` from. The boxes are in plan
    meters: from the lower left to the upper right corner."""
    crop = plan_images.crop_to(building)
    if crop is None:
        return []
    x0, y0, x1, y1 = crop
    ppm = min(SEEN_AT, LONGEST / max(x1 - x0, y1 - y0))
    found = detect_furniture(raster_plan.cut_out(gray, stats, crop, ppm), settings)
    return [
        (kind, x0 + left / ppm, y1 - bottom / ppm, x0 + right / ppm, y1 - top / ppm, score)
        for kind, left, top, right, bottom, score in found
    ]

"""Find furniture in a floor plan image with the trained YOLO detector (detector/README.md), via ONNX Runtime.

The models were trained on black-on-white plans in 1024 px tiles (line drawings, and since v3 shaded plans
too), so a plan of any size is cut into overlapping 1024 px tiles, each tile is detected separately, and the
boxes are merged per class with non-maximum suppression. A piece that a tile's edge cuts in two is one piece
(join_cut), and where boxes of two classes cover the same spot, only the best stays (one_per_object). Output
boxes are in the input image's pixels.

They only know furniture at about the size they were trained with, SEEN_AT pixels per meter: in a picture with 40, v1
finds next to nothing. So `detect_in_plan` shows them the plan at that size, clean and straight, once the walls and the
scale are known. And what they see in the walls is left out: v3 takes the dark ends of walls beside windows for shelves.

The model is detector/models/furniture-v4.onnx unless DETECTOR_MODEL_PATH names another. Returns [] when it
is empty or the file is missing: image plans still build, only without detected furniture.
"""

import logging
import math
from functools import lru_cache
from pathlib import Path

import numpy as np

from app.config import Settings
from app.schemas.building import Building, Wall
from app.schemas.parse import FURNITURE_CATEGORIES
from app.services import plan_images, raster_plan
from app.services.furniture_catalog import FRIDGE_MIN

logger = logging.getLogger(__name__)

TILE = 1024
OVERLAP = 192
NMS_IOU = 0.5
SAME = 0.6  # of the smaller one of two boxes: so much of it is inside the other one, if both are the same object
SAME_OBJECT_IOU = 0.8
EDGE = 6  # px: a box this close to a tile's edge inside the picture is cut by it
CUT_SHARE = 0.5  # a cut box that another tile's box of its class covers this much is the same piece
SEEN_AT = 80.0  # pixels per meter
LONGEST = 6000.0  # px: a building of more than 75 m is shown smaller, to be done in time
IN_WALLS = 0.6  # of a box: with more of it in the walls, it is a part of them. Real furniture has less than 0.2 there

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


def _suppress(rows: np.ndarray, iou: float, inside: float | None = None) -> list[np.ndarray]:
    """Best box first; a box that overlaps one already kept by IoU >= iou is dropped, and so is one if `inside` of the
    smaller one of both, or more, is inside the other."""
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
        own, others = (top[2] - top[0]) * (top[3] - top[1]), (r[:, 2] - r[:, 0]) * (r[:, 3] - r[:, 1])
        same = inter >= iou * np.maximum(own + others - inter, 1e-9)
        if inside is not None:
            same |= inter >= inside * np.maximum(np.minimum(own, others), 1e-9)
        r = r[~same]
    return out


def nms(rows: np.ndarray, iou: float = NMS_IOU) -> np.ndarray:
    """Per-class non-maximum suppression on rows of (x0, y0, x1, y1, score, class, ...). A box that lies mostly inside
    a better one of its class, or around it, is the same object."""
    classes = np.unique(rows[:, 5]) if len(rows) else []
    out = [kept for c in classes for kept in _suppress(rows[rows[:, 5] == c], iou, SAME)]
    return np.array(out, dtype=np.float32).reshape(-1, rows.shape[1])


def cut_by_edges(rows: np.ndarray, tx: int, ty: int, w: int, h: int) -> np.ndarray:
    """1 for each box (in image pixels) that touches an edge of the tile at (tx, ty) that lies inside the
    w x h picture: the tile saw only part of that piece. 0 for the others."""
    cut = np.zeros(len(rows), dtype=bool)
    if tx > 0:
        cut |= rows[:, 0] <= tx + EDGE
    if ty > 0:
        cut |= rows[:, 1] <= ty + EDGE
    if tx + TILE < w:
        cut |= rows[:, 2] >= tx + TILE - EDGE
    if ty + TILE < h:
        cut |= rows[:, 3] >= ty + TILE - EDGE
    return cut.astype(np.float32)


def join_cut(rows: np.ndarray, share: float = CUT_SHARE) -> np.ndarray:
    """Rows of (x0, y0, x1, y1, score, class, cut, tile). A box that its tile's edge cuts (cut = 1) is the part of
    a piece that this tile saw. Where a box of the same class from another tile covers at least `share` of it,
    the two are one piece: that box grows to cover both, with its own score, and the cut one goes. nms keeps
    both where they overlap too little, or keeps the part where it scores better: on
    examples/floor-plan-darkmode.png, v4 saw a bed whole in the upper tile and its lower half in the lower one,
    and the plan had two beds there."""
    rows = rows.copy()
    keep = np.ones(len(rows), dtype=bool)
    area = (rows[:, 2] - rows[:, 0]) * (rows[:, 3] - rows[:, 1])
    for i in np.argsort(area, kind="stable"):  # the smallest parts first
        if not rows[i, 6]:
            continue
        a = rows[i]
        others = keep & (rows[:, 5] == a[5]) & (rows[:, 7] != a[7])
        others[i] = False
        if not others.any():
            continue
        ix = np.clip(np.minimum(a[2], rows[:, 2]) - np.maximum(a[0], rows[:, 0]), 0, None)
        iy = np.clip(np.minimum(a[3], rows[:, 3]) - np.maximum(a[1], rows[:, 1]), 0, None)
        covered = np.where(others, ix * iy / max(float(area[i]), 1e-9), -1.0)
        j = int(np.lexsort((area, covered))[-1])  # covers most of it; of those, the largest
        if covered[j] < share:
            continue
        b = rows[j]
        b[:4] = min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])
        area[j] = (b[2] - b[0]) * (b[3] - b[1])
        keep[i] = False
    return rows[keep]


def one_per_object(rows: np.ndarray, iou: float = SAME_OBJECT_IOU) -> np.ndarray:
    """Where boxes of two classes cover the same spot (IoU >= iou), keep the best one. The model was unsure what
    the piece is, a sofa or a bed, and the plan should get one piece there, not two inside each other. Different
    pieces don't overlap that much in a plan: a chair under a table or a sink in a counter covers a small part
    of it. On examples/floor-plan-darkmode.png, v3 put a bed on a sofa and on a table, both at IoU 0.98."""
    return np.array(_suppress(rows, iou) if len(rows) else [], dtype=np.float32).reshape(-1, rows.shape[1])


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
            found = nms(_decode(run_tile(x), min_score))  # one box per piece this tile saw
            if len(found):
                found[:, [0, 2]] += tx
                found[:, [1, 3]] += ty
                rows.append(np.column_stack([found, cut_by_edges(found, tx, ty, w, h), np.full(len(found), len(rows))]))
    if not rows:
        return []
    merged = one_per_object(nms(join_cut(np.concatenate(rows))))
    out = []
    for x0, y0, x1, y1, score, c, *_ in merged:
        x0, y0, x1, y1 = max(0.0, x0), max(0.0, y0), min(float(w), x1), min(float(h), y1)
        if x1 > x0 and y1 > y0 and int(c) < len(FURNITURE_CATEGORIES):
            out.append((FURNITURE_CATEGORIES[int(c)], float(x0), float(y0), float(x1), float(y1), float(score)))
    return out


def detect_furniture(gray: np.ndarray, settings: Settings) -> list[Detection]:
    """Furniture boxes in image pixels, best first; [] without a model. `gray`: dark lines on white paper."""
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
    pieces = [
        (kind, x0 + left / ppm, y1 - bottom / ppm, x0 + right / ppm, y1 - top / ppm, score)
        for kind, left, top, right, bottom, score in found
    ]
    return [_sized(piece) for piece in pieces if _in_walls(piece[1:5], building.walls) < IN_WALLS]


def _sized(piece: Detection) -> Detection:
    """What a box in plan meters is, where its size says more than the model: a "fridge" with a side shorter than
    FRIDGE_MIN is a sink."""
    kind, x0, y0, x1, y1, score = piece
    if kind == "fridge" and min(x1 - x0, y1 - y0) < FRIDGE_MIN:
        return ("sink", x0, y0, x1, y1, score)
    return piece


def _in_walls(box: tuple[float, float, float, float], walls: list[Wall]) -> float:
    """How much of a box is in the walls, with their windows and doors."""
    x0, y0, x1, y1 = box
    places = (np.arange(16) + 0.5) / 16
    x, y = np.meshgrid(x0 + places * (x1 - x0), y0 + places * (y1 - y0))
    inside = np.zeros(x.shape, bool)
    for wall in walls:
        (ax, ay), (bx, by), half = wall.start, wall.end, wall.thickness / 2
        length = max(math.hypot(bx - ax, by - ay), 1e-9)
        dx, dy = (bx - ax) / length, (by - ay) / length
        along, across = (x - ax) * dx + (y - ay) * dy, (y - ay) * dx - (x - ax) * dy
        inside |= (np.abs(across) <= half) & (along >= -half) & (along <= length + half)
    return float(inside.mean())

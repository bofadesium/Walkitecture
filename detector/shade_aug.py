"""Shaded copies of line-drawn floor plans: furniture filled with grey, floors with planks or tiles, rugs.

    python shade_aug.py SRC_DIR OUT_DIR [--share 0.4] [--splits train,val] [--match 'fpc_*'] [--seed 0] [--jobs N]

FloorPlanCAD and synth_furniture.py draw furniture as black lines on white paper. Plans made to sell a house are
often "presentation" plans instead: furniture as grey filled shapes with light or dark outlines, a light grey floor
with planks or tiles, a rug under the sofa. examples/floor-plan-darkmode.png is one (in dark mode, which the server
turns into dark on light before detection). The detectors trained on line drawings find 4 to 6 of its 39 pieces of
furniture, and none of its beds, sofas, chairs and tables (backend/scripts/eval_detector.py).

This makes such plans out of labeled line drawings, so that their boxes stay right. Inside every box, what the lines
enclose is filled with grey, each part a little lighter or darker; the lines turn light, stay dark or disappear; a
light halo or a soft shadow may go around it. The paper inside the building gets a floor tone with planks, tiles or
nothing, some rooms a different one, and some sofas, tables and beds a rug, which is not labeled.

A share of the images in SRC_DIR/images/<split> is picked, those with beds, sofas, chairs or tables first, among the
names that match --match (default: all; "!synth*" means all but those). Each is written as
OUT_DIR/images/<split>/<name>_shaded.png with a copy of its labels. The output has the license of its source
(FloorPlanCAD: CC BY-NC 4.0). Writes OUT_DIR/data.yaml if there is none, so a shaded test split can be scored.
"""

import argparse
import os
import random
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import cv2
import numpy as np
from floorplancad_to_yolo import CLASSES
from mix_dataset import matches

SHADED_FIRST = {"bed", "sofa", "chair", "table"}  # what line drawings teach least about shaded plans
RUG_UNDER = {"bed", "sofa", "table"}
INK = 128  # darker than this is line work


def read_labels(path: Path, w: int, h: int) -> list[tuple[str, tuple[int, int, int, int]]]:
    """YOLO label lines -> (class, whole-pixel box inside the image)."""
    out = []
    for line in path.read_text().splitlines() if path.exists() else []:
        p = line.split()
        if len(p) != 5:
            continue
        c, cx, cy, bw, bh = int(p[0]), *map(float, p[1:])
        x0, y0 = max(0, int((cx - bw / 2) * w)), max(0, int((cy - bh / 2) * h))
        x1, y1 = min(w, int(np.ceil((cx + bw / 2) * w))), min(h, int(np.ceil((cy + bh / 2) * h)))
        if x1 - x0 >= 2 and y1 - y0 >= 2 and 0 <= c < len(CLASSES):
            out.append((CLASSES[c], (x0, y0, x1, y1)))
    return out


def _from_edge(free: np.ndarray) -> np.ndarray:
    """The True pixels of `free` that connect to the image's edge."""
    h, w = free.shape
    padded = np.pad(free.astype(np.uint8), 1, constant_values=1)
    cv2.floodFill(padded, np.zeros((h + 4, w + 4), np.uint8), (0, 0), 2)
    return padded[1:-1, 1:-1] == 2


def _closed(mask: np.ndarray, k: int) -> np.ndarray:
    return cv2.morphologyEx(mask.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((k, k), np.uint8)).astype(bool)


def floor_of(ink: np.ndarray, scale: float, rng: random.Random) -> tuple[np.ndarray, np.ndarray]:
    """(floor, closed ink): paper that the page's edge can't reach once doorways are closed. A door is about
    twice as wide as a chair (`scale`). All paper when that finds too little or nearly all of it, as for a plan
    whose outer walls aren't closed."""
    k = int(np.clip(round(scale * rng.uniform(2.0, 2.8)), 3, max(3, round(min(ink.shape) * 0.1))))
    closed = _closed(ink, k)
    floor = ~_from_edge(~closed) & ~ink
    share = floor.sum() / max(1, (~ink).sum())
    return (floor if 0.08 <= share <= 0.97 else ~ink), closed


def texture(shape: tuple[int, int], tone: float, scale: float, rng: random.Random, nrng) -> np.ndarray:
    """A floor of planks, tiles or nothing, `scale` px being about the size of a chair."""
    h, w = shape
    kind = rng.choices(["plain", "planks", "tiles"], weights=[0.3, 0.45, 0.25])[0]
    tex = np.full((h, w), tone, np.float32)
    seam = rng.uniform(6, 22) * rng.choice([-1, 1])
    if kind == "planks":
        gap = max(3, round(scale * rng.uniform(0.12, 0.3)))
        along = rng.random() < 0.5  # planks run left to right (else top to bottom)
        n = (h if along else w) // gap + 1
        strips = np.array([tone + rng.uniform(-6, 6) for _ in range(n)], np.float32)
        across = strips[np.arange(h if along else w) // gap]
        tex = np.repeat(across[:, None], w, 1) if along else np.repeat(across[None, :], h, 0)
        tex = np.ascontiguousarray(tex)
        length = max(gap * 4, round(scale * rng.uniform(1.5, 5)))
        for i in range(n):
            a = i * gap
            if along:
                tex[a : a + 1, :] += seam
            else:
                tex[:, a : a + 1] += seam
            for b in range(rng.randrange(length), w if along else h, length):  # staggered plank ends
                p0, p1 = ((b, a), (b, a + gap)) if along else ((a, b), (a + gap, b))
                cv2.line(tex, p0, p1, tone + seam, 1)
    elif kind == "tiles":
        size = max(5, round(scale * rng.uniform(0.25, 0.8)))
        tex[::size, :] += seam
        tex[:, ::size] += seam
    tex += nrng.normal(0, rng.uniform(0, 4), (h, w)).astype(np.float32)
    return tex


def enclosed_by(ink_box: np.ndarray) -> np.ndarray:
    """The paper that a symbol's lines enclose; for an open symbol (a chair drawn as a few lines, or a bed whose
    outline is open but for its pillows), the paper inside the hull of its lines."""
    h, w = ink_box.shape
    closed = _closed(ink_box, 3) if min(h, w) >= 12 else ink_box
    inside = ~_from_edge(~closed) & ~ink_box
    points = np.argwhere(ink_box)[:, ::-1].astype(np.int32)
    if len(points) < 3:
        return inside if inside.sum() >= 0.12 * h * w else ~ink_box
    hull = np.zeros((h, w), np.uint8)
    cv2.fillConvexPoly(hull, cv2.convexHull(points), 1)
    hull = hull.astype(bool) & ~ink_box
    return inside if inside.sum() >= 0.5 * hull.sum() else hull


def _rug(floor: np.ndarray, rect, box) -> np.ndarray:
    """Where a rug as large as `rect` lies, under the piece in `box`: the floor in `rect` that one reaches from
    the piece without crossing a line, so that it ends at the walls of its room."""
    rx0, ry0, rx1, ry1 = max(0, rect[0]), max(0, rect[1]), max(0, rect[2]), max(0, rect[3])
    area = floor[ry0:ry1, rx0:rx1]
    if not area.any():
        return area
    _, parts = cv2.connectedComponents(area.astype(np.uint8), connectivity=4)
    x0, y0, x1, y1 = box[0] - rx0, box[1] - ry0, box[2] - rx0, box[3] - ry0
    ring = np.zeros(area.shape, bool)  # the floor right around the piece
    ring[max(0, y0 - 1) : max(0, y1 + 1), max(0, x0 - 1) : max(0, x1 + 1)] = True
    ring[max(0, y0) : max(0, y1), max(0, x0) : max(0, x1)] = False
    beside = np.unique(parts[ring & area])
    return np.isin(parts, beside[beside > 0])


def rug_spots(labels, near: float) -> list[tuple[str, tuple[int, int, int, int]]]:
    """Where a rug may lie: under a bed, a table or a sofa, and under a living room's seats as one, a sofa with the
    armchairs, sofas and tables that stand less than `near` px from it: ("seats", the box around them all)."""
    spots = [(cls, list(box)) for cls, box in labels if cls in RUG_UNDER]
    group = list(range(len(spots)))

    def top(i):
        while group[i] != i:
            i = group[i]
        return i

    for i, (ci, a) in enumerate(spots):
        for j, (cj, b) in enumerate(spots[:i]):
            gap = max(a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3])
            if "sofa" in (ci, cj) and "bed" not in (ci, cj) and gap < near:
                group[top(i)] = top(j)
    out = {}
    for i, (cls, box) in enumerate(spots):
        g = top(i)
        if g in out:
            b = out[g][1]
            out[g] = ("seats", (min(b[0], box[0]), min(b[1], box[1]), max(b[2], box[2]), max(b[3], box[3])))
        else:
            out[g] = (cls, tuple(box))
    return list(out.values())


def a_look(rng: random.Random) -> dict:
    """How a plan draws its furniture: one way for all of it, as presentation plans do."""
    return {
        "lines": rng.choices(["light", "dark", "none", "black"], weights=[0.4, 0.2, 0.15, 0.25])[0],
        "halo": rng.random() < 0.45,
        "shadow": rng.random() < 0.25,
        "parts": rng.random() < 0.6,  # parts of a piece (pillows, cushions) in other greys
    }


def shade_piece(img, ink, painted, box, floor_tone: float, look: dict, rng: random.Random, nrng) -> None:
    """Fill one labeled piece of furniture with grey, in place. Now and then a piece is drawn another way."""
    if rng.random() < 0.15:
        look = a_look(rng)
    x0, y0, x1, y1 = box
    pad = 6
    wx0, wy0 = max(0, x0 - pad), max(0, y0 - pad)
    wx1, wy1 = min(img.shape[1], x1 + pad), min(img.shape[0], y1 + pad)
    win = (slice(wy0, wy1), slice(wx0, wx1))
    inner = np.zeros((wy1 - wy0, wx1 - wx0), bool)
    inner[y0 - wy0 : y1 - wy0, x0 - wx0 : x1 - wx0] = enclosed_by(ink[y0:y1, x0:x1])
    lines = cv2.dilate(inner.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool) & ink[win]
    shape = inner | lines
    if not inner.any():
        return
    sub, free = img[win], ~painted[win] & ~ink[win] & ~shape
    if free.sum() > 20:  # the floor right around it: rooms have floors of their own
        floor_tone = float(np.median(sub[free]))
    if look["shadow"]:  # a soft shadow, down and to the right
        dx, dy = rng.randint(1, 4), rng.randint(1, 4)
        shadow = np.zeros_like(sub)
        shadow[dy:, dx:] = shape[: shape.shape[0] - dy, : shape.shape[1] - dx]
        shadow = cv2.GaussianBlur(shadow, (0, 0), rng.uniform(0.8, 2.0))
        sub[free] -= (shadow * rng.uniform(20, 50))[free]
    if look["halo"]:  # a light halo
        r = rng.randint(1, 3)
        halo = cv2.dilate(shape.astype(np.uint8), np.ones((2 * r + 1, 2 * r + 1), np.uint8)).astype(bool) & free
        sub[halo] = min(255.0, floor_tone + rng.uniform(25, 70))
    darkest, lightest = 35.0, max(45.0, floor_tone - 35)  # always darker than the floor around it
    base = rng.uniform(darkest + 15, lightest)
    n, parts = cv2.connectedComponents(inner.astype(np.uint8))
    tones = np.array([base] + [base + (rng.uniform(-25, 25) if look["parts"] else 0) for _ in range(n - 1)])
    tones = tones.clip(darkest, lightest)
    sub[inner] = (tones[parts] + nrng.normal(0, 2, parts.shape))[inner]
    if look["lines"] == "light":
        sub[lines] = rng.uniform(185, 255)
    elif look["lines"] == "dark":
        sub[lines] = rng.uniform(15, max(20.0, base - 25))
    elif look["lines"] == "none":
        sub[lines] = base
    painted[win] |= shape


def shade(gray: np.ndarray, labels, rng: random.Random) -> np.ndarray:
    """A shaded copy of a black-on-white plan (H x W uint8) whose furniture boxes are `labels`."""
    nrng = np.random.default_rng(rng.randrange(1 << 32))
    if rng.random() < 0.15:  # bolder line work
        gray = cv2.erode(gray, np.ones((2, 2), np.uint8))
    ink = gray < INK
    img = gray.astype(np.float32)
    img[~ink] = 255.0
    sizes = [min(x1 - x0, y1 - y0) for _, (x0, y0, x1, y1) in labels]
    scale = float(np.median(sizes)) if sizes else 30.0
    floor, _ = floor_of(ink, scale, rng)
    tone = rng.uniform(165, 235)
    tex = texture(img.shape, tone, scale, rng, nrng)
    img[floor] = tex[floor]
    # Rooms: walls, and doors with their swings, part them. Floor that furniture closes off stays with its room.
    n, rooms, stats, _ = cv2.connectedComponentsWithStats(floor.astype(np.uint8), connectivity=4)
    big = [i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] > 15 * scale * scale]
    for i in rng.sample(big, min(len(big), rng.randint(0, 3))):  # some rooms get a floor of their own
        room = rooms == i
        img[room] = texture(img.shape, rng.uniform(165, 235), scale, rng, nrng)[room]
    painted = np.zeros(img.shape, bool)
    for cls, (x0, y0, x1, y1) in rug_spots(labels, 1.5 * scale):
        if rng.random() < (0.5 if cls == "seats" else 0.3):
            bw, bh = x1 - x0, y1 - y0
            lo, hi = (0.03, 0.2) if cls == "seats" else (0.1, 0.6)  # a rug under seats reaches a little beyond them
            rx0, rx1 = int(x0 - bw * rng.uniform(lo, hi)), int(x1 + bw * rng.uniform(lo, hi))
            ry0, ry1 = int(y0 - bh * rng.uniform(lo, hi)), int(y1 + bh * rng.uniform(lo, hi))
            rug = np.zeros(img.shape, bool)
            rug[max(0, ry0) : max(0, ry1), max(0, rx0) : max(0, rx1)] = _rug(floor, (rx0, ry0, rx1, ry1), (x0, y0, x1, y1))
            if rug.any():
                img[rug] = np.median(img[rug]) - rng.uniform(15, 45) + nrng.normal(0, 2, int(rug.sum()))
    look = a_look(rng)
    for _, box in sorted(labels, key=lambda lb: -(lb[1][2] - lb[1][0]) * (lb[1][3] - lb[1][1])):  # small ones on top
        shade_piece(img, ink, painted, box, tone, look, rng, nrng)
    if rng.random() < 0.3:
        img = cv2.GaussianBlur(img, (0, 0), rng.uniform(0.3, 0.8))
    if rng.random() < 0.4:
        img += nrng.normal(0, rng.uniform(1, 5), img.shape).astype(np.float32)
    return img.clip(0, 255).astype(np.uint8)


def pick(src: Path, split: str, share: float, pattern: str, seed: int) -> list[Path]:
    """`share` of the split's images that match `pattern`: those with beds, sofas, chairs or tables first."""
    rng = random.Random(f"{seed}:{split}")
    images = sorted(f for f in (src / "images" / split).glob("*.png") if matches(f.name, pattern))
    first, rest = [], []
    for f in images:
        label = src / "labels" / split / f"{f.stem}.txt"
        lines = label.read_text().splitlines() if label.exists() else []
        classes = {CLASSES[int(ln.split()[0])] for ln in lines if ln.strip()}
        (first if classes & SHADED_FIRST else rest).append(f)
    rng.shuffle(first)
    rng.shuffle(rest)
    return (first + rest)[: round(share * len(images))]


def make_one(image: str, out: str, split: str, seed: int) -> Counter:
    image = Path(image)
    gray = cv2.imread(str(image), cv2.IMREAD_GRAYSCALE)
    label = image.parent.parent.parent / "labels" / split / f"{image.stem}.txt"
    labels = read_labels(label, gray.shape[1], gray.shape[0]) if gray is not None else []
    if not labels:
        return Counter()
    shaded = shade(gray, labels, random.Random(f"{seed}:{image.name}"))
    name = f"{image.stem}_shaded"
    cv2.imwrite(str(Path(out) / "images" / split / f"{name}.png"), shaded)
    (Path(out) / "labels" / split / f"{name}.txt").write_text(label.read_text())
    return Counter(cls for cls, _ in labels)


def write_data_yaml(out: Path) -> None:
    if (out / "data.yaml").exists():
        return
    names = "\n".join(f"  {i}: {c}" for i, c in enumerate(CLASSES))
    (out / "data.yaml").write_text(
        f"path: {out.resolve()}\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n{names}\n"
    )


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("src", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("--share", type=float, default=0.4)
    p.add_argument("--splits", default="train,val")
    p.add_argument("--match", default="*", help='file names to use, such as "fpc_*"; "!synth*" means all but those')
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--jobs", type=int, default=os.cpu_count() or 1)
    args = p.parse_args()
    for split in ("train", "val", "test"):
        (args.out / "images" / split).mkdir(parents=True, exist_ok=True)
        (args.out / "labels" / split).mkdir(parents=True, exist_ok=True)
    total, made = Counter(), 0
    with ProcessPoolExecutor(args.jobs) as pool:
        for split in args.splits.split(","):
            chosen = pick(args.src, split, args.share, args.match, args.seed)
            jobs = [pool.submit(make_one, str(f), str(args.out), split, args.seed) for f in chosen]
            for n, job in enumerate(jobs, 1):
                counts = job.result()
                made += bool(counts)
                total.update(counts)
                if n % 500 == 0:
                    print(f"[{split} {n}/{len(jobs)}]")
    write_data_yaml(args.out)
    print(f"{made} shaded images; boxes per class: {dict(total)}")


if __name__ == "__main__":
    main()

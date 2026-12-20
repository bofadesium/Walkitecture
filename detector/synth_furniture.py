"""Synthetic floor plans with labeled desks, dressers, nightstands, bookshelves and fridges.

    python synth_furniture.py OUT_DIR --count 3000 [--symbols floor-plan-symbols/svg/plan] [--backgrounds DATASET_DIR]

FloorPlanCAD has no desks, dressers, nightstands, bookshelves or fridges, and few labeled floor plans with them can be
reused. This draws them instead: small apartments (rooms, walls, doors with swings, windows, room names, dimension
lines) furnished the way plans show them, in the usual plan conventions and many variants per class: a bookshelf is a
long shallow box with a diagonal, shelf dividers or book ticks, a fridge a square marked REF or with its door swing, a
nightstand a small square with a lamp beside each bed, a desk with its chair. Sizes are real (a desk is 1.0-1.8 m wide)
at a random 20-70 pixels per metre, so symbols come at the sizes FloorPlanCAD pages and 40 px/m DWG tiles show them.

Every piece of furniture the generator draws is labeled, including the beds, chairs, tables and wardrobes around the
new classes, so nothing it draws teaches the model "furniture here is background". All of it is drawn by this file:
no third-party pictures, so the output carries no license terms.

Two optional extras:
  --symbols DIR      also use SVG plan symbols from DIR, drawn at 1 unit = 1 cm, for a share of the furniture (--svg-share).
                     Made for the JotJam library (github.com/shengyustudio/floor-plan-symbols, svg/plan): free for your
                     own drawings, not to be redistributed as a set, so keep it out of the repo. File names map to
                     classes through SVG_SYMBOLS.
  --backgrounds DIR  an existing YOLO dataset (images/train + labels/train): a share of the output (--bg-share) pastes the
                     new furniture into empty areas of its real plans, keeping their labels. The output inherits the
                     background's license (FloorPlanCAD: CC BY-NC 4.0).

Output goes to images/{train,val} and labels/{train,val} (90/10), never to test: keep the test split real. Writes
OUT_DIR/data.yaml if there is none and OUT_DIR/synth_report.json (boxes per class).
"""

import argparse
import json
import math
import os
import random
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont


def _box(xy):
    """Corners in either order -> whole-pixel (left, top, right, bottom). Pillow before 10.4 rejects reversed boxes."""
    if len(xy) == 2:
        (x0, y0), (x1, y1) = xy
    else:
        x0, y0, x1, y1 = xy
    x0, y0, x1, y1 = (round(v) for v in (x0, y0, x1, y1))  # whole pixels: older Pillow trips on fractions
    return min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)


def _width(kwargs: dict) -> dict:
    """Line widths as whole pixels, at least 1 (older Pillow draws a reversed box for widths under 1)."""
    if "width" in kwargs:
        kwargs["width"] = max(1, round(kwargs["width"]))
    return kwargs


class _Draw(ImageDraw.ImageDraw):
    """ImageDraw that accepts boxes with their corners in either order and fractional line widths, on every
    Pillow version (Ubuntu 24.04 / JetPack ships 10.2)."""

    def rectangle(self, xy, *args, **kwargs):
        return super().rectangle(_box(xy), *args, **_width(kwargs))

    def rounded_rectangle(self, xy, *args, **kwargs):
        return super().rounded_rectangle(_box(xy), *args, **_width(kwargs))

    def ellipse(self, xy, *args, **kwargs):
        return super().ellipse(_box(xy), *args, **_width(kwargs))

    def arc(self, xy, *args, **kwargs):
        return super().arc(_box(xy), *args, **_width(kwargs))

    def pieslice(self, xy, *args, **kwargs):
        return super().pieslice(_box(xy), *args, **_width(kwargs))

    def chord(self, xy, *args, **kwargs):
        return super().chord(_box(xy), *args, **_width(kwargs))

# Walkitecture classes, same order as backend/app/schemas/parse.FURNITURE_CATEGORIES.
CLASSES = ("bed", "chair", "sofa", "desk", "table", "closet", "toilet", "bathtub", "shower", "sink", "kitchen",
           "fridge", "cabinet", "dresser", "nightstand", "bookshelf")  # fmt: skip
NEW = ("desk", "dresser", "nightstand", "bookshelf", "fridge")

# SVG plan symbols (file stem -> [(class, box in SVG units or None for the drawing minus its 5-unit margin)]).
# Symbols are drawn with their back at the top, like the procedural ones.
SVG_SYMBOLS = {
    "desk": [("desk", (5, 5, 145, 70)), ("chair", (50, 78, 100, 130))],
    "fridge": [("fridge", (5, 5, 70, 70))],  # the dashed door swing is not part of the fridge
    "nightstand": [("nightstand", None)], "dresser": [("dresser", None)], "bookshelf": [("bookshelf", None)],
    "wardrobe": [("closet", None)], "single-bed": [("bed", None)], "double-bed": [("bed", None)],
    "king-bed": [("bed", None)],
}  # fmt: skip


@dataclass
class Piece:
    """A drawn group (a bed with its nightstands, a desk with its chair...) on its own canvas, back at the top."""

    image: Image.Image  # "L", 255 = paper
    boxes: list[tuple[str, tuple[float, float, float, float]]] = field(default_factory=list)
    mirrorable: bool = True  # False once it has text: plans never show mirrored writing


class Pen:
    def __init__(self, rng: random.Random, ppm: float):
        self.rng, self.ppm = rng, ppm
        self.lw = max(1, round(rng.choice([1, 1, 1.5, 2, 2.5]) * ppm / 40))
        self.thin = max(1, self.lw - 1)
        self.wrote_text = False

    def m(self, metres: float) -> float:
        return metres * self.ppm


def _canvas(w: float, h: float, pad: float) -> tuple[Image.Image, ImageDraw.ImageDraw]:
    img = Image.new("L", (max(1, math.ceil(w + 2 * pad)), max(1, math.ceil(h + 2 * pad))), 255)
    return img, _Draw(img)


def _dashed_arc(d: ImageDraw.ImageDraw, cx, cy, r, a0, a1, width, dash_deg=8):
    a = a0
    while a < a1:
        d.arc((cx - r, cy - r, cx + r, cy + r), a, min(a + dash_deg, a1), fill=0, width=width)
        a += 2 * dash_deg


def _font(size: float) -> ImageFont.ImageFont:
    return ImageFont.load_default(size=max(6, round(size)))


# --- procedural symbols. Each draws one object at (x, y) with width w (along the wall) and depth h, back at y. ---


def draw_desk(d, pen, x, y, w, h):
    r = pen.rng
    v = r.randrange(4)
    if v == 2:  # L-shaped desk: a return wing on one side
        wing = pen.m(r.uniform(0.4, 0.6))
        side = r.choice([0, 1])
        ext = h + pen.m(r.uniform(0.4, 0.8))
        wx = x if side == 0 else x + w - wing
        d.polygon(_l_shape(x, y, w, h, wx, wing, ext, side), outline=0, width=pen.lw)
        return (x, y, x + w, y + ext)
    d.rectangle((x, y, x + w, y + h), outline=0, width=pen.lw)
    if v == 1:  # monitor and keyboard
        mw = w * r.uniform(0.25, 0.4)
        d.rectangle((x + w / 2 - mw / 2, y + h * 0.12, x + w / 2 + mw / 2, y + h * 0.2), fill=0)
        d.rectangle((x + w / 2 - mw / 2, y + h * 0.55, x + w / 2 + mw / 2, y + h * 0.72), outline=0, width=pen.thin)
    elif v == 3:  # drawer pedestal
        px = x + w - w * 0.3 if r.random() < 0.5 else x + w * 0.3
        d.line((px, y, px, y + h), fill=0, width=pen.thin)
    return (x, y, x + w, y + h)


def _l_shape(x, y, w, h, wx, wing, ext, side):
    if side == 0:
        return [(x, y), (x + w, y), (x + w, y + h), (x + wing, y + h), (x + wing, y + ext), (x, y + ext)]
    return [(x, y), (x + w, y), (x + w, y + ext), (wx, y + ext), (wx, y + h), (x, y + h)]


def draw_chair(d, pen, cx, cy, s):
    r = pen.rng
    v = r.randrange(3)
    if v == 0:  # office chair: round seat
        d.ellipse((cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2), outline=0, width=pen.lw)
    elif v == 1:  # seat with a back
        d.rounded_rectangle((cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2), radius=s * 0.15, outline=0, width=pen.lw)
        d.line((cx - s / 2, cy + s * 0.32, cx + s / 2, cy + s * 0.32), fill=0, width=pen.thin)
    else:
        d.rectangle((cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2), outline=0, width=pen.lw)
    return (cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2)


def draw_dresser(d, pen, x, y, w, h):
    r = pen.rng
    d.rectangle((x, y, x + w, y + h), outline=0, width=pen.lw)
    v = r.randrange(4)
    if v in (0, 3):  # drawer fronts
        fy = y + h * r.uniform(0.8, 0.9)
        d.line((x, fy, x + w, fy), fill=0, width=pen.thin)
    if v in (1, 3):  # columns of drawers
        n = r.randint(2, 4)
        for i in range(1, n):
            d.line((x + w * i / n, y, x + w * i / n, y + h), fill=0, width=pen.thin)
    if v == 2:  # handles along the front
        n = r.randint(2, 3)
        for i in range(n):
            hx = x + w * (i + 0.5) / n
            d.line((hx - w * 0.06, y + h * 0.9, hx + w * 0.06, y + h * 0.9), fill=0, width=pen.thin)
    return (x, y, x + w, y + h)


def draw_nightstand(d, pen, x, y, w, h):
    r = pen.rng
    v = r.randrange(4)
    d.rectangle((x, y, x + w, y + h), outline=0, width=pen.lw)
    cx, cy, lr = x + w / 2, y + h / 2, min(w, h) * r.uniform(0.25, 0.35)
    if v in (0, 1):  # lamp
        d.ellipse((cx - lr, cy - lr, cx + lr, cy + lr), outline=0, width=pen.thin)
        if v == 1:
            d.line((cx - lr * 1.3, cy, cx + lr * 1.3, cy), fill=0, width=pen.thin)
            d.line((cx, cy - lr * 1.3, cx, cy + lr * 1.3), fill=0, width=pen.thin)
        else:
            d.ellipse((cx - lr / 3, cy - lr / 3, cx + lr / 3, cy + lr / 3), fill=0)
    elif v == 2:  # drawer line
        d.line((x, y + h * 0.82, x + w, y + h * 0.82), fill=0, width=pen.thin)
    return (x, y, x + w, y + h)


def draw_bookshelf(d, pen, x, y, w, h):
    r = pen.rng
    d.rectangle((x, y, x + w, y + h), outline=0, width=pen.lw)
    v = r.randrange(4)
    n = max(1, round(w / pen.m(r.uniform(0.6, 0.9)))) if v in (1, 2) else 1
    for i in range(n):
        x0, x1 = x + w * i / n, x + w * (i + 1) / n
        if i:
            d.line((x0, y, x0, y + h), fill=0, width=pen.thin)
        if v in (0, 1):  # the usual shelving diagonal
            d.line((x0, y + h, x1, y) if r.random() < 0.5 or v == 1 else (x0, y, x1, y + h), fill=0, width=pen.thin)
        elif v == 2:  # cross in each unit
            d.line((x0, y, x1, y + h), fill=0, width=pen.thin)
            d.line((x0, y + h, x1, y), fill=0, width=pen.thin)
    if v == 3:  # book spines
        step = max(3, pen.m(r.uniform(0.05, 0.1)))
        bx = x + step
        while bx < x + w - step / 2:
            d.line((bx, y + h * 0.15, bx, y + h * r.uniform(0.6, 0.95)), fill=0, width=1)
            bx += step * r.uniform(0.7, 1.4)
    return (x, y, x + w, y + h)


def draw_fridge(d, pen, x, y, w, h):
    r = pen.rng
    d.rectangle((x, y, x + w, y + h), outline=0, width=pen.lw)
    v = r.randrange(5)
    if v in (0, 1):  # REF / FRIDGE / R text
        text = r.choice(["REF", "REF.", "R", "FR", "FRIDGE", "F"])
        font = _font(min(w / max(2, len(text)) * 1.5, h * 0.45))
        d.text((x + w / 2, y + h / 2), text, fill=0, font=font, anchor="mm")
        pen.wrote_text = True
    if v == 1 or v == 3:  # door gap line at the front
        d.line((x, y + h * 0.88, x + w, y + h * 0.88), fill=0, width=pen.thin)
    if v == 2:  # inner box
        o = min(w, h) * 0.12
        d.rectangle((x + o, y + o, x + w - o, y + h - o), outline=0, width=pen.thin)
    if v == 3:  # dashed door swing in front (outside the box)
        _dashed_arc(d, x, y + h, w, 0, 90, pen.thin)
        d.line((x, y + h, x, y + h + w), fill=0, width=pen.thin)
    if v == 4:  # X, a common appliance mark
        d.line((x, y, x + w, y + h), fill=0, width=pen.thin)
        d.line((x, y + h, x + w, y), fill=0, width=pen.thin)
    return (x, y, x + w, y + h)


def draw_bed(d, pen, x, y, w, h):
    r = pen.rng
    d.rectangle((x, y, x + w, y + h), outline=0, width=pen.lw)
    n = 1 if w < pen.m(1.2) else 2
    pw, ph, gap = w / n * 0.75, h * 0.12, w / n * 0.125
    for i in range(n):
        px = x + i * w / n + gap
        d.rounded_rectangle((px, y + h * 0.04, px + pw, y + h * 0.04 + ph), radius=ph * 0.3, outline=0, width=pen.thin)
    if r.random() < 0.7:  # folded-back blanket
        fy = y + h * r.uniform(0.3, 0.4)
        d.line((x, fy, x + w, fy), fill=0, width=pen.thin)
        if r.random() < 0.5:
            d.line((x, fy, x + w * 0.25, fy + h * 0.12), fill=0, width=pen.thin)
    return (x, y, x + w, y + h)


def draw_closet(d, pen, x, y, w, h):
    d.rectangle((x, y, x + w, y + h), outline=0, width=pen.lw)
    d.line((x, y + h / 2, x + w, y + h / 2), fill=0, width=pen.thin)  # hanging rail
    step = max(4, pen.m(0.12))
    hx = x + step
    while hx < x + w - step / 2:
        d.line((hx - step * 0.2, y + h * 0.2, hx + step * 0.2, y + h * 0.8), fill=0, width=1)
        hx += step
    return (x, y, x + w, y + h)


def draw_table(d, pen, x, y, w, h):
    if pen.rng.random() < 0.3 and abs(w - h) < pen.m(0.2):
        d.ellipse((x, y, x + w, y + h), outline=0, width=pen.lw)
    else:
        d.rectangle((x, y, x + w, y + h), outline=0, width=pen.lw)
    return (x, y, x + w, y + h)


DRAW = {"desk": draw_desk, "dresser": draw_dresser, "nightstand": draw_nightstand, "bookshelf": draw_bookshelf,
        "fridge": draw_fridge, "bed": draw_bed, "closet": draw_closet, "table": draw_table}  # fmt: skip
SIZES = {  # (width along the wall, depth) ranges in metres
    "desk": ((1.0, 1.8), (0.5, 0.8)), "dresser": ((0.8, 1.6), (0.4, 0.6)), "nightstand": ((0.35, 0.6), (0.35, 0.5)),
    "bookshelf": ((0.6, 2.4), (0.25, 0.4)), "fridge": ((0.6, 0.9), (0.6, 0.75)), "closet": ((0.9, 2.4), (0.55, 0.65)),
    "table": ((0.8, 1.8), (0.7, 1.0)),
}  # fmt: skip


class Symbols:
    """Optional SVG symbols (see --symbols), rendered at 1 unit = 1 cm."""

    def __init__(self, folder: Path | None):
        self.by_class: dict[str, list[Path]] = {}
        if folder:
            for stem in SVG_SYMBOLS:
                f = folder / f"{stem}.svg"
                if f.exists():
                    for cls, _ in SVG_SYMBOLS[stem][:1]:
                        self.by_class.setdefault(cls, []).append(f)

    def piece(self, cls: str, pen: Pen) -> Piece | None:
        import io

        import cairosvg
        import svgelements as se

        files = self.by_class.get(cls)
        if not files:
            return None
        f = pen.rng.choice(files)
        svg = se.SVG.parse(str(f))
        vw, vh = float(svg.viewbox.width), float(svg.viewbox.height)
        scale = pen.ppm / 100
        png = cairosvg.svg2png(url=str(f), scale=scale, background_color="white")
        # Light fills (fill-opacity 0.1) become paper, lines become black.
        img = Image.open(io.BytesIO(png)).convert("L").point(lambda v: 255 if v > 170 else 0)
        sx, sy = img.width / vw, img.height / vh
        boxes = []
        for label, box in SVG_SYMBOLS[f.stem]:
            x0, y0, x1, y1 = box or (5, 5, vw - 5, vh - 5)
            boxes.append((label, (x0 * sx, y0 * sy, x1 * sx, y1 * sy)))
        return Piece(img, boxes)


def make_piece(kind: str, pen: Pen, symbols: Symbols, svg_share: float) -> Piece:
    """One wall-backed group, back at the top of its canvas."""
    r = pen.rng
    if kind in ("desk", "fridge", "nightstand", "dresser", "bookshelf", "closet") and r.random() < svg_share:
        p = symbols.piece(kind, pen)
        if p:
            return p
    if kind == "bedgroup":
        if r.random() < svg_share and (p := symbols.piece("bed", pen)):
            bed_img, bed_boxes = p.image, p.boxes
            bw, bh = bed_img.size
        else:
            bed_img, bed_boxes = None, []
            bw, bh = pen.m(r.choice([0.9, 1.2, 1.4, 1.6, 1.8])), pen.m(r.uniform(1.95, 2.1))
        sides = r.choice([2, 2, 2, 1, 0])
        nw, nh = pen.m(r.uniform(*SIZES["nightstand"][0])), pen.m(r.uniform(*SIZES["nightstand"][1]))
        gap = pen.m(r.uniform(0.0, 0.08))
        one = r.random() < 0.5
        left, right = {2: (True, True), 1: (one, not one), 0: (False, False)}[sides]
        pad = pen.lw * 2
        total_w = bw + (nw + gap) * (left + right)
        img, d = _canvas(total_w, bh, pad)
        boxes = []
        bx = pad + (nw + gap if left else 0)
        if bed_img is not None:
            img.paste(bed_img, (round(bx), round(pad)))
            boxes += [
                (c, (b[0] + round(bx), b[1] + round(pad), b[2] + round(bx), b[3] + round(pad))) for c, b in bed_boxes
            ]
        else:
            boxes.append(("bed", draw_bed(d, pen, bx, pad, bw, bh)))
        for on, nx in ((left, pad), (right, bx + bw + gap)):
            if on:
                if r.random() < svg_share and (p := symbols.piece("nightstand", pen)):
                    img.paste(p.image, (round(nx), round(pad)))
                    boxes += [
                        (c, (b[0] + round(nx), b[1] + round(pad), b[2] + round(nx), b[3] + round(pad)))
                        for c, b in p.boxes
                    ]
                else:
                    boxes.append(("nightstand", draw_nightstand(d, pen, nx, pad, nw, nh)))
        return Piece(img, boxes)
    if kind == "deskgroup":
        if r.random() < svg_share and (p := symbols.piece("desk", pen)):
            return p
        w, h = pen.m(r.uniform(*SIZES["desk"][0])), pen.m(r.uniform(*SIZES["desk"][1]))
        cs = pen.m(r.uniform(0.45, 0.6))
        has_chair = r.random() < 0.75
        pad = pen.lw * 2
        img, d = _canvas(w, h + pen.m(0.9) + (cs if has_chair else 0), pad)
        box = draw_desk(d, pen, pad, pad, w, h)
        boxes = [("desk", box)]
        if has_chair:
            cx = pad + w * r.uniform(0.3, 0.7)
            cy = box[3] + cs * r.uniform(0.3, 0.6)
            boxes.append(("chair", draw_chair(d, pen, cx, cy, cs)))
        return _crop(img, boxes, pad)
    (w0, w1), (h0, h1) = SIZES[kind]
    w, h = pen.m(r.uniform(w0, w1)), pen.m(r.uniform(h0, h1))
    pad = pen.lw * 2
    extra = w if kind == "fridge" else 0  # room for a door swing
    img, d = _canvas(w, h + extra, pad)
    pen.wrote_text = False
    box = DRAW[kind](d, pen, pad, pad, w, h)
    piece = _crop(img, [(kind, box)], pad)
    piece.mirrorable = not pen.wrote_text
    return piece


def _crop(img: Image.Image, boxes, pad) -> Piece:
    bbox = ImageChops.invert(img).getbbox() or (0, 0, img.width, img.height)
    bottom = min(img.height, bbox[3] + pad)
    return Piece(img.crop((0, 0, img.width, bottom)), boxes)


def orient(piece: Piece, side: str, mirror: bool) -> Piece:
    """Turn a piece so its back (top of its canvas) is on the given wall side of a room: top, bottom, left, right."""
    img, boxes = piece.image, piece.boxes
    if mirror and piece.mirrorable:
        w = img.width
        img = img.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        boxes = [(c, (w - b[2], b[1], w - b[0], b[3])) for c, b in boxes]
    w, h = img.size
    if side == "bottom":
        img = img.transpose(Image.Transpose.ROTATE_180)
        boxes = [(c, (w - b[2], h - b[3], w - b[0], h - b[1])) for c, b in boxes]
    elif side == "left":  # counter-clockwise: (x, y) -> (y, w - x)
        img = img.transpose(Image.Transpose.ROTATE_90)
        boxes = [(c, (b[1], w - b[2], b[3], w - b[0])) for c, b in boxes]
    elif side == "right":  # clockwise: (x, y) -> (h - y, x)
        img = img.transpose(Image.Transpose.ROTATE_270)
        boxes = [(c, (h - b[3], b[0], h - b[1], b[2])) for c, b in boxes]
    return Piece(img, boxes, piece.mirrorable)


def _overlaps(a, b, margin=0.0) -> bool:
    return a[0] < b[2] + margin and b[0] < a[2] + margin and a[1] < b[3] + margin and b[1] < a[3] + margin


@dataclass
class Room:
    x0: float
    y0: float
    x1: float
    y1: float
    kind: str = "bedroom"


def split_rooms(rng: random.Random, rect, min_side: float, depth=0) -> list[tuple[float, float, float, float]]:
    x0, y0, x1, y1 = rect
    w, h = x1 - x0, y1 - y0
    if depth > 4 or (w < 2 * min_side and h < 2 * min_side) or (depth >= 2 and rng.random() < 0.3):
        return [rect]
    if w >= h and w >= 2 * min_side or h < 2 * min_side:
        cut = rng.uniform(x0 + min_side, x1 - min_side)
        return split_rooms(rng, (x0, y0, cut, y1), min_side, depth + 1) + split_rooms(
            rng, (cut, y0, x1, y1), min_side, depth + 1
        )
    cut = rng.uniform(y0 + min_side, y1 - min_side)
    return split_rooms(rng, (x0, y0, x1, cut), min_side, depth + 1) + split_rooms(
        rng, (x0, cut, x1, y1), min_side, depth + 1
    )


ROOM_FURNITURE = {
    "bedroom": ["bedgroup", "dresser", "closet", "deskgroup", "bookshelf", "nightstand"],
    "office": ["deskgroup", "deskgroup", "bookshelf", "bookshelf", "dresser"],
    "kitchen": ["fridge", "counter", "fridge"],
    "living": ["bookshelf", "bookshelf", "dresser", "deskgroup", "table"],
}
ROOM_NAMES = {"bedroom": ["BEDROOM", "BED", "MASTER BED", "DORMITORIO", "BR"], "office": ["OFFICE", "STUDY", "ESTUDIO"],
              "kitchen": ["KITCHEN", "COCINA", "KIT."], "living": ["LIVING", "LIVING ROOM", "FAMILY", "SALA"]}  # fmt: skip


class Page:
    def __init__(self, img: Image.Image, labels=None, taken=None):
        self.img, self.draw = img, _Draw(img)
        self.labels: list[tuple[str, tuple[float, float, float, float]]] = list(labels or [])
        self.taken: list[tuple[float, float, float, float]] = list(taken or [])

    def place(self, piece: Piece, x: float, y: float) -> None:
        x, y = round(x), round(y)
        region = (x, y, x + piece.image.width, y + piece.image.height)
        under = self.img.crop(region)
        self.img.paste(ImageChops.darker(under, piece.image), region[:2])
        for c, b in piece.boxes:
            self.labels.append((c, (b[0] + x, b[1] + y, b[2] + x, b[3] + y)))
        self.taken.append(region)

    def free(self, region, margin=0.0) -> bool:
        if region[0] < 0 or region[1] < 0 or region[2] > self.img.width or region[3] > self.img.height:
            return False
        return not any(_overlaps(region, t, margin) for t in self.taken)


def draw_plan(rng: random.Random, size: tuple[int, int], pen: Pen, symbols: Symbols, svg_share: float) -> Page:
    page = Page(Image.new("L", size, 255))
    d = page.draw
    margin = pen.m(1.2)
    bx0, by0 = margin + rng.uniform(0, pen.m(1)), margin + rng.uniform(0, pen.m(1))
    bx1, by1 = size[0] - margin - rng.uniform(0, pen.m(1)), size[1] - margin - rng.uniform(0, pen.m(1))
    rects = split_rooms(rng, (bx0, by0, bx1, by1), pen.m(rng.uniform(2.6, 3.6)))
    wall = max(2, pen.m(rng.uniform(0.1, 0.25)))
    filled = rng.random() < 0.5
    rooms = []
    for x0, y0, x1, y1 in rects:
        kind = rng.choices(list(ROOM_FURNITURE), weights=[4, 2, 2, 2])[0]
        rooms.append(Room(x0, y0, x1, y1, kind))
    # Walls: every room outline, filled or as two lines.
    for rm in rooms:
        if filled:
            d.rectangle(
                (rm.x0 - wall / 2, rm.y0 - wall / 2, rm.x1 + wall / 2, rm.y1 + wall / 2), outline=0, width=round(wall)
            )
        else:
            d.rectangle(
                (rm.x0 - wall / 2, rm.y0 - wall / 2, rm.x1 + wall / 2, rm.y1 + wall / 2), outline=0, width=pen.lw
            )
            d.rectangle(
                (rm.x0 + wall / 2, rm.y0 + wall / 2, rm.x1 - wall / 2, rm.y1 - wall / 2), outline=0, width=pen.lw
            )
    for rm in rooms:
        rm.x0, rm.y0, rm.x1, rm.y1 = rm.x0 + wall / 2, rm.y0 + wall / 2, rm.x1 - wall / 2, rm.y1 - wall / 2
    # One door per room, cut into a random side, with its swing; the swing area is kept free of furniture.
    for rm in rooms:
        dw = pen.m(rng.uniform(0.8, 0.95))
        side = rng.choice(["top", "bottom", "left", "right"])
        if side in ("top", "bottom"):
            if rm.x1 - rm.x0 < dw + pen.m(0.4):
                continue
            dx = rng.uniform(rm.x0 + pen.m(0.1), rm.x1 - dw - pen.m(0.1))
            wy = rm.y0 if side == "top" else rm.y1
            d.rectangle((dx, wy - wall - 1, dx + dw, wy + wall + 1), fill=255)
            sy = 1 if side == "top" else -1
            d.line((dx, wy, dx, wy + sy * dw), fill=0, width=pen.lw)
            d.arc((dx - dw, wy - dw, dx + dw, wy + dw), *((0, 90) if sy > 0 else (270, 360)), fill=0, width=pen.thin)
            page.taken.append((dx - 2, min(wy, wy + sy * dw) - 2, dx + dw + 2, max(wy, wy + sy * dw) + 2))
        else:
            if rm.y1 - rm.y0 < dw + pen.m(0.4):
                continue
            dy = rng.uniform(rm.y0 + pen.m(0.1), rm.y1 - dw - pen.m(0.1))
            wx = rm.x0 if side == "left" else rm.x1
            d.rectangle((wx - wall - 1, dy, wx + wall + 1, dy + dw), fill=255)
            sx = 1 if side == "left" else -1
            d.line((wx, dy, wx + sx * dw, dy), fill=0, width=pen.lw)
            d.arc((wx - dw, dy - dw, wx + dw, dy + dw), *((0, 90) if sx > 0 else (90, 180)), fill=0, width=pen.thin)
            page.taken.append((min(wx, wx + sx * dw) - 2, dy - 2, max(wx, wx + sx * dw) + 2, dy + dw + 2))
    # Furniture against the walls.
    for rm in rooms:
        wanted = list(ROOM_FURNITURE[rm.kind])
        rng.shuffle(wanted)
        if rm.kind == "bedroom":
            wanted.remove("bedgroup")
            wanted.insert(0, "bedgroup")
        for kind in wanted[: rng.randint(2, len(wanted))]:
            if kind == "counter":
                place_counter(rng, page, rm, pen, symbols, svg_share)
                continue
            for _ in range(12):
                side = rng.choice(["top", "bottom", "left", "right"])
                piece = orient(make_piece(kind, pen, symbols, svg_share), side, rng.random() < 0.5)
                pw, ph = piece.image.size
                if pw > rm.x1 - rm.x0 or ph > rm.y1 - rm.y0:
                    continue
                gap = pen.m(rng.choice([0, 0, 0.02, 0.05]))
                if side in ("top", "bottom"):
                    x = rng.uniform(rm.x0, rm.x1 - pw)
                    y = rm.y0 + gap if side == "top" else rm.y1 - ph - gap
                else:
                    y = rng.uniform(rm.y0, rm.y1 - ph)
                    x = rm.x0 + gap if side == "left" else rm.x1 - pw - gap
                region = (x, y, x + pw, y + ph)
                if page.free(region, pen.m(0.05)):
                    page.place(piece, x, y)
                    break
        # Room name in the free middle.
        if rng.random() < 0.8:
            text = rng.choice(ROOM_NAMES[rm.kind])
            font = _font(pen.m(rng.uniform(0.18, 0.3)))
            cx, cy = (rm.x0 + rm.x1) / 2, (rm.y0 + rm.y1) / 2
            tb = d.textbbox((cx, cy), text, font=font, anchor="mm")
            if page.free(tb):
                d.text((cx, cy), text, fill=0, font=font, anchor="mm")
                if rng.random() < 0.5:
                    area = f"{(rm.x1 - rm.x0) * (rm.y1 - rm.y0) / pen.ppm**2:.1f} {rng.choice(['m2', 'sqm', 'M2'])}"
                    d.text((cx, tb[3] + 2), area, fill=0, font=_font(font.size * 0.7), anchor="mt")
    draw_dimensions(rng, d, pen, bx0, by0, bx1, by1)
    return page


def place_counter(rng, page: Page, rm: Room, pen: Pen, symbols: Symbols, svg_share: float) -> None:
    """A kitchen counter run along one wall (not labeled: Walkitecture's 'kitchen' class is the stove), with a fridge
    at one end when it fits."""
    side = rng.choice(["top", "bottom", "left", "right"])
    length = (rm.x1 - rm.x0) if side in ("top", "bottom") else (rm.y1 - rm.y0)
    depth = pen.m(0.6)
    run = length * rng.uniform(0.5, 0.9)
    fridge = orient(make_piece("fridge", pen, symbols, svg_share), "top", rng.random() < 0.5)
    counter_len = run - fridge.image.width
    if counter_len < pen.m(0.8):
        return
    img, d = _canvas(run, max(depth, fridge.image.height), 0)
    d.rectangle((0, 0, counter_len, depth), outline=0, width=pen.lw)
    if rng.random() < 0.6:  # a sink bowl would be a labeled sink; keep the counter plain, maybe with joints
        for i in range(1, max(2, round(counter_len / pen.m(0.6)))):
            jx = counter_len * i / max(2, round(counter_len / pen.m(0.6)))
            d.line((jx, depth * 0.85, jx, depth), fill=0, width=1)
    fx = counter_len if rng.random() < 0.5 else 0
    if fx == 0:
        d.rectangle((0, 0, run, depth), fill=255)
        d.rectangle((fridge.image.width, 0, run, depth), outline=0, width=pen.lw)
    img.paste(ImageChops.darker(img.crop((round(fx), 0, round(fx) + fridge.image.width, fridge.image.height)), fridge.image),
              (round(fx), 0))  # fmt: skip
    boxes = [(c, (b[0] + round(fx), b[1], b[2] + round(fx), b[3])) for c, b in fridge.boxes]
    piece = orient(Piece(img, boxes), side, False)
    pw, ph = piece.image.size
    if side in ("top", "bottom"):
        x = rng.uniform(rm.x0, rm.x1 - pw)
        y = rm.y0 if side == "top" else rm.y1 - ph
    else:
        y = rng.uniform(rm.y0, rm.y1 - ph)
        x = rm.x0 if side == "left" else rm.x1 - pw
    if page.free((x, y, x + pw, y + ph), pen.m(0.05)):
        page.place(piece, x, y)


def draw_dimensions(rng, d, pen: Pen, x0, y0, x1, y1) -> None:
    if rng.random() < 0.3:
        return
    off = pen.m(0.6)
    font = _font(pen.m(0.22))
    for a, b, horizontal in ((x0, x1, True), (y0, y1, False)):
        if horizontal:
            y = y1 + off
            d.line((a, y, b, y), fill=0, width=1)
            for t in (a, b):
                d.line((t - 4, y + 4, t + 4, y - 4), fill=0, width=1)
            d.text(((a + b) / 2, y - 2), f"{(b - a) / pen.ppm:.2f}", fill=0, font=font, anchor="mb")
        else:
            x = x0 - off
            d.line((x, a, x, b), fill=0, width=1)
            for t in (a, b):
                d.line((x - 4, t + 4, x + 4, t - 4), fill=0, width=1)


def free_mask_place(rng, page: Page, pen: Pen, symbols: Symbols, svg_share: float, tries: int) -> None:
    """Paste furniture into empty (all-white) areas of a real plan image."""
    import numpy as np

    ink = (np.asarray(page.img) < 128).astype(np.int32)
    integral = np.pad(ink, ((1, 0), (1, 0))).cumsum(0).cumsum(1)

    def empty(x0, y0, x1, y1):
        x0, y0, x1, y1 = int(x0), int(y0), math.ceil(x1), math.ceil(y1)
        return integral[y1, x1] - integral[y0, x1] - integral[y1, x0] + integral[y0, x0] == 0

    kinds = ["deskgroup", "bedgroup", "dresser", "bookshelf", "fridge", "nightstand"]
    for _ in range(tries):
        piece = orient(make_piece(rng.choice(kinds), pen, symbols, svg_share), rng.choice(["top", "bottom", "left", "right"]),
                       rng.random() < 0.5)  # fmt: skip
        pw, ph = piece.image.size
        if pw + 8 >= page.img.width or ph + 8 >= page.img.height:
            continue
        for _ in range(20):
            x, y = rng.uniform(4, page.img.width - pw - 4), rng.uniform(4, page.img.height - ph - 4)
            m = pen.m(0.15)
            region = (max(0, x - m), max(0, y - m), min(page.img.width, x + pw + m), min(page.img.height, y + ph + m))
            if page.free((x, y, x + pw, y + ph), m) and empty(*region):
                page.place(piece, x, y)
                break


def scan_look(rng, img: Image.Image) -> Image.Image:
    """Now and then make the page look photographed or scanned: blur, grey paper, noise."""
    import numpy as np

    if rng.random() > 0.25:
        return img
    img = img.filter(ImageFilter.GaussianBlur(rng.uniform(0.3, 0.7)))
    a = np.asarray(img).astype(np.float32)
    a = a * rng.uniform(0.85, 1.0) + rng.uniform(0, 20)
    a += np.random.default_rng(rng.randrange(1 << 30)).normal(0, rng.uniform(2, 8), a.shape)
    return Image.fromarray(a.clip(0, 255).astype(np.uint8))


def read_yolo(label: Path, w: int, h: int):
    out = []
    if label.exists():
        for ln in label.read_text().splitlines():
            p = ln.split()
            if len(p) == 5:
                c, cx, cy, bw, bh = int(p[0]), *map(float, p[1:])
                out.append((CLASSES[c], ((cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h)))
    return out


def make_one(i: int, out: str, seed: int, symbols_dir: str | None, svg_share: float, backgrounds: list[str],
             bg_share: float, size: int) -> Counter:  # fmt: skip
    rng = random.Random(seed * 1_000_003 + i)
    symbols = Symbols(Path(symbols_dir) if symbols_dir else None)
    pen = Pen(rng, rng.uniform(20, 70))
    if backgrounds and rng.random() < bg_share:
        bg = Path(rng.choice(backgrounds))
        img = Image.open(bg).convert("L")
        labels = read_yolo(bg.parent.parent.parent / "labels" / bg.parent.name / f"{bg.stem}.txt", *img.size)
        page = Page(img, labels, [b for _, b in labels])
        free_mask_place(rng, page, pen, symbols, svg_share, tries=rng.randint(4, 10))
        name = f"synth_bg_{i:06d}"
    else:
        w = size
        h = int(size * rng.choice([1.0, 0.75, 0.6, 1.25]))
        page = draw_plan(rng, (w, h), pen, symbols, svg_share)
        name = f"synth_{i:06d}"
    img = scan_look(rng, page.img)
    split = "val" if rng.random() < 0.1 else "train"
    lines, counts = [], Counter()
    for cls, (x0, y0, x1, y1) in page.labels:
        x0, y0, x1, y1 = max(0, x0), max(0, y0), min(img.width, x1), min(img.height, y1)
        if x1 - x0 < 3 or y1 - y0 < 3:
            continue
        cx, cy, bw, bh = (
            (x0 + x1) / 2 / img.width,
            (y0 + y1) / 2 / img.height,
            (x1 - x0) / img.width,
            (y1 - y0) / img.height,
        )
        lines.append(f"{CLASSES.index(cls)} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}")
        counts[cls] += 1
    if not any(c in NEW for c in counts):
        return Counter()
    outp = Path(out)
    img.save(outp / "images" / split / f"{name}.png", optimize=True)
    (outp / "labels" / split / f"{name}.txt").write_text("\n".join(lines) + "\n")
    return counts


def write_data_yaml(out: Path) -> None:
    if (out / "data.yaml").exists():
        return
    names = "\n".join(f"  {i}: {c}" for i, c in enumerate(CLASSES))
    (out / "data.yaml").write_text(
        f"path: {out.resolve()}\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n{names}\n"
    )


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("out", type=Path)
    p.add_argument("--count", type=int, default=3000)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--start", type=int, default=0, help="first image number, to add more to an existing set")
    p.add_argument("--size", type=int, default=1024, help="page width in pixels")
    p.add_argument("--symbols", type=Path, help="folder of SVG plan symbols (see SVG_SYMBOLS)")
    p.add_argument("--svg-share", type=float, default=0.3)
    p.add_argument("--backgrounds", type=Path, help="a YOLO dataset whose train images get furniture pasted in")
    p.add_argument("--bg-share", type=float, default=0.4)
    p.add_argument("--jobs", type=int, default=os.cpu_count() or 1)
    args = p.parse_args()
    for split in ("train", "val", "test"):
        (args.out / "images" / split).mkdir(parents=True, exist_ok=True)
        (args.out / "labels" / split).mkdir(parents=True, exist_ok=True)
    backgrounds = []
    if args.backgrounds:
        backgrounds = sorted(
            str(f) for f in (args.backgrounds / "images" / "train").glob("*.png") if not f.name.startswith("synth")
        )
    if args.symbols and not Symbols(args.symbols).by_class:
        print(f"warning: no known symbol files in {args.symbols} (expected e.g. desk.svg, fridge.svg)")
    total, made = Counter(), 0
    with ProcessPoolExecutor(args.jobs) as pool:
        jobs = [pool.submit(make_one, i, str(args.out), args.seed, str(args.symbols) if args.symbols else None,
                            args.svg_share, backgrounds, args.bg_share, args.size)
                for i in range(args.start, args.start + args.count)]  # fmt: skip
        for n, job in enumerate(jobs, 1):
            counts = job.result()
            made += bool(counts)
            total.update(counts)
            if n % 500 == 0:
                print(f"[{n}/{args.count}] {made} images")
    write_data_yaml(args.out)
    report = args.out / "synth_report.json"
    old = json.loads(report.read_text()) if report.exists() else {"images": 0, "boxes": {}}
    boxes = Counter(old["boxes"]) + total
    report.write_text(json.dumps({"images": old["images"] + made, "boxes": dict(boxes)}, indent=2))
    print(f"{made} images; boxes per class: {dict(total)}")


if __name__ == "__main__":
    main()

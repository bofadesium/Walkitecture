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

With --whole-house it draws whole houses instead, the way American presentation plans draw them, which is where
v3 misses most on examples/floor-plan-darkmode.png: bathrooms (toilets, vanities with their basins, showers with an X
from corner to corner, bathtubs), kitchens with a stove and a sink in the counter and an island with bar stools,
dining tables with their chairs as plain boxes, closets with a dashed rod and folding doors, and room names written
across the furniture, with their size in feet ("11 x 11-6"). Those plans are kept whatever they hold.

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

    def rounded_rectangle(self, xy, radius=0, *args, **kwargs):
        box, kwargs = _box(xy), _width(kwargs)
        try:
            return super().rounded_rectangle(box, radius, *args, **kwargs)
        except ValueError:  # Pillow fails when the round ends come less than 2 px apart: let them meet
            for side in (box[2] - box[0], box[3] - box[1]):
                if 0 < side - 2 * radius < 2:
                    radius = side / 2
            return super().rounded_rectangle(box, radius, *args, **kwargs)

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
        self.house = False  # --whole-house: American presentation plans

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
    if pen.house and pen.rng.random() < 0.7:  # American plans: a dashed rod, a shelf line, folding doors in front
        _dashed_line(d, x + w * 0.04, y + h * 0.55, x + w * 0.96, y + h * 0.55, pen.thin, max(3, pen.m(0.1)))
        if pen.rng.random() < 0.6:
            d.line((x, y + h * 0.3, x + w, y + h * 0.3), fill=0, width=pen.thin)
        if pen.rng.random() < 0.6:  # bifold doors: zigzags standing out from the front
            n = 2 * pen.rng.randint(1, 2)
            depth = min(h * 0.5, w / n * 0.8)
            for i in range(n):
                a, b = x + w * i / n, x + w * (i + 1) / n
                tip = (a + b) / 2, y + h + depth * pen.rng.uniform(0.4, 1.0)
                d.line((a, y + h, *tip), fill=0, width=pen.thin)
                d.line((*tip, b, y + h), fill=0, width=pen.thin)
        return (x, y, x + w, y + h)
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


def _dashed_line(d, x0, y0, x1, y1, width, dash):
    n = max(1, round(math.hypot(x1 - x0, y1 - y0) / dash))
    for i in range(0, n, 2):
        a, b = i / n, min(1.0, (i + 1) / n)
        d.line((x0 + (x1 - x0) * a, y0 + (y1 - y0) * a, x0 + (x1 - x0) * b, y0 + (y1 - y0) * b), fill=0, width=width)


# --- whole houses (--whole-house): bathrooms, kitchens, dining tables, the way American presentation plans draw them.


def draw_toilet(d, pen, x, y, w, h):
    """The tank against the wall and the bowl in front of it, round or long, sometimes with the seat's line."""
    r = pen.rng
    th = h * r.uniform(0.24, 0.32)
    d.rounded_rectangle((x, y, x + w, y + th), radius=min(w, th) * 0.2, outline=0, width=pen.lw)
    bw = w * r.uniform(0.72, 0.9)
    bx = x + (w - bw) / 2
    d.ellipse((bx, y + th * 0.75, bx + bw, y + h), outline=0, width=pen.lw)
    if r.random() < 0.5:
        o = bw * 0.16
        d.ellipse((bx + o, y + th + o * 0.4, bx + bw - o, y + h - o * 0.8), outline=0, width=pen.thin)
    return (x, y, x + w, y + h)


def draw_shower(d, pen, x, y, w, h):
    """A shower: an X from corner to corner (how American plans draw its floor), a drain, or a glass door."""
    r = pen.rng
    d.rectangle((x, y, x + w, y + h), outline=0, width=pen.lw)
    v = r.choices(range(4), weights=[3, 2, 1, 1])[0]
    o = min(w, h) * r.uniform(0.05, 0.1) if v == 1 else 0
    if o:  # the tray's rim
        d.rectangle((x + o, y + o, x + w - o, y + h - o), outline=0, width=pen.thin)
    if v in (0, 1):
        d.line((x + o, y + o, x + w - o, y + h - o), fill=0, width=pen.thin)
        d.line((x + o, y + h - o, x + w - o, y + o), fill=0, width=pen.thin)
    if v == 2 or v == 3 or r.random() < 0.3:  # the drain
        rr = max(2, min(w, h) * 0.06)
        cy = y + h * (0.5 if v != 3 else 0.4)
        d.ellipse((x + w / 2 - rr, cy - rr, x + w / 2 + rr, cy + rr), outline=0, width=pen.thin)
    if v == 3:  # a glass door along the front
        d.line((x + w * 0.1, y + h - pen.lw * 2, x + w * 0.9, y + h - pen.lw * 2), fill=0, width=pen.thin)
    if r.random() < 0.3:  # tiles
        step = max(4, pen.m(r.uniform(0.15, 0.3)))
        for gx in range(round(x + step), round(x + w - 2), round(step)):
            d.line((gx, y, gx, y + h), fill=0, width=1)
        for gy in range(round(y + step), round(y + h - 2), round(step)):
            d.line((x, gy, x + w, gy), fill=0, width=1)
    return (x, y, x + w, y + h)


def draw_bathtub(d, pen, x, y, w, h):
    """A tub along the wall: its rim, the rounded basin inside and the drain at one end."""
    r = pen.rng
    d.rectangle((x, y, x + w, y + h), outline=0, width=pen.lw)
    o = min(w, h) * r.uniform(0.08, 0.15)
    d.rounded_rectangle((x + o, y + o, x + w - o, y + h - o), radius=(min(w, h) - 2 * o) * r.uniform(0.2, 0.5),
                        outline=0, width=pen.thin)  # fmt: skip
    rr = max(2, min(w, h) * 0.05)
    dx = x + o * 2 + rr if r.random() < 0.5 else x + w - o * 2 - rr
    d.ellipse((dx - rr, y + h / 2 - rr, dx + rr, y + h / 2 + rr), outline=0, width=pen.thin)
    return (x, y, x + w, y + h)


def draw_stove(d, pen, x, y, w, h):
    """A range or cooktop: four burners, two of them larger, sometimes a fifth in the middle. Class 'kitchen'."""
    r = pen.rng
    d.rectangle((x, y, x + w, y + h), outline=0, width=pen.lw)
    big, small = min(w, h) * r.uniform(0.16, 0.21), min(w, h) * r.uniform(0.1, 0.14)
    spots = [(x + w * a, y + h * b) for b in (0.3, 0.7) for a in (0.28, 0.72)]
    sizes = [big, small, small, big] if r.random() < 0.5 else [big, big, small, small]
    for (cx, cy), rr in zip(spots, sizes, strict=True):
        d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), outline=0, width=pen.thin)
        if r.random() < 0.3:
            d.ellipse((cx - rr / 2, cy - rr / 2, cx + rr / 2, cy + rr / 2), outline=0, width=1)
    if r.random() < 0.3:
        rr = small * 0.8
        d.ellipse((x + w / 2 - rr, y + h / 2 - rr, x + w / 2 + rr, y + h / 2 + rr), outline=0, width=pen.thin)
    return (x, y, x + w, y + h)


def draw_basin(d, pen, x, y, w, h, bowls=1):
    """A sink of one or two bowls, oval or square with a second line for its rim, with the drain."""
    r = pen.rng
    v = r.randrange(3)
    gap = w * 0.06 if bowls == 2 else 0
    bw = (w - gap) / bowls
    for i in range(bowls):
        bx = x + i * (bw + gap)
        if v == 0:
            d.ellipse((bx, y, bx + bw, y + h), outline=0, width=pen.lw)
        else:
            d.rounded_rectangle((bx, y, bx + bw, y + h), radius=min(bw, h) * (0.3 if v == 1 else 0.08), outline=0,
                                width=pen.lw)  # fmt: skip
            if v == 2:
                o = min(bw, h) * 0.14
                d.rounded_rectangle((bx + o, y + o, bx + bw - o, y + h - o), radius=min(bw, h) * 0.06, outline=0,
                                    width=pen.thin)  # fmt: skip
        rr = max(1.5, min(bw, h) * 0.06)
        cx, cy = bx + bw / 2, y + h * 0.55
        d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), outline=0, width=1)
    return (x, y, x + w, y + h)


def draw_seat(d, pen, cx, cy, s, away, style):
    """A chair or stool of size s at (cx, cy), its back on the side `away` points to (radians, 0 = right)."""
    h = s / 2
    if style == "round":
        d.ellipse((cx - h, cy - h, cx + h, cy + h), outline=0, width=pen.lw)
        return
    t = away + math.pi / 2  # the shapes below have their back up (-y)

    def turned(pts):
        c, sn = math.cos(t), math.sin(t)
        return [(cx + px * c - py * sn, cy + px * sn + py * c) for px, py in pts]

    if style == "rounded":
        k = s * 0.18
        pts = [(-h + k, -h), (h - k, -h), (h, -h + k), (h, h - k), (h - k, h), (-h + k, h), (-h, h - k), (-h, -h + k)]
        d.polygon(turned(pts), outline=0, width=pen.lw)
    elif style == "back":
        d.polygon(turned([(-h, -h * 0.55), (h, -h * 0.55), (h, h), (-h, h)]), outline=0, width=pen.lw)
        d.polygon(turned([(-h * 1.05, -h), (h * 1.05, -h), (h * 1.05, -h * 0.6), (-h * 1.05, -h * 0.6)]), outline=0,
                  width=pen.thin)  # fmt: skip
    else:
        d.polygon(turned([(-h, -h), (h, -h), (h, h), (-h, h)]), outline=0, width=pen.lw)


LOOKS = ("plain", "curved", "curved", "inset", "soft", "tufted")  # how a sofa's cushions are drawn


def _couch(pen, w, h, seats, look, chaise=0.0, chaise_w=0.0) -> list:
    """A sofa, or an armchair with one seat, w wide and h deep with its back up (-y) and its middle at (0, 0), as
    lines: (points, closed, width). With a chaise it is an L: the seat at its right end reaches `chaise` further
    forward."""
    r = pen.rng
    hw, hh, front = w / 2, h / 2, h / 2 + chaise
    by = -hh + h * r.uniform(0.18, 0.3)  # where the back ends and the seat begins
    arm = min(w * (0.2 if seats == 1 else 0.1), pen.m(r.uniform(0.1, 0.22)))
    xl, xr = -hw + arm, hw - arm
    if chaise:
        outline = [(-hw, -hh), (hw, -hh), (hw, front), (hw - chaise_w, front), (hw - chaise_w, hh), (-hw, hh)]
    elif look == "soft":
        k = min(w, h) * 0.1
        outline = [(-hw + k, -hh), (hw - k, -hh), (hw, -hh + k), (hw, hh - k), (hw - k, hh), (-hw + k, hh),
                   (-hw, hh - k), (-hw, -hh + k)]  # fmt: skip
    else:
        outline = [(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)]
    lines = [(outline, True, pen.lw)]
    if r.random() < 0.5:  # arms from the back to the front, and the back between them
        lines += [([(xl, -hh), (xl, hh)], False, pen.thin), ([(xr, -hh), (xr, front)], False, pen.thin),
                  ([(xl, by), (xr, by)], False, pen.thin)]  # fmt: skip
    else:  # the back across the whole width, and the arms in front of it
        lines += [([(-hw, by), (hw, by)], False, pen.thin), ([(xl, by), (xl, hh)], False, pen.thin),
                  ([(xr, by), (xr, front)], False, pen.thin)]  # fmt: skip
    if chaise:
        cuts = [xl + (hw - chaise_w - xl) * i / (seats - 1) for i in range(seats)] + [xr]
    else:
        cuts = [xl + (xr - xl) * i / seats for i in range(seats + 1)]
    for i, (a, b) in enumerate(zip(cuts[:-1], cuts[1:], strict=True)):
        fy = front if chaise and i == seats - 1 else hh  # the front of this seat
        if i:
            lines.append(([(a, by), (a, hh)], False, pen.thin))
            if look == "tufted":  # the back's cushions too
                lines.append(([(a, -hh), (a, by)], False, pen.thin))
        if look == "curved":  # the seat cushion's front edge, curved
            sag = (fy - by) * r.uniform(0.12, 0.25)
            lines.append(([(a + (b - a) * k / 12, fy - sag * math.sin(math.pi * k / 12)) for k in range(13)], False,
                          pen.thin))  # fmt: skip
        elif look == "inset":  # the seat cushion as a box of its own
            e = min(b - a, fy - by) * 0.1
            lines.append(([(a + e, by + e), (b - e, by + e), (b - e, fy - e), (a + e, fy - e)], True, pen.thin))
    return lines


def draw_couch(d, cx, cy, away, lines) -> None:
    """Draw `_couch`'s lines with their middle at (cx, cy) and the back on the side `away` points to (radians, 0 =
    right)."""
    t = away + math.pi / 2
    c, s = math.cos(t), math.sin(t)
    for pts, closed, width in lines:
        xy = [(cx + px * c - py * s, cy + px * s + py * c) for px, py in pts]
        if closed:
            d.polygon(xy, outline=0, width=width)
        else:
            d.line(xy, fill=0, width=width, joint="curve" if len(xy) > 2 else None)


def draw_sofa(d, pen, x, y, w, h):
    """A sofa with its back to the wall: two or three seats, and now and then a chaise at one end that makes it an L
    reaching further into the room. Its box is all of it."""
    r = pen.rng
    seats = 2 if w < pen.m(1.8) else r.choice([2, 3, 3])
    chaise = pen.m(r.uniform(0.5, 0.8)) if seats == 3 and r.random() < 0.3 else 0.0
    draw_couch(d, x + w / 2, y + h / 2, -math.pi / 2, _couch(pen, w, h, seats, r.choice(LOOKS), chaise,
                                                              w * r.uniform(0.3, 0.4)))  # fmt: skip
    return (x, y, x + w, y + h + chaise)


def _table_shape(d, shape, box, **kw):
    if shape == "round":
        d.ellipse(box, **kw)
    elif shape == "oval":
        d.rounded_rectangle(box, radius=(box[3] - box[1]) / 2, **kw)
    else:
        d.rectangle(box, **kw)


def _seats_around(pen, img, table_mask, seats, s, style) -> list:
    """Draw the seats on img, hidden where they go under the table; their boxes are the part one sees."""
    boxes = []
    for cx, cy, away in seats:
        layer = Image.new("L", img.size, 255)
        draw_seat(_Draw(layer), pen, cx, cy, s, away, style)
        if table_mask is not None:
            layer = ImageChops.lighter(layer, table_mask)
        bb = ImageChops.invert(layer).getbbox()
        if bb and bb[2] - bb[0] >= 3 and bb[3] - bb[1] >= 3:
            img.paste(ImageChops.darker(img, layer))
            boxes.append(("chair", bb))
    return boxes


def make_diningset(pen) -> Piece:
    """A dining table with its chairs, standing free: square-ended, long and round-ended, or round, with 4 to 10
    chairs drawn one way, sometimes pushed in under the table."""
    r = pen.rng
    style = r.choice(["plain", "plain", "rounded", "back", "round"])
    shape = r.choice(["rect", "rect", "oval", "round"])
    s = pen.m(r.uniform(0.38, 0.5))
    tuck = r.uniform(-0.15, 0.35) * s  # how far the chairs go under the table; less than 0 is a gap
    if shape == "round":
        tw = th = pen.m(r.uniform(0.9, 1.3))
    else:
        per_side = r.choice([1, 2, 2, 3, 3, 4])
        tw = max(pen.m(0.6) * per_side + pen.m(r.uniform(0.1, 0.4)), pen.m(0.8))
        th = pen.m(r.uniform(0.8, 1.05))
    pad = pen.lw * 2 + 2
    img = Image.new("L", (math.ceil(tw + 2 * s + 2 * pad), math.ceil(th + 2 * s + 2 * pad)), 255)
    tx, ty = pad + s, pad + s
    seats = []
    if shape == "round":
        n, a0, radius = r.choice([4, 4, 5, 6]), r.uniform(0, 2 * math.pi), tw / 2 + s / 2 - tuck
        for k in range(n):
            a = a0 + 2 * math.pi * k / n
            seats.append((tx + tw / 2 + radius * math.cos(a), ty + th / 2 + radius * math.sin(a), a))
    else:
        for k in range(per_side):
            cx = tx + tw * (k + 0.5) / per_side
            seats += [(cx, ty - s / 2 + tuck, -math.pi / 2), (cx, ty + th + s / 2 - tuck, math.pi / 2)]
        if r.random() < 0.6:  # one at each end
            seats += [(tx - s / 2 + tuck, ty + th / 2, math.pi), (tx + tw + s / 2 - tuck, ty + th / 2, 0.0)]
    table = (tx, ty, tx + tw, ty + th)
    mask = Image.new("L", img.size, 0)
    _table_shape(_Draw(mask), shape, table, fill=255)
    boxes = _seats_around(pen, img, mask, seats, s, style)
    d = _Draw(img)
    _table_shape(d, shape, table, outline=0, width=pen.lw)
    if r.random() < 0.25:  # an inner line
        o = min(tw, th) * 0.08
        _table_shape(d, shape, (tx + o, ty + o, tx + tw - o, ty + th - o), outline=0, width=pen.thin)
    return Piece(img, [*boxes, ("table", table)])


def make_island(pen) -> Piece:
    """A kitchen island, standing free, with bar stools along one side and now and then a sink. The island itself
    has no class; the stools are chairs."""
    r = pen.rng
    w, h = pen.m(r.uniform(1.2, 2.6)), pen.m(r.uniform(0.6, 1.0))
    s = pen.m(r.uniform(0.33, 0.45))
    gap = pen.m(r.uniform(0.0, 0.12))
    pad = pen.lw * 2 + 2
    img = Image.new("L", (math.ceil(w + 2 * pad), math.ceil(h + gap + s + 2 * pad)), 255)
    n = max(2, min(5, int(w / pen.m(0.55))))
    seats = [(pad + w * (k + 0.5) / n, pad + h + gap + s / 2, math.pi / 2) for k in range(n)]
    boxes = _seats_around(pen, img, None, seats, s, r.choice(["plain", "rounded", "round"]))
    d = _Draw(img)
    d.rectangle((pad, pad, pad + w, pad + h), outline=0, width=pen.lw)
    if r.random() < 0.4:
        bw, bh = pen.m(r.uniform(0.45, 0.8)), h * 0.5
        bx = pad + (w - bw) * r.uniform(0.2, 0.8)
        boxes.append(("sink", draw_basin(d, pen, bx, pad + h * 0.2, bw, bh, 2 if bw > pen.m(0.65) else 1)))
    return Piece(img, boxes)


def make_vanity(pen) -> Piece:
    """A bathroom counter against the wall with one or two basins, labeled as one sink: the whole fixture, as
    detector/eval counts a double vanity."""
    r = pen.rng
    w, h = pen.m(r.uniform(0.6, 1.8)), pen.m(r.uniform(0.45, 0.6))
    pad = pen.lw * 2
    img, d = _canvas(w, h, pad)
    d.rectangle((pad, pad, pad + w, pad + h), outline=0, width=pen.lw)
    n = 2 if w > pen.m(1.3) and r.random() < 0.6 else 1
    bw, bh = min(w / n * 0.8, pen.m(r.uniform(0.4, 0.55))), h * r.uniform(0.55, 0.7)
    for i in range(n):
        cx = pad + w * (i + 0.5) / n
        draw_basin(d, pen, cx - bw / 2, pad + (h - bh) * r.uniform(0.35, 0.65), bw, bh)
    return _crop(img, [("sink", (pad, pad, pad + w, pad + h))], pad)


def make_sofagroup(pen) -> Piece:
    """A living room's seats around a coffee table, standing free as presentation plans draw them: a sofa, and a
    second one across from it or at a right angle, or armchairs, square to the table or at 45°, now and then side
    tables at the sofa's ends. Sofas and armchairs are labeled sofa (the app makes a sofa of up to 1.3 m an
    armchair), coffee and side tables table."""
    r = pen.rng
    look = r.choice(LOOKS)
    depth, gap = pen.m(r.uniform(0.8, 1.0)), pen.m(r.uniform(0.35, 0.55))
    round_table = r.random() < 0.25
    if round_table:
        tw = th = pen.m(r.uniform(0.7, 1.0))
    else:
        tw, th = pen.m(r.uniform(0.9, 1.4)), pen.m(r.uniform(0.5, 0.8))
    sofa_w, other_w = pen.m(r.uniform(1.7, 2.4)), pen.m(r.uniform(1.4, 2.2))
    aw, ad = pen.m(r.uniform(0.75, 0.95)), pen.m(r.uniform(0.75, 0.9))
    plan = r.choice(["one", "facing", "corner", "corner"])
    side = r.choice([-1, 1])  # the corner sofa's side
    o = math.ceil(sofa_w + other_w + depth + ad + gap + pen.m(0.5))  # the table's middle, on a canvas twice that
    img = Image.new("L", (2 * o, 2 * o), 255)
    boxes = []
    near = 2 * round(pen.m(0.04)) + 1  # how close two pieces may come, in px (odd)

    def put(label, draw) -> None:
        """Draw one piece unless it would touch one drawn before. Their boxes may overlap: an armchair at 45° has
        a box larger than itself."""
        layer = Image.new("L", img.size, 255)
        draw(_Draw(layer))
        bb = ImageChops.invert(layer).getbbox()
        grown = layer.filter(ImageFilter.MinFilter(near))
        if bb and not ImageChops.invert(ImageChops.lighter(grown, img)).point(lambda v: 255 * (v > 127)).getbbox():
            img.paste(ImageChops.darker(img, layer))
            boxes.append((label, bb))

    def couch(cx, cy, away, w, h, seats):
        return lambda d: draw_couch(d, o + cx, o + cy, away, _couch(pen, w, h, seats, look))

    if r.random() < 0.85:
        table = (o - tw / 2, o - th / 2, o + tw / 2, o + th / 2)
        put("table", lambda d: _table_shape(d, "round" if round_table else "rect", table, outline=0, width=pen.lw))
    e = pen.m(0.05)
    sx = side * (tw / 2 + gap - e - sofa_w / 2) if plan == "corner" else 0.0  # the main sofa's middle
    sy = th / 2 + gap + depth / 2
    put("sofa", couch(sx, sy, math.pi / 2, sofa_w, depth, 3 if sofa_w > pen.m(1.9) else 2))
    if plan == "facing":
        put("sofa", couch(0, -sy, -math.pi / 2, other_w, depth, 3 if other_w > pen.m(1.9) else 2))
    elif plan == "corner":
        put("sofa", couch(side * (tw / 2 + gap + depth / 2), th / 2 + gap - e - other_w / 2, 0 if side > 0 else math.pi,
                          other_w, depth, 3 if other_w > pen.m(1.9) else 2))  # fmt: skip
    q = (gap * 0.7 + ad / 2) / math.sqrt(2)
    spots = [(-(tw / 2 + gap + ad / 2), 0.0), (tw / 2 + gap + ad / 2, 0.0), (-(tw / 2 + q), -(th / 2 + q)),
             (tw / 2 + q, -(th / 2 + q)), (0.0, -(th / 2 + gap + ad / 2))]  # fmt: skip
    r.shuffle(spots)
    for cx, cy in spots[: r.choice([0, 1, 2, 2]) if plan != "corner" else r.choice([0, 1, 1])]:
        put("sofa", couch(cx, cy, math.atan2(cy, cx), aw, ad, 1))
    if r.random() < 0.4:  # side tables at the main sofa's ends
        st, shape = pen.m(r.uniform(0.45, 0.6)), "round" if r.random() < 0.3 else "rect"
        for end in (-1, 1):
            x = sx + end * (sofa_w / 2 + pen.m(0.08) + st / 2)
            box = (o + x - st / 2, o + sy - st / 2, o + x + st / 2, o + sy + st / 2)
            put("table", lambda d, box=box: _table_shape(d, shape, box, outline=0, width=pen.lw))
    return _trim(img, boxes, pen.lw * 2)


def _trim(img: Image.Image, boxes, pad) -> Piece:
    """Cut a drawing down to its ink and `pad` around it, moving its boxes along."""
    x0, y0, x1, y1 = ImageChops.invert(img).getbbox()
    x0, y0, x1, y1 = max(0, x0 - pad), max(0, y0 - pad), min(img.width, x1 + pad), min(img.height, y1 + pad)
    return Piece(img.crop((x0, y0, x1, y1)), [(c, (b[0] - x0, b[1] - y0, b[2] - x0, b[3] - y0)) for c, b in boxes])


DRAW = {"desk": draw_desk, "dresser": draw_dresser, "nightstand": draw_nightstand, "bookshelf": draw_bookshelf,
        "fridge": draw_fridge, "bed": draw_bed, "closet": draw_closet, "table": draw_table, "toilet": draw_toilet,
        "shower": draw_shower, "bathtub": draw_bathtub, "sofa": draw_sofa}  # fmt: skip
SIZES = {  # (width along the wall, depth) ranges in metres
    "desk": ((1.0, 1.8), (0.5, 0.8)), "dresser": ((0.8, 1.6), (0.4, 0.6)), "nightstand": ((0.35, 0.6), (0.35, 0.5)),
    "bookshelf": ((0.6, 2.4), (0.25, 0.4)), "fridge": ((0.6, 0.9), (0.6, 0.75)), "closet": ((0.9, 2.4), (0.55, 0.65)),
    "table": ((0.8, 1.8), (0.7, 1.0)), "toilet": ((0.38, 0.5), (0.62, 0.76)), "shower": ((0.8, 1.6), (0.8, 1.0)),
    "bathtub": ((1.5, 1.8), (0.7, 0.8)), "sofa": ((1.5, 2.4), (0.8, 0.95)),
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
    if kind == "diningset":
        return make_diningset(pen)
    if kind == "island":
        return make_island(pen)
    if kind == "vanity":
        return make_vanity(pen)
    if kind == "sofagroup":
        return make_sofagroup(pen)
    if kind == "wet":
        kind = r.choice(["shower", "shower", "bathtub"])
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
    # a door swing, folding doors, a chaise
    extra = w if kind == "fridge" else h * 0.6 if kind == "closet" and pen.house else h if kind == "sofa" else 0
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
    centre: tuple[float, float] | None = None  # the middle of a free-standing table, for the room's name


def split_rooms(
    rng: random.Random, rect, min_side: float, depth=0, max_side: float | None = None
) -> list[tuple[float, float, float, float]]:
    """Rooms, by cutting `rect` in two again and again. With `max_side`, as in a house, no room stays longer than
    that where it can be cut."""
    x0, y0, x1, y1 = rect
    w, h = x1 - x0, y1 - y0
    too_long = max_side is not None and max(w, h) > max_side and max(w, h) >= 2 * min_side
    if not too_long and (depth > 4 or (w < 2 * min_side and h < 2 * min_side) or (depth >= 2 and rng.random() < 0.3)):
        return [rect]
    if w >= h and w >= 2 * min_side or h < 2 * min_side:
        cut = rng.uniform(x0 + min_side, x1 - min_side)
        return split_rooms(rng, (x0, y0, cut, y1), min_side, depth + 1, max_side) + split_rooms(
            rng, (cut, y0, x1, y1), min_side, depth + 1, max_side
        )
    cut = rng.uniform(y0 + min_side, y1 - min_side)
    return split_rooms(rng, (x0, y0, x1, cut), min_side, depth + 1, max_side) + split_rooms(
        rng, (x0, cut, x1, y1), min_side, depth + 1, max_side
    )


ROOM_FURNITURE = {
    "bedroom": ["bedgroup", "dresser", "closet", "deskgroup", "bookshelf", "nightstand"],
    "office": ["deskgroup", "deskgroup", "bookshelf", "bookshelf", "dresser"],
    "kitchen": ["fridge", "counter", "fridge"],
    "living": ["bookshelf", "bookshelf", "dresser", "deskgroup", "table"],
}
ROOM_NAMES = {"bedroom": ["BEDROOM", "BED", "MASTER BED", "DORMITORIO", "BR"], "office": ["OFFICE", "STUDY", "ESTUDIO"],
              "kitchen": ["KITCHEN", "COCINA", "KIT."], "living": ["LIVING", "LIVING ROOM", "FAMILY", "SALA"],
              "bath": ["BATH", "BATH 2", "P. BATH", "MASTER BATH", "WC", "BANO"],
              "dining": ["DINING", "DINING ROOM", "DINE", "COMEDOR"]}  # fmt: skip
# --whole-house: what each kind of room gets (the first one always), and how often each kind comes.
HOUSE_FURNITURE = {
    "bedroom": ["bedgroup", "closet", "dresser", "deskgroup", "bookshelf", "nightstand"],
    "office": ["deskgroup", "bookshelf", "bookshelf", "dresser"],
    "kitchen": ["counter", "island", "fridge", "diningset"],  # an eat-in kitchen
    "living": ["sofagroup", "bookshelf", "dresser", "table", "deskgroup", "diningset"],  # a great room
    "bath": ["toilet", "vanity", "wet"],  # all three, in any order: the last one fits least often
    "dining": ["diningset", "dresser", "bookshelf"],
}
ALWAYS = {"bath": 3}  # how many of its first pieces a house's room always gets, in any order, if not 1
FREE_STANDING = {"diningset", "island", "sofagroup"}
BOLD = (24, 32, 1000)  # a room name's stroke is its size over one of these: bold, semibold or regular


def house_kinds(rng: random.Random, areas: list[float]) -> list[str]:
    """What each room of a house is, from the rooms' areas in m²: one living room and one kitchen among the
    largest, a bathroom for about every five rooms among the smallest, a dining room in most houses, a family room
    in some large ones, and bedrooms and offices for the rest."""
    n, kinds = len(areas), [""] * len(areas)
    if n <= 2:  # a part of a house, drawn large
        kinds = rng.sample(["living", "bedroom", "kitchen", "dining", "bath"], n)
        return ["bedroom" if kind == "bath" and area > 16 else kind for kind, area in zip(kinds, areas, strict=True)]

    def give(kind: str, rooms: list[int]) -> None:
        free = [i for i in rooms if not kinds[i]]
        if free:
            kinds[rng.choice(free)] = kind

    largest = sorted(range(n), key=lambda i: -areas[i])
    give("living", largest[:2])
    if n >= 2:
        give("kitchen", [i for i in largest if not kinds[i]][:3])
    for _ in range(max(1, round(n / 5)) if n >= 3 else 0):
        give("bath", [i for i in largest[::-1] if not kinds[i]][:1])
    if n >= 6 and rng.random() < 0.75:
        give("dining", [i for i in largest if not kinds[i] and areas[i] >= 8][:3])
    if n >= 10 and rng.random() < 0.4:
        give("living", [i for i in largest if not kinds[i]][:2])
    for i, area in enumerate(areas):
        if not kinds[i]:
            kinds[i] = rng.choices(["office", "bath"], [3, 1])[0] if area <= 7 else rng.choices(
                ["bedroom", "office"], [4, 1])[0]  # fmt: skip
    return kinds


def feet(metres: float) -> str:
    """A length as American plans write it in a room: 11-6 is 11 ft 6 in, to the half foot."""
    ft = round(metres / 0.3048 * 2) / 2
    return f"{int(ft)}-6" if ft % 1 else f"{int(ft)}"


class Page:
    def __init__(self, img: Image.Image, labels=None, taken=None):
        self.img, self.draw = img, _Draw(img)
        self.labels: list[tuple[str, tuple[float, float, float, float]]] = list(labels or [])
        self.taken: list[tuple[float, float, float, float]] = list(taken or [])
        self.rooms: list[Room] = []  # a drawn plan's rooms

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


def draw_plan(rng: random.Random, size: tuple[int, int], pen: Pen, symbols: Symbols, svg_share: float,
              whole_house: bool = False) -> Page:  # fmt: skip
    page = Page(Image.new("L", size, 255))
    d = page.draw
    margin = pen.m(1.2)
    bx0, by0 = margin + rng.uniform(0, pen.m(1)), margin + rng.uniform(0, pen.m(1))
    bx1, by1 = size[0] - margin - rng.uniform(0, pen.m(1)), size[1] - margin - rng.uniform(0, pen.m(1))
    min_side = pen.m(rng.uniform(2.2, 3.4) if whole_house else rng.uniform(2.6, 3.6))
    max_side = pen.m(rng.uniform(6, 8)) if whole_house else None  # a house has rooms, no halls
    rects = split_rooms(rng, (bx0, by0, bx1, by1), min_side, max_side=max_side)
    wall = max(2, pen.m(rng.uniform(0.1, 0.25)))
    filled = rng.random() < 0.5
    if whole_house:
        kinds = house_kinds(rng, [(x1 - x0) * (y1 - y0) / pen.ppm**2 for x0, y0, x1, y1 in rects])
    else:
        kinds = [rng.choices(list(ROOM_FURNITURE), weights=[4, 2, 2, 2])[0] for _ in rects]
    rooms = [Room(*rect, kind) for rect, kind in zip(rects, kinds, strict=True)]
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
        always = 1
        if whole_house:
            always = ALWAYS.get(rm.kind, 1)
            fixed, wanted = HOUSE_FURNITURE[rm.kind][:always], HOUSE_FURNITURE[rm.kind][always:]
            rng.shuffle(wanted)
            if always > 1:
                rng.shuffle(fixed)
            wanted = fixed + wanted
        else:
            wanted = list(ROOM_FURNITURE[rm.kind])
            rng.shuffle(wanted)
            if rm.kind == "bedroom":
                wanted.remove("bedgroup")
                wanted.insert(0, "bedgroup")
        for kind in wanted[: max(always, rng.randint(2, len(wanted)))]:
            if kind == "counter":
                place_counter(rng, page, rm, pen, symbols, svg_share)
                continue
            if kind in FREE_STANDING:
                if place_free(rng, page, rm, kind, pen, symbols, svg_share) or kind != "sofagroup":
                    continue
                kind = "sofa"  # no room for the group: a sofa against a wall
            for _ in range(40 if whole_house else 12):
                side = rng.choice(["top", "bottom", "left", "right"])
                piece = orient(make_piece(kind, pen, symbols, svg_share), side, rng.random() < 0.5)
                pw, ph = piece.image.size
                if pw > rm.x1 - rm.x0 or ph > rm.y1 - rm.y0:
                    continue
                gap = pen.m(rng.choice([0, 0, 0.02, 0.05]))
                corner = whole_house and rng.random() < 0.5  # in a corner, as a bathroom is fitted out
                if side in ("top", "bottom"):
                    x = rng.choice([rm.x0, rm.x1 - pw]) if corner else rng.uniform(rm.x0, rm.x1 - pw)
                    y = rm.y0 + gap if side == "top" else rm.y1 - ph - gap
                else:
                    y = rng.choice([rm.y0, rm.y1 - ph]) if corner else rng.uniform(rm.y0, rm.y1 - ph)
                    x = rm.x0 + gap if side == "left" else rm.x1 - pw - gap
                region = (x, y, x + pw, y + ph)
                if page.free(region, pen.m(0.05)):
                    page.place(piece, x, y)
                    break
        if whole_house and rng.random() < 0.85:
            write_room_name(rng, page, rm, pen)
            continue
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
    page.rooms = rooms
    return page


def place_free(rng, page: Page, rm: Room, kind: str, pen: Pen, symbols: Symbols, svg_share: float) -> bool:
    """A group that stands free in the room, such as a dining table with its chairs: whether it found a place."""
    side = rng.choice(["top", "bottom", "left", "right"])
    piece = orient(make_piece(kind, pen, symbols, svg_share), side, False)
    pw, ph = piece.image.size
    m = pen.m(0.2)
    for _ in range(20):
        if pw + 2 * m > rm.x1 - rm.x0 or ph + 2 * m > rm.y1 - rm.y0:
            return False
        x, y = rng.uniform(rm.x0 + m, rm.x1 - pw - m), rng.uniform(rm.y0 + m, rm.y1 - ph - m)
        if page.free((x, y, x + pw, y + ph), pen.m(0.1)):
            page.place(piece, x, y)
            tables = [b for c, b in piece.boxes if c == "table"]
            if kind == "diningset" and tables:
                b = tables[0]
                rm.centre = (x + (b[0] + b[2]) / 2, y + (b[1] + b[3]) / 2)
            return True
    return False


def write_room_name(rng, page: Page, rm: Room, pen: Pen) -> None:
    """The room's name and size in its middle, in bold, as presentation plans write them: across whatever stands
    there, such as the bed or the dining table."""
    d = page.draw
    name = rng.choice(ROOM_NAMES[rm.kind])
    w, h = (rm.x1 - rm.x0) / pen.ppm, (rm.y1 - rm.y0) / pen.ppm
    size = rng.choice([f"{feet(w)} x {feet(h)}", f"{feet(h)} x {feet(w)}", f"{w:.1f} x {h:.1f}"])
    font = _font(pen.m(rng.uniform(0.22, 0.4)))
    bold = round(font.size / rng.choice(BOLD))
    cx, cy = rm.centre if rm.centre and rng.random() < 0.7 else ((rm.x0 + rm.x1) / 2, (rm.y0 + rm.y1) / 2)
    lines = [name, size] if rng.random() < 0.7 else [name]
    gap = font.size * 1.15
    y = cy - gap * (len(lines) - 1) / 2
    for text in lines:
        bold_text(d, (cx, y), text, font, bold)
        y += gap


def bold_text(d, centre: tuple[float, float], text: str, font, stroke: int) -> None:
    """`text` centred on `centre`, its lines `stroke` px thicker and its letters that much further apart, as a bold
    font draws them: Pillow's own font has no bold."""
    advance = [font.getlength(c) + 2 * stroke for c in text]
    x = centre[0] - (sum(advance) - 2 * stroke) / 2
    for c, step in zip(text, advance, strict=True):
        d.text((x + stroke, centre[1]), c, fill=0, font=font, anchor="lm", stroke_width=stroke, stroke_fill=0)
        x += step


def place_counter(rng, page: Page, rm: Room, pen: Pen, symbols: Symbols, svg_share: float) -> None:
    """A kitchen counter run along one wall (not labeled: Walkitecture's 'kitchen' class is the stove), with a fridge
    at one end when it fits. A house's kitchen has its counter along a long wall, or another one where a door is in
    the way."""
    sides = ["top", "bottom", "left", "right"]
    if not pen.house:
        _counter(rng, page, rm, pen, symbols, svg_share, rng.choice(sides))
        return
    rng.shuffle(sides)
    sides.sort(key=lambda side: -((rm.x1 - rm.x0) if side in ("top", "bottom") else (rm.y1 - rm.y0)))
    for side in sides:
        if _counter(rng, page, rm, pen, symbols, svg_share, side):
            return


def _counter(rng, page: Page, rm: Room, pen: Pen, symbols: Symbols, svg_share: float, side: str) -> bool:
    """One try of `place_counter`, along `side`: whether it was placed."""
    length = (rm.x1 - rm.x0) if side in ("top", "bottom") else (rm.y1 - rm.y0)
    depth = pen.m(0.6)
    run = length * (rng.uniform(0.7, 0.95) if pen.house else rng.uniform(0.5, 0.9))
    fridge = orient(make_piece("fridge", pen, symbols, svg_share), "top", rng.random() < 0.5)
    counter_len = run - fridge.image.width
    if counter_len < pen.m(0.8):
        return False
    img, d = _canvas(run, max(depth, fridge.image.height), 0)
    d.rectangle((0, 0, counter_len, depth), outline=0, width=pen.lw)
    if not pen.house and rng.random() < 0.6:  # a sink bowl would be a labeled sink: keep it plain, maybe with joints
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
    if pen.house:  # a stove and a sink in the counter (classes kitchen and sink)
        c0 = fridge.image.width if fx == 0 else 0
        sw, kw = pen.m(rng.uniform(0.6, 0.9)), pen.m(rng.uniform(0.5, 0.95))
        room = counter_len - sw - kw - pen.m(0.2)
        if room < 0 and counter_len - sw - pen.m(0.1) > 0:  # too short for both: the stove alone
            kw, room = 0, counter_len - sw - pen.m(0.1)
        if room >= 0:
            a = c0 + pen.m(0.05) + rng.uniform(0, room / 2)
            b = a + sw + pen.m(0.1) + rng.uniform(0, room / 2)
            (sx, kx) = (a, b) if rng.random() < 0.5 or not kw else (b - sw + kw, a)  # either order
            if rng.random() < 0.5:  # a range, as deep as the counter
                boxes.append(("kitchen", draw_stove(d, pen, sx, 0, sw, depth)))
            else:  # a cooktop
                boxes.append(("kitchen", draw_stove(d, pen, sx, depth * 0.1, sw, depth * 0.8)))
            if kw:
                bowls = 2 if kw > pen.m(0.7) and rng.random() < 0.7 else 1
                boxes.append(("sink", draw_basin(d, pen, kx, depth * 0.15, kw, depth * 0.65, bowls)))
    piece = orient(Piece(img, boxes), side, False)
    pw, ph = piece.image.size
    if side in ("top", "bottom"):
        x = rng.uniform(rm.x0, rm.x1 - pw)
        y = rm.y0 if side == "top" else rm.y1 - ph
    else:
        y = rng.uniform(rm.y0, rm.y1 - ph)
        x = rm.x0 if side == "left" else rm.x1 - pw
    if not page.free((x, y, x + pw, y + ph), pen.m(0.05)):
        return False
    page.place(piece, x, y)
    return True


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
             bg_share: float, size: int, whole_house: bool = False) -> Counter:  # fmt: skip
    rng = random.Random(seed * 1_000_003 + i)
    symbols = Symbols(Path(symbols_dir) if symbols_dir else None)
    pen = Pen(rng, rng.uniform(35, 100) if whole_house else rng.uniform(20, 70))  # pictures of houses are drawn larger
    pen.house = whole_house
    if backgrounds and rng.random() < bg_share and not whole_house:
        bg = Path(rng.choice(backgrounds))
        img = Image.open(bg).convert("L")
        labels = read_yolo(bg.parent.parent.parent / "labels" / bg.parent.name / f"{bg.stem}.txt", *img.size)
        page = Page(img, labels, [b for _, b in labels])
        free_mask_place(rng, page, pen, symbols, svg_share, tries=rng.randint(4, 10))
        name = f"synth_bg_{i:06d}"
    else:
        w = size
        h = int(size * rng.choice([1.0, 0.75, 0.6, 1.25]))
        page = draw_plan(rng, (w, h), pen, symbols, svg_share, whole_house)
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
    if not counts or not (whole_house or any(c in NEW for c in counts)):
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
    p.add_argument("--whole-house", action="store_true", help="bathrooms, kitchens and dining tables too, drawn the "
                   "way American presentation plans draw them")  # fmt: skip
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
                            args.svg_share, backgrounds, args.bg_share, args.size, args.whole_house)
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

"""Makes the pictures of the viewer's outdoors (frontend/public/outdoors) from CC0 photos.

    python3 frontend/scripts/make_outdoor_images.py [--cache DIR]        (needs Pillow and numpy)

Sources: Poly Haven and ambientCG, both CC0 (credits: frontend/public/outdoors/CREDITS.md). They are downloaded once
into the cache folder. What it writes:

* `<name>-sky.jpg`, `<name>-horizon.jpg`: a 360° photo's sky, and a sharper strip of it around the horizon. The ground
  part of the photo is left out: the viewer builds the ground in 3D.
* Materials (`turf.jpg`, `boards.jpg`, ...): square, repeating and *neutral*. The photo's own average color is divided
  out, so its average is a mid grey (half of white in linear light) and the viewer can give it any color.
* `leaves.jpg`: four leafy twigs (three broadleaf, one conifer) put together from photos of single leaves. The upper
  half is the color, the lower half the cut-out mask.
"""

import argparse
import io
import json
import math
import random
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent.parent / "public" / "outdoors"
SKIES = {"suburban": "rural_asphalt_road", "rural": "horn-koppe_spring"}
# name: (source, asset, size in px, how much of the photo's own color variation to keep)
MATERIALS = {
    "turf": ("ambientcg", "Grass005", 1024, 0.6),
    "boards": ("polyhaven", "brown_planks_03", 1024, 0.8),
    "siding": ("polyhaven", "brown_planks_05", 512, 0.0),
    "metal": ("polyhaven", "box_profile_metal_sheet", 512, 0.0),
    "shingles": ("ambientcg", "RoofingTiles003", 512, 0.3),
    "bark": ("polyhaven", "bark_brown_02", 512, 0.15),
    "asphalt": ("ambientcg", "Asphalt031", 512, 0.0),
    "concrete": ("ambientcg", "Concrete034", 512, 0.0),
    "gravel": ("polyhaven", "gravel_floor_02", 512, 0.6),
}
HORIZON = (-3.0, 14.0)  # degrees above the horizon that the sharp strip covers
SKY_WIDTH, HORIZON_WIDTH = 4096, 8192
TWIG = 512  # px, one twig of leaves.jpg

Image.MAX_IMAGE_PIXELS = None


def fetch(url: str, cache: Path, name: str) -> bytes:
    path = cache / name
    if not path.exists():
        request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        path.write_bytes(urllib.request.urlopen(request, timeout=300).read())
    return path.read_bytes()


def polyhaven(asset: str, cache: Path) -> dict:
    return json.loads(fetch(f"https://api.polyhaven.com/files/{asset}", cache, f"{asset}.json"))


def ambientcg(asset: str, kind: str, cache: Path) -> Image.Image:
    archive = fetch(f"https://ambientcg.com/get?file={asset}_1K-JPG.zip", cache, f"{asset}.zip")
    with zipfile.ZipFile(io.BytesIO(archive)) as files:
        return Image.open(io.BytesIO(files.read(f"{asset}_1K-JPG_{kind}.jpg"))).convert("RGB")


def photo(source: str, asset: str, cache: Path) -> Image.Image:
    if source == "ambientcg":
        return ambientcg(asset, "Color", cache)
    url = polyhaven(asset, cache)["Diffuse"]["1k"]["jpg"]["url"]
    return Image.open(io.BytesIO(fetch(url, cache, f"{asset}.jpg"))).convert("RGB")


def make_sky(name: str, asset: str, cache: Path) -> None:
    url = polyhaven(asset, cache)["tonemapped"]["url"]
    pano = Image.open(io.BytesIO(fetch(url, cache, f"{asset}.jpg"))).convert("RGB")
    width, height = pano.size
    low, high = HORIZON

    def row(degrees: float) -> float:
        return (90 - degrees) / 180 * height

    sky = pano.resize((SKY_WIDTH, round(SKY_WIDTH / 360 * (90 - high))), Image.LANCZOS, (0, 0, width, row(high)))
    sky.save(OUT / f"{name}-sky.jpg", quality=86)
    strip = (0, row(high), width, row(low))
    horizon = pano.resize((HORIZON_WIDTH, round(HORIZON_WIDTH / 360 * (high - low))), Image.LANCZOS, strip)
    horizon.save(OUT / f"{name}-horizon.jpg", quality=84)


def neutral(image: Image.Image, keep_color: float) -> Image.Image:
    """The picture with its average color divided out: the average becomes 0.5 in linear light."""
    linear = (np.asarray(image, dtype=np.float32) / 255) ** 2  # the viewer's shaders square colors too
    relative = linear / linear.mean(axis=(0, 1))
    grey = relative.mean(axis=2, keepdims=True)
    relative = grey + (relative - grey) * keep_color
    # Keep slow changes of brightness out: they are what gives a repeating picture away.
    small = Image.fromarray((np.clip(relative.mean(axis=2) / 3, 0, 1) * 255).astype(np.uint8))
    tiled = Image.new("L", (small.width * 3, small.height * 3))
    for i in range(9):
        tiled.paste(small, (i % 3 * small.width, i // 3 * small.height))
    tiled = tiled.resize((192, 192), Image.BOX).filter(ImageFilter.GaussianBlur(12)).resize(tiled.size, Image.BICUBIC)
    slow = np.asarray(tiled.crop((small.width, small.height, 2 * small.width, 2 * small.height)), dtype=np.float32)
    relative = relative / (0.15 + 0.85 * slow / slow.mean())[:, :, None]
    out = np.sqrt(np.clip(relative / relative.mean() * 0.5, 0, 1))
    return Image.fromarray((out * 255 + 0.5).astype(np.uint8))


def single_leaves(asset: str, boxes: list[tuple[int, int, int, int]], cache: Path) -> list[Image.Image]:
    """Leaves cut out of a photo of several (boxes in px of the 1K picture), as RGBA."""
    leaves = ambientcg(asset, "Color", cache)
    leaves.putalpha(ambientcg(asset, "Opacity", cache).convert("L"))
    return [leaves.crop(box) for box in boxes]


def shade(leaf: Image.Image, light: float, rng: random.Random) -> Image.Image:
    warm = rng.uniform(-0.08, 0.1)
    gains = (light * (1 + warm), light * rng.uniform(0.94, 1.06), light * (1 - warm))
    r, g, b, a = leaf.split()
    r, g, b = (band.point(lambda v, k=k: min(255, round(v * k))) for band, k in zip((r, g, b), gains, strict=True))
    return Image.merge("RGBA", (r, g, b, a))


def paste_leaf(card: Image.Image, leaf: Image.Image, at: tuple[float, float], angle: float, length: float) -> None:
    """Puts a leaf (drawn tip up, stem at the bottom) with its stem at `at`, its tip toward `angle` (0: up)."""
    scale = length / leaf.height
    leaf = leaf.resize((max(1, round(leaf.width * scale)), max(1, round(length))), Image.LANCZOS)
    pad = Image.new("RGBA", (2 * leaf.height + 4, 2 * leaf.height + 4))
    pad.alpha_composite(leaf, (pad.width // 2 - leaf.width // 2, pad.height // 2 - leaf.height))
    pad = pad.rotate(-math.degrees(angle), Image.BICUBIC)
    x, y = round(at[0] - pad.width / 2), round(at[1] - pad.height / 2)
    layer = Image.new("RGBA", card.size)
    layer.paste(pad, (x, y))
    card.alpha_composite(layer)


def broadleaf_twig(leaves: list[Image.Image], seed: int) -> Image.Image:
    """A leafy branch end, growing from the bottom middle: darker leaves behind, lit ones in front."""
    rng = random.Random(seed)
    size = TWIG * 2
    card = Image.new("RGBA", (size, size))
    draw = ImageDraw.Draw(card)
    stems = []
    for lean, reach in ((-1.05, 0.5), (-0.7, 0.62), (-0.35, 0.74), (0.0, 0.8), (0.35, 0.74), (0.7, 0.62), (1.05, 0.5)):
        angle = lean + rng.uniform(-0.12, 0.12)
        x, y = size / 2, size * 0.97
        points = [(x, y)]
        for _ in range(9):
            x += math.sin(angle) * reach * size / 9
            y -= math.cos(angle) * reach * size / 9
            angle += rng.uniform(-0.14, 0.14)
            points.append((x, y))
        draw.line(points, fill=(96, 78, 52, 255), width=5)
        stems.append(points)
    for light, count in ((0.62, 260), (0.85, 230), (1.12, 210)):
        for _ in range(count):
            points = rng.choice(stems)
            i = rng.randrange(2, 10)
            (x0, y0), (x1, y1) = points[i - 1], points[i]
            along = math.atan2(x1 - x0, y0 - y1)
            angle = along + rng.choice((-1, 1)) * rng.uniform(0.2, 1.4)
            length = rng.uniform(0.05, 0.08) * size
            # Leaves also sit on short side shoots, away from the stem.
            shoot = rng.uniform(0, 0.13) * size
            x1, y1 = x1 + math.sin(angle) * shoot, y1 - math.cos(angle) * shoot
            # Stay inside the card: a leaf cut off by its edge shows as a straight line in the tree.
            tip = (x1 + math.sin(angle) * length, y1 - math.cos(angle) * length)
            if not all(0.04 * size < v < 0.96 * size for v in tip):
                continue
            leaf = shade(rng.choice(leaves), light * rng.uniform(0.85, 1.15), rng)
            paste_leaf(card, leaf, (x1, y1), angle, length)
    return card.resize((TWIG, TWIG), Image.LANCZOS)


def conifer_twig(sprays: list[Image.Image], seed: int) -> Image.Image:
    """A flat conifer branch from the bottom middle, with side sprays that get shorter toward the tip."""
    rng = random.Random(seed)
    size = TWIG * 2
    card = Image.new("RGBA", (size, size))
    ImageDraw.Draw(card).line([(size / 2, size * 0.98), (size / 2, size * 0.2)], fill=(84, 66, 46, 255), width=9)
    for light in (0.6, 1.0):
        for i in range(11):
            y = size * (0.93 - 0.066 * i)
            for side in (-1, 1):
                length = size * (0.5 - 0.03 * i) * rng.uniform(0.86, 1.0)
                paste_leaf(
                    card, shade(rng.choice(sprays), light, rng), (size / 2, y), side * rng.uniform(0.85, 1.1), length
                )
        paste_leaf(card, shade(sprays[0], light, rng), (size / 2, size * 0.36), rng.uniform(-0.1, 0.1), size * 0.33)
    return card.resize((TWIG, TWIG), Image.LANCZOS)


def make_leaves(cache: Path) -> None:
    third = 1024 // 3
    grid = [(x * third, y * third, (x + 1) * third, (y + 1) * third) for y in range(3) for x in range(3)]
    leaves = [leaf.crop(leaf.getchannel("A").getbbox()) for leaf in single_leaves("LeafSet024", grid, cache)]
    # Conifer sprays lie on their side in the photo, tip to the left: stand them up.
    rows = [(0, 90, 1024, 340), (0, 350, 1024, 640), (0, 650, 1024, 960)]
    sprays = [s.crop(s.getchannel("A").getbbox()) for s in single_leaves("LeafSet019", rows, cache)]
    sprays = [spray.transpose(Image.ROTATE_270) for spray in sprays]
    twigs = [broadleaf_twig(leaves, seed) for seed in (3, 11, 27)] + [conifer_twig(sprays, 5)]

    atlas = Image.new("RGBA", (2 * TWIG, 2 * TWIG))
    for i, twig in enumerate(twigs):
        atlas.paste(twig, (i % 2 * TWIG, i // 2 * TWIG))
    alpha = np.asarray(atlas.getchannel("A"), dtype=np.float32)[:, :, None] / 255
    for edge in (0, TWIG):  # nothing touches a cell's edge, or it would show in the next cell when seen from afar
        for strip in (np.s_[max(edge - 8, 0) : edge + 8], np.s_[edge + TWIG - 8 : edge + TWIG]):
            alpha[strip] = alpha[:, strip] = 0
    color = (np.asarray(atlas.convert("RGB"), dtype=np.float32) / 255) ** 2
    for i in range(4):  # each kind of leaf is made neutral on its own, and its average fills the gaps
        cell = np.s_[i // 2 * TWIG : (i // 2 + 1) * TWIG, i % 2 * TWIG : (i % 2 + 1) * TWIG]
        average = (color[cell] * alpha[cell]).sum(axis=(0, 1)) / alpha[cell].sum()
        color[cell] = np.where(alpha[cell] > 0.02, color[cell] / average * 0.5, 0.5 * 0.8)
    rgb = Image.fromarray((np.sqrt(np.clip(color, 0, 1)) * 255 + 0.5).astype(np.uint8))
    out = Image.new("RGB", (2 * TWIG, 4 * TWIG))
    out.paste(rgb, (0, 0))
    out.paste(Image.fromarray((alpha[:, :, 0] * 255 + 0.5).astype(np.uint8)).convert("RGB"), (0, 2 * TWIG))
    out.save(OUT / "leaves.jpg", quality=86)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--cache", type=Path, default=Path.home() / ".cache" / "walkitecture-outdoors")
    parser.add_argument("--only", choices=["skies", "materials", "leaves"], help="make only these")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    if args.only in (None, "skies"):
        for name, asset in SKIES.items():
            make_sky(name, asset, args.cache)
    if args.only in (None, "materials"):
        for name, (source, asset, size, keep_color) in MATERIALS.items():
            image = neutral(photo(source, asset, args.cache), keep_color)
            image.resize((size, size), Image.LANCZOS).save(OUT / f"{name}.jpg", quality=84)
    if args.only in (None, "leaves"):
        make_leaves(args.cache)
    for path in sorted(OUT.glob("*.jpg")):
        print(f"{path.name}: {Image.open(path).size}, {path.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()

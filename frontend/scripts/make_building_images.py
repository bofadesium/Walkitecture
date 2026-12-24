"""Makes the pictures of the plan's own walls and floors (frontend/public/building) from CC0 photos.

    python3 frontend/scripts/make_building_images.py [--cache DIR]        (needs Pillow and numpy)

Sources: Poly Haven and ambientCG, both CC0 (credits: frontend/public/building/CREDITS.md). Each picture is one square,
repeating material. The viewer draws them without a separate relief map (phones and headsets), so the relief is painted
in: lit from the upper left, as strongly as the table below says.
"""

import argparse
from pathlib import Path

import numpy as np
from make_outdoor_images import ambientcg, fetch, polyhaven
from PIL import Image

OUT = Path(__file__).resolve().parent.parent / "public" / "building"
# name: (source, asset, size in px, relief, average color, turned by 90°)
MATERIALS = {
    "plaster": ("ambientcg", "Plaster003", 1024, 0.3, (0.93, 0.93, 0.93), False),
    "wood": ("polyhaven", "hinoki_planks", 1024, 0.5, (0.74, 0.60, 0.44), True),
    "tiles": ("ambientcg", "Tiles141", 1024, 0.6, (0.80, 0.78, 0.75), False),
    "planks": ("polyhaven", "wood_floor", 1024, 0.5, (0.60, 0.44, 0.30), False),
}


def load(source: str, asset: str, cache: Path) -> tuple[Image.Image, Image.Image]:
    """The color and the relief (OpenGL normal map) of a material."""
    if source == "ambientcg":
        return ambientcg(asset, "Color", cache), ambientcg(asset, "NormalGL", cache)
    files = polyhaven(asset, cache)
    paths = {}
    for kind in ("Diffuse", "nor_gl"):
        paths[kind] = cache / f"{asset}-{kind}.jpg"
        fetch(files[kind]["1k"]["jpg"]["url"], cache, paths[kind].name)
    return Image.open(paths["Diffuse"]).convert("RGB"), Image.open(paths["nor_gl"]).convert("RGB")


def make(name: str, cache: Path) -> None:
    source, asset, size, relief, average, turned = MATERIALS[name]
    color, normal = load(source, asset, cache)
    color = np.asarray(color, dtype=np.float32) / 255
    slope = np.asarray(normal.resize(color.shape[1::-1]), dtype=np.float32) / 127.5 - 1
    lit = 1 + relief * (slope[:, :, 1] - slope[:, :, 0]) / 2
    out = color * np.clip(lit, 0.3, 1.7)[:, :, None]
    out = np.clip(out / out.mean(axis=(0, 1)) * np.array(average, dtype=np.float32), 0, 1)
    image = Image.fromarray((out * 255 + 0.5).astype(np.uint8))
    if turned:
        image = image.transpose(Image.ROTATE_90)
    image.resize((size, size), Image.LANCZOS).save(OUT / f"{name}.jpg", quality=82)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--cache", type=Path, default=Path.home() / ".cache" / "walkitecture-outdoors")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    for name in MATERIALS:
        make(name, args.cache)
        path = OUT / f"{name}.jpg"
        print(f"{path.name}: {path.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()

"""Build the furniture models Walkitecture draws itself (CC0, made in this repo).

The CC0 kits in frontend/public/furniture have no round dining table and no filing cabinet, so these two
are generated here from simple shapes, in the colours of Kenney's Furniture Kit so they sit well next to
it. Real-world size in meters, glTF axes (x = width, y = up, z = depth), front towards +z.

    cd backend && uv run --with trimesh python scripts/make_furniture_models.py

Writes table_round_walkitecture.glb and file_cabinet_walkitecture.glb to frontend/public/furniture.
After changing a model, update native_size / native_center in app/services/furniture_catalog.py
(tests/test_furniture.py measures them).
"""

from pathlib import Path

import trimesh
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals

OUT = Path(__file__).resolve().parents[2] / "frontend" / "public" / "furniture"

# Kenney Furniture Kit material colours (linear RGB), so generated pieces match the kit.
WOOD = (0.896, 0.602, 0.393, 1.0)
WOOD_DARK = (0.678, 0.456, 0.299, 1.0)
METAL = (0.741, 0.823, 0.840, 1.0)
METAL_DARK = (0.38, 0.42, 0.45, 1.0)


def _paint(mesh: trimesh.Trimesh, color: tuple[float, float, float, float], name: str) -> trimesh.Trimesh:
    mesh.visual = TextureVisuals(material=PBRMaterial(name=name, baseColorFactor=color, metallicFactor=0.0,
                                                      roughnessFactor=0.9))  # fmt: skip
    return mesh


def _box(size: tuple[float, float, float], center: tuple[float, float, float]) -> trimesh.Trimesh:
    return trimesh.creation.box(extents=size, transform=trimesh.transformations.translation_matrix(center))


def _disc(radius: float, height: float, y0: float, sections: int = 40) -> trimesh.Trimesh:
    disc = trimesh.creation.cylinder(radius=radius, height=height, sections=sections)
    disc.apply_transform(trimesh.transformations.rotation_matrix(-1.5707963, (1, 0, 0)))  # axis z -> y
    disc.apply_translation((0, y0 + height / 2, 0))
    return disc


def round_table() -> trimesh.Scene:
    """A pedestal dining table, 1.1 m across and 0.75 m high."""
    scene = trimesh.Scene()
    scene.add_geometry(_paint(_disc(0.55, 0.04, 0.71), WOOD, "wood"), node_name="top")
    scene.add_geometry(_paint(_disc(0.52, 0.03, 0.68), WOOD_DARK, "woodDark"), node_name="apron")
    scene.add_geometry(_paint(_disc(0.055, 0.64, 0.04, 16), WOOD_DARK, "woodDark"), node_name="pedestal")
    scene.add_geometry(_paint(_disc(0.28, 0.04, 0.0), WOOD_DARK, "woodDark"), node_name="foot")
    return scene


def file_cabinet() -> trimesh.Scene:
    """A four-drawer filing cabinet, 0.46 m wide, 1.32 m high, 0.62 m deep, drawers on the +z side."""
    w, h, d = 0.46, 1.32, 0.62
    scene = trimesh.Scene()
    scene.add_geometry(_paint(_box((w, h - 0.03, d - 0.02), (0, (h - 0.03) / 2 + 0.03, -0.01)), METAL, "metal"),
                       node_name="body")  # fmt: skip
    scene.add_geometry(_paint(_box((w - 0.02, 0.03, d - 0.06), (0, 0.015, -0.01)), METAL_DARK, "metalDark"),
                       node_name="plinth")  # fmt: skip
    drawer_h = (h - 0.05) / 4
    for i in range(4):
        y = 0.04 + drawer_h * (i + 0.5)
        front = _box((w - 0.03, drawer_h - 0.025, 0.02), (0, y, d / 2 - 0.01))
        scene.add_geometry(_paint(front, METAL, "metal"), node_name=f"drawer{i}")
        handle = _box((0.16, 0.025, 0.025), (0, y + drawer_h * 0.22, d / 2 + 0.0125))
        scene.add_geometry(_paint(handle, METAL_DARK, "metalDark"), node_name=f"handle{i}")
        label = _box((0.09, 0.05, 0.004), (0, y + drawer_h * 0.05, d / 2 + 0.002))
        scene.add_geometry(_paint(label, WOOD, "label"), node_name=f"label{i}")
    return scene


def main() -> None:
    for name, scene in (("table_round_walkitecture.glb", round_table()),
                        ("file_cabinet_walkitecture.glb", file_cabinet())):  # fmt: skip
        (OUT / name).write_bytes(scene.export(file_type="glb"))
        print("wrote", OUT / name)


if __name__ == "__main__":
    main()

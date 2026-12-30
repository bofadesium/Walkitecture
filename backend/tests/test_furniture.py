"""Furniture library matching and rule-based placement (ARCHITECTURE.md module 2)."""

import math
from pathlib import Path

import pytest

from app.schemas.building import Room, Wall
from app.schemas.parse import FURNITURE_CATEGORIES
from app.services.babylon_scene import FRONT_ANGLE
from app.services.furniture_catalog import (
    ALLOWED_LICENSES,
    CATALOG,
    DOOR_LEAF,
    RETIRED,
    WASHBASIN,
    category_for,
    category_from_size,
    choose_model,
    model_by_file,
)
from app.services.furniture_placement import FurnitureCandidate, place_furniture
from app.services.glb_bounds import glb_bounds

FURNITURE_DIR = Path(__file__).resolve().parents[2] / "frontend" / "public" / "furniture"


@pytest.mark.skipif(not FURNITURE_DIR.is_dir(), reason="frontend/public/furniture not present")
def test_catalog_matches_the_glb_library():
    files = {p.name for p in FURNITURE_DIR.glob("*.glb")}
    assert {m.file for m in CATALOG} | {DOOR_LEAF.file} == files
    for model in (*CATALOG, DOOR_LEAF):
        size, center = glb_bounds(FURNITURE_DIR / model.file)
        assert size == pytest.approx(model.native_size, abs=0.002), model.file
        assert center == pytest.approx(model.native_center, abs=0.002), model.file


@pytest.mark.parametrize(
    ("name", "category"),
    [
        ("CAMA180 90", "bed"), ("camamatrimnueva", "bed"), ("SILL-01Z", "chair"), ("SILLONCONPERSONA", "sofa"),
        ("ESCRITORIO JUVENIL", "desk"), ("nueva mesa comedor", "table"), ("mesareunion", "table"),
        ("SOFA CON HOMBRE", "sofa"), ("WC1", "toilet"), ("MUEBLE COMODIN", "closet"), ("Office Chair", "chair"),
        ("King Bed", "bed"), ("LAVABO1", "sink"), ("18140101", None), ("Armchair", "sofa"),
        ("BAÑERA 170", "bathtub"), ("Bathtub", "bathtub"), ("PLATO DUCHA 90", "shower"), ("Shower", "shower"),
        ("FREGADERO 2 SENOS", "sink"), ("Kitchen Sink", "sink"), ("NEVERA", "fridge"), ("Refrigerator", "fridge"),
        ("MESITA DE NOCHE", "nightstand"), ("Bedside table", "nightstand"), ("MUEBLE COCINA", "kitchen"),
        ("Kitchen Cabinet", "kitchen"), ("CÓMODA", "dresser"), ("Chest of drawers", "dresser"),
        ("ESTANTERIA", "bookshelf"), ("Bookcase", "bookshelf"), ("FILE CABINET", "cabinet"), ("APARADOR", "cabinet"),
        ("Wardrobe", "closet"), ("mesita rincon con lampara", "table"),
        ("LETTO MATRIMONIALE", "bed"), ("Lit 160", "bed"), ("BETT_180", "bed"), ("DIVANO 3 POSTI", "sofa"),
        ("Canapé", "sofa"), ("SESSEL", "sofa"), ("Couchtisch", "table"), ("Schreibtisch 160", "desk"),
        ("SCRIVANIA", "desk"), ("SEDIA", "chair"), ("Stuhl", "chair"), ("CADEIRA", "chair"), ("TAVOLO TONDO", "table"),
        ("Esstisch", "table"), ("ARMADIO", "closet"), ("Kleiderschrank", "closet"), ("Kühlschrank", "fridge"),
        ("RÉFRIGÉRATEUR", "fridge"), ("GELADEIRA", "fridge"), ("VASCA 170", "bathtub"), ("Badewanne", "bathtub"),
        ("BAIGNOIRE", "bathtub"), ("DOCCIA 80X80", "shower"), ("Dusche", "shower"), ("LAVELLO", "sink"),
        ("Évier", "sink"), ("Waschtisch", "sink"), ("COMODINO", "nightstand"), ("Nachttisch", "nightstand"),
        ("Küchenzeile", "kitchen"), ("VASO SANITÁRIO", "toilet"),
    ],
)  # fmt: skip
def test_block_names_map_to_categories(name, category):
    assert category_for(name) == category


@pytest.mark.parametrize(
    ("name", "category"),
    [
        # As AutoCAD's and Revit's own libraries name them.
        ("Sink - Double top 31 x 22", "sink"), ("DOUBLE_SINK", "sink"), ("KitchenSink", "sink"), ("LAV-1", "sink"),
        ("Lavatory - Wall Mounted", "sink"), ("Sink Vanity-Round", "sink"), ("Bed-Queen", "bed"), ("EWC", "toilet"),
        ("Table-Dining Round w Chairs - 36in Diameter", "table"), ("Dining Table 6 Seats", "table"),
        ("Chair - Desk", "chair"), ("Table-Night Stand", "nightstand"), ("Cabinet-File 5 Drawer", "cabinet"),
        ("Office Desk w Chair", "desk"), ("Range-Oven - Top 30 x 24", "kitchen"), ("Cook Top-4 Unit", "kitchen"),
        ("Dishwasher", "kitchen"), ("Base Cabinet-4 Drawers", "kitchen"), ("Media Cabinet", "cabinet"),
        # One thing whose name holds that of another, and things in the plural.
        ("SOFA CAMA", "sofa"), ("Schlafsofa", "sofa"), ("MESA 6 SILLAS", "table"), ("Mesa con sillas", "table"),
        ("TAVOLO 6 SEDIE", "table"), ("Esstisch mit 4 Stühlen", "table"), ("SILLA ESCRITORIO", "chair"),
        ("Schreibtischstuhl", "chair"), ("MUEBLE TV", "cabinet"), ("TV-Möbel", "cabinet"), ("Smoking", None),
        # Words that were missing.
        ("REFRIGERADOR", "fridge"), ("Kuehlschrank", "fridge"), ("MESA DE NOCHE", "nightstand"),
        ("Table de nuit", "nightstand"), ("ESTUFA 4 QUEMADORES", "kitchen"), ("LAVAVAJILLAS", "kitchen"),
        ("Piano cottura", "kitchen"), ("Kochfeld", "kitchen"), ("BÜCHERREGAL", "bookshelf"), ("Scaffale", "bookshelf"),
        ("PLACARD", "closet"), ("REGADERA", "shower"), ("Lave-mains", "sink"), ("CUNA", "bed"), ("Tresillo", "sofa"),
        ("TAZA WC", "toilet"), ("SANITARIO", "toilet"), ("Vaso igienico", "toilet"), ("Mesa de trabajo", "desk"),
    ],
)  # fmt: skip
def test_names_as_offices_and_libraries_write_them(name, category):
    assert category_for(name) == category


@pytest.mark.parametrize(
    "name",
    [
        "Toilet Partition", "TOILET_PAPER", "Grab Bar 36", "GRAB_BAR", "Towel Bar", "Faucet - Kitchen Top",
        "Range Hood", "Campana cocina", "Shower Drain", "WHEELCHAIR", "Silla de ruedas", "Flower Bed", "Table Lamp",
        "Upper Cabinet-Double Door-Wall", "DOORMAT",
    ],
)  # fmt: skip
def test_what_goes_with_furniture_is_none(name):
    """It would become a second toilet, a bar or a chair that nobody can walk through."""
    assert category_for(name) is None and category_from_size(0.6, 0.6, "Muebles", name) is None


@pytest.mark.parametrize(
    "name",
    [
        "WASHING MACHINE", "Washer", "LAVADORA", "Lavatrice", "Lave-linge", "Waschmaschine", "Dryer", "BIDET", "Bidè",
        "Urinal-Wall-3D", "PLANT 1", "Pflanze", "TREE", "TV", "Computer Monitor", "BOILER", "RADIADOR", "Fireplace",
        "COLUMN 40x40", "PILAR", "Coat_Rack", "BAGNO",
    ],
)  # fmt: skip
def test_what_has_no_model_does_not_become_a_chair(name):
    """Nothing in our library looks like it, and by its size alone it could be a chair."""
    assert category_from_size(0.6, 0.6, "Muebles") == "chair"
    assert category_for(name) is None and category_from_size(0.6, 0.6, "Muebles", name) is None


def test_every_category_has_a_model_and_every_model_a_category():
    assert {m.category for m in CATALOG} == set(FURNITURE_CATEGORIES)
    assert all(m.front in FRONT_ANGLE for m in CATALOG)
    assert len({m.file for m in CATALOG}) == len(CATALOG)


@pytest.mark.parametrize(
    ("category", "size", "name", "file"),
    [
        ("sofa", (0.9, 0.85), "SILLON", "couch_small_quarternius.glb"),
        ("sofa", (2.0, 0.9), "SOFA", "couch_medium_by_quaternius.glb"),
        ("chair", (0.6, 0.6), "SILLA OFICINA", "office_chair_quaternius.glb"),
        ("chair", (0.5, 0.55), "SILLA", "chair_by_quaternius.glb"),
        ("kitchen", (0.6, 0.6), "MUEBLE COCINA", "kitchen_cabinet_by_kenney.glb"),
        ("kitchen", (1.2, 0.35), "BARRA", "kitchen_bar_by_kenney.glb"),
        ("cabinet", (0.45, 0.6), "ARCHIVADOR", "file_cabinet_walkitecture.glb"),
        ("cabinet", (0.9, 0.45), "APARADOR", "sideboard_by_kenney.glb"),
        ("cabinet", (0.5, 0.6), "", "file_cabinet_walkitecture.glb"),
        ("sink", (0.55, 0.45), "LAVABO", "bathroom_sink_by_kenney.glb"),
        ("sink", (0.5, 0.45), "", "bathroom_sink_by_kenney.glb"),
        ("sink", (1.2, 0.6), "", "kitchen_sink_by_kenney.glb"),
        ("sink", (0.6, 0.6), "FREGADERO", "kitchen_sink_by_kenney.glb"),
        ("table", (1.1, 0.55), "MESA CENTRO", "coffee_table_by_kenney.glb"),
        ("table", (1.6, 0.9), "MESA", "table_by_kenney.glb"),
        ("bookshelf", (0.6, 0.35), "", "bookcase_narrow_by_kenney.glb"),
        ("bookshelf", (1.8, 0.4), "", "bookcase_wide_by_kenney.glb"),
        ("shower", (0.9, 0.9), "DUCHA", "shower_by_kenney.glb"),
    ],
)  # fmt: skip
def test_variants_follow_size_and_name(category, size, name, file):
    assert choose_model(category, *size, name=name).file == file


def test_a_chair_at_a_desk_is_an_office_chair():
    desk = FurnitureCandidate("ESCRITORIO", "MUEBLES", "desk", "block_name", square((2, 2), 1.4, 0.7))
    at_desk = FurnitureCandidate("SILLA", "MUEBLES", "chair", "block_name", square((2, 1.2), 0.5, 0.5))
    at_table = FurnitureCandidate("SILLA", "MUEBLES", "chair", "block_name", square((8, 1.2), 0.5, 0.5))
    table = FurnitureCandidate("MESA", "MUEBLES", "table", "block_name", square((8, 2), 1.6, 0.9))
    placed = {
        i.source_block + str(i.position[0] > 5): i for i in place_furniture([desk, at_desk, table, at_table], [], [])
    }
    assert placed["SILLAFalse"].model == "office_chair_quaternius.glb"
    assert placed["SILLATrue"].model == "chair_by_quaternius.glb"


KITCHEN_SINK = "kitchen_sink_by_kenney.glb"
MIDDLE = Wall(id="m", start=(3, 0), end=(3, 5), thickness=0.1, height=3)


@pytest.mark.parametrize(
    ("sink", "width", "beside", "names", "file"),
    [
        ("SINK", 1.2, ["toilet"], [], WASHBASIN),  # a wide one, as below two mirrors
        ("SINK", 1.2, ["fridge"], [], KITCHEN_SINK),
        ("SINK", 0.5, ["kitchen"], [], KITCHEN_SINK),  # one bowl between the cupboards
        ("SINK", 0.5, ["sofa"], [], WASHBASIN),  # nothing tells: by its size
        ("SINK", 1.2, ["sofa"], [], KITCHEN_SINK),
        ("SINK", 1.2, [], ["Badezimmer"], WASHBASIN),
        ("SINK", 0.5, [], ["CUCINA"], KITCHEN_SINK),
        ("SINK", 1.2, ["shower"], ["Kitchen"], WASHBASIN),  # the name may belong to the room next door
        ("FREGADERO", 0.5, ["toilet"], ["Baño"], KITCHEN_SINK),  # it says itself what it is
        ("LAVABO", 1.2, ["fridge"], ["Cocina"], WASHBASIN),
    ],
)  # fmt: skip
def test_a_sink_goes_with_its_room(sink, width, beside, names, file):
    things = [FurnitureCandidate("X", "0", c, "block_name", _box(5, 1 + n, 0.6, 0.6)) for n, c in enumerate(beside)]
    basin = FurnitureCandidate(sink, "SANITARIOS", "sink", "block_name", _box(4.5, 4.6, width, 0.5))
    rooms = [Room(id="r1", name=name, label_position=(4.5, 2.5)) for name in names]
    placed = place_furniture([basin, *things], [*ROOM, MIDDLE], [], rooms=rooms)
    assert next(i.model for i in placed if i.category == "sink") == file


def test_a_sink_does_not_see_through_a_wall():
    """Kitchen and bathroom often lie back to back."""
    toilet = FurnitureCandidate("WC", "0", "toilet", "block_name", _box(2.4, 4.6, 0.4, 0.7))
    fridge = FurnitureCandidate("FRIDGE", "0", "fridge", "block_name", _box(5.5, 1, 0.7, 0.7))
    sink = FurnitureCandidate("SINK", "0", "sink", "block_name", _box(3.6, 4.6, 0.6, 0.5))
    bathroom = Room(id="r1", name="Bathroom", label_position=(2, 3))
    for others, model in (([toilet, fridge], KITCHEN_SINK), ([toilet], WASHBASIN)):  # the second one by its size
        placed = place_furniture([*others, sink], [*ROOM, MIDDLE], [], rooms=[bathroom])
        assert next(i.model for i in placed if i.category == "sink") == model


def test_what_the_ai_recognizes_joins_what_is_there():
    """Its sink goes with the toilet that the rules had placed, its chair turns to their table."""
    there = place_furniture(
        [FurnitureCandidate("WC", "0", "toilet", "block_name", _box(5, 1, 0.4, 0.7)),
         FurnitureCandidate("MESA", "0", "table", "block_name", _box(1.5, 2.5, 1.6, 0.9))], [*ROOM, MIDDLE], [],
    )  # fmt: skip
    found = [FurnitureCandidate("A17", "0", "sink", "llm", _box(4.5, 4.6, 1.4, 0.5)),
             FurnitureCandidate("A18", "0", "chair", "llm", _box(1.5, 1.6, 0.5, 0.5))]  # fmt: skip
    sink, chair = place_furniture(found, [*ROOM, MIDDLE], [], start_index=3, placed=there)
    assert (sink.id, sink.model) == ("furniture_3", WASHBASIN)
    assert chair.facing == pytest.approx((0.0, 1.0))


def square(center, width, depth):
    (cx, cy), w, d = center, width / 2, depth / 2
    return [(cx - w, cy - d), (cx + w, cy - d), (cx + w, cy + d), (cx - w, cy + d)]


def test_size_guess_is_limited_to_generic_furniture_layers():
    assert category_from_size(0.58, 0.62, "Muebles") == "chair"
    assert category_from_size(0.69, 1.6, "Muebles") == "desk"
    assert category_from_size(0.8, 1.2, "SANITARIOS") is None  # a shower is not a desk
    assert category_from_size(0.54, 0.6, "MOB-FIJO") is None  # fixed fixtures are not chairs
    assert category_from_size(3.5, 3.5, "Muebles") is None


def test_model_variants_follow_the_footprint():
    assert choose_model("bed", 1.9, 2.0).variant == "double"
    assert choose_model("bed", 0.9, 1.9).variant == "single"
    assert choose_model("table", 1.2, 1.2, round_shape=True).variant == "round"
    assert choose_model("table", 1.17, 0.63, round_shape=True).variant == "rectangular"
    assert choose_model("sofa", 2.4, 2.3).variant == "corner"
    assert choose_model("lamp", 1, 1) is None


def _box(cx, cy, w, d):
    return [(cx - w / 2, cy - d / 2), (cx + w / 2, cy - d / 2), (cx + w / 2, cy + d / 2), (cx - w / 2, cy + d / 2)]


ROOM = [
    Wall(id="s", start=(0, 0), end=(6, 0), thickness=0.2, height=3),
    Wall(id="e", start=(6, 0), end=(6, 5), thickness=0.2, height=3),
    Wall(id="n", start=(6, 5), end=(0, 5), thickness=0.2, height=3),
    Wall(id="w", start=(0, 5), end=(0, 0), thickness=0.2, height=3),
]


def test_furniture_faces_away_from_the_wall_behind_it():
    bed = FurnitureCandidate("CAMA", "MUEBLES", "bed", "block_name", _box(3, 4.0, 1.4, 1.9))  # headboard at north
    (item,) = place_furniture([bed], ROOM, [])
    assert item.facing == (0.0, -1.0)
    assert (item.width, item.depth) == pytest.approx((1.4, 1.9))
    assert item.position == pytest.approx((3, 4.0))


def test_chairs_turn_toward_their_table():
    table = FurnitureCandidate("mesa", "MUEBLES", "table", "block_name", _box(3, 2.5, 1.6, 0.9))
    chair = FurnitureCandidate("silla", "MUEBLES", "chair", "block_name", _box(1.8, 2.5, 0.5, 0.5))
    items = place_furniture([chair, table], ROOM, [])
    by_category = {i.category: i for i in items}
    assert by_category["chair"].facing == pytest.approx((1.0, 0.0))


def test_unknown_categories_are_reported_not_placed():
    warnings: list[str] = []
    sink = FurnitureCandidate("LAVABO", "SANITARIOS", None, "layer", _box(1, 1, 0.5, 0.4))
    assert place_furniture([sink], ROOM, warnings) == []
    assert "LAVABO" in warnings[0]


# --- Corners: the back must give the footprint the model's proportions (screenshot regressions) ---


def test_wardrobe_in_a_corner_keeps_its_long_side_against_the_wall():
    # 1.6 x 0.4 m built-in wardrobe in the north-east corner: walls touch its long (north) side AND its
    # short (east) side. The back must be the long side: 1.6 wide, 0.4 deep, facing south.
    wardrobe = FurnitureCandidate("264", "0", "closet", "llm", _box(6 - 0.1 - 0.8, 5 - 0.1 - 0.2, 1.6, 0.4))
    (item,) = place_furniture([wardrobe], ROOM, [])
    assert item.facing == (0.0, -1.0)
    assert (item.width, item.depth) == pytest.approx((1.6, 0.4))


def test_wardrobe_along_a_side_wall_in_a_corner():
    # Same wardrobe turned 90 degrees (0.4 x 1.6) in the same corner: its long side is the east one.
    wardrobe = FurnitureCandidate("264", "0", "closet", "llm", _box(6 - 0.1 - 0.2, 5 - 0.1 - 0.8, 0.4, 1.6))
    (item,) = place_furniture([wardrobe], ROOM, [])
    assert item.facing == (-1.0, 0.0)
    assert (item.width, item.depth) == pytest.approx((1.6, 0.4))


def test_bed_in_a_corner_has_its_head_against_the_short_wall():
    # 1.4 x 1.9 bed in the south-west corner touching the west wall (long side) and south wall (head).
    bed = FurnitureCandidate("CAMA", "MUEBLES", "bed", "block_name", _box(0.1 + 0.7, 0.1 + 0.95, 1.4, 1.9))
    (item,) = place_furniture([bed], ROOM, [])
    assert item.facing == (0.0, 1.0)
    assert (item.width, item.depth) == pytest.approx((1.4, 1.9))


def test_free_standing_bed_faces_along_its_length():
    bed = FurnitureCandidate("CAMA", "MUEBLES", "bed", "block_name", _box(3, 2.5, 1.9, 1.4))  # drawn lying along x
    (item,) = place_furniture([bed], ROOM, [])
    assert abs(item.facing[0]) == pytest.approx(1.0)  # foot end points along the long (x) axis
    assert (item.width, item.depth) == pytest.approx((1.4, 1.9))


# --- Licences, proportions, coverage of the detector classes ------------------------------------------

CREDITS = FURNITURE_DIR / "CREDITS.md"


def test_every_furniture_model_has_a_licence_that_allows_use():
    for model in CATALOG:
        assert model.credit.license in ALLOWED_LICENSES, model.file


@pytest.mark.skipif(not CREDITS.is_file(), reason="frontend/public/furniture/CREDITS.md not present")
def test_the_credits_file_names_every_model_its_author_and_licence():
    text = CREDITS.read_text()
    for model in (*CATALOG, DOOR_LEAF):
        line = next((ln for ln in text.splitlines() if f"`{model.file}`" in ln), None)
        assert line is not None, f"{model.file} missing from CREDITS.md"
        assert model.credit.author in line and model.credit.license in line, line


def _distortion(model):
    """How far a model drawn at its real_size is squashed or stretched: (across x/z, height vs footprint)."""
    nx, ny, nz = model.native_size
    if model.front in ("+x", "-x"):
        nx, nz = nz, nx
    rw, rh, rd = model.real_size
    sx, sz = rw / nx, rd / nz
    return sx / sz, (rh / ny) / math.sqrt(sx * sz)


@pytest.mark.parametrize("model", CATALOG, ids=lambda m: m.file)
def test_models_keep_their_own_proportions_at_real_size(model):
    limit = 1.5 if model.boxy else 1.25  # plain kitchen boxes may be stretched up to counter height
    for ratio in _distortion(model):
        assert 1 / limit <= ratio <= limit, (model.file, _distortion(model))


@pytest.mark.parametrize("category", FURNITURE_CATEGORIES)
def test_every_detector_class_gets_a_model_from_its_box_alone(category):
    # The image detector (detector/, PR 7) gives a class and a box: no block name, no round-shape hint.
    for width, depth in ((0.4, 0.4), (0.6, 0.6), (1.0, 0.5), (2.0, 0.9), (1.6, 2.0), (3.0, 3.0)):
        model = choose_model(category, width, depth)
        assert model is not None and model.category == category


def test_plans_saved_with_retired_models_still_draw_every_piece():
    for old, new in RETIRED.items():
        assert old not in {m.file for m in CATALOG}
        assert model_by_file(old) is not None and model_by_file(old).file == new
    assert model_by_file("chair_by_quaternius.glb").file == "chair_by_quaternius.glb"
    assert model_by_file("unknown.glb") is None

"""What rooms are called (services/room_names.py), in the languages that drawings come in."""

import re
from pathlib import Path

import pytest

from app.services.room_names import BATHROOM, CIRCULATION, OUTDOOR_ROOM, ROOM_TYPES, ROOM_WORDS

PAGE = Path(__file__).resolve().parents[2] / "frontend" / "src" / "viewer" / "roomWords.ts"
KITCHEN, BEDROOM, LIVING, OFFICE = (ROOM_TYPES[kind] for kind in ("kitchen", "bedroom", "living", "office"))
# What the page calls a room in English, and what the checks have to take its names for.
KINDS = {
    "bedroom": BEDROOM, "children's room": BEDROOM, "bathroom": BATHROOM, "toilet": BATHROOM, "kitchen": KITCHEN,
    "kitchenette": KITCHEN, "living room": LIVING, "dining room": LIVING, "living and dining room": LIVING,
    "office": OFFICE, "offices": OFFICE, "meeting room": OFFICE, "hallway": CIRCULATION, "entrance": CIRCULATION,
    "entrance hall": CIRCULATION, "terrace": OUTDOOR_ROOM, "balcony": OUTDOOR_ROOM, "porch": OUTDOOR_ROOM,
    "courtyard": OUTDOOR_ROOM, "garden": OUTDOOR_ROOM,
}  # fmt: skip


@pytest.mark.skipif(not PAGE.is_file(), reason="frontend/src not present")
def test_the_checks_know_every_name_that_the_page_translates():
    source = PAGE.read_text(encoding="utf-8")
    table = source[source.index("const ROOMS") : source.index("const ABOUT")]
    names = {english: words.split(", ") for english, words in re.findall(r'"([^"]+)": "([^"]+)"', table)}
    unknown = {
        english: [name for name in names[english] if not (kind.search(name) and kind.search(name.upper()))]
        for english, kind in KINDS.items()
    }
    assert {english: names for english, names in unknown.items() if names} == {}


@pytest.mark.parametrize(
    ("name", "kinds"),
    [
        ("Bagno 2", {"bathroom"}), ("Salle de bains", {"bathroom"}), ("Gäste-WC", {"bathroom", "bedroom"}),
        ("Sala de baño", {"bathroom"}), ("Küche", {"kitchen"}), ("Angolo cottura", {"kitchen"}),
        ("Wohnküche", {"kitchen", "living"}), ("Waschküche", set()), ("CAMERA DA LETTO", {"bedroom"}),
        ("Kind 1", {"bedroom"}), ("Chambre parentale", {"bedroom"}), ("SALA", {"living"}), ("Séjour", {"living"}),
        ("Sala de reuniões", {"living", "office"}), ("Trastero", set()), ("Technikraum", set()), ("ACCESS", set()),
        ("主卧", {"bedroom"}), ("卫生间", {"bathroom"}), ("厨房", {"kitchen"}), ("客厅", {"living"}),
    ],
)  # fmt: skip
def test_what_a_room_is(name, kinds):
    assert {kind for kind, pattern in ROOM_TYPES.items() if pattern.search(name)} == kinds


def test_a_kindergarten_is_no_garden():
    assert OUTDOOR_ROOM.search("Garten") and not OUTDOOR_ROOM.search("Kindergarten")


@pytest.mark.parametrize(
    "note",
    ["SECURITY CAMERA", "2-GANG SWITCH", "FURNITURE ARRANGEMENT", "SCALA 1:50", "DIELECTRIC UNION", "BADGE READER",
     "WALL SHALL BE 6\" THICK", "TERRAZZO", "GYP. BD.", "OF ANY KIND"],
)  # fmt: skip
def test_notes_are_no_names_of_rooms(note):
    assert not ROOM_WORDS.search(note)

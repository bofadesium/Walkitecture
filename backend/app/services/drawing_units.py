"""How large one unit of a CAD drawing is (ARCHITECTURE.md §4.4).

Drawings say so in their header, but many say nothing or something wrong: a new drawing in AutoCAD is in inches,
whatever is drawn in it then. The doors tell, too. All of them are about as wide, and no usual width in inches is one in
centimeters.
"""

import statistics
from collections.abc import Callable, Mapping
from typing import NamedTuple

from ezdxf.enums import InsertUnits
from ezdxf.units import conversion_factor

from app.schemas.parse import ParseOptions

FACTORS = {"mm": 0.001, "cm": 0.01, "m": 1.0, "in": 0.0254, "ft": 0.3048}  # m
NAMES = {"mm": "millimeters", "cm": "centimeters", "m": "meters", "in": "inches", "ft": "feet"}
PREFERENCE = ("m", "mm", "cm", "in", "ft")  # the first that is plausible is taken, if nothing else tells
PLAUSIBLE = 2.0, 300.0  # m across: from a room to a large building
USUAL = 5.0, 100.0
DOOR = 0.55, 1.25  # m: how wide doors are
TYPICAL_DOOR = 0.8
ALIKE = 1.15  # doors are as wide as each other if they differ by no more than this factor
SURE = 3  # so many doors know better than the header
FEET_AND_INCHES = 3, 4  # $LUNITS of drawings that show lengths as 12'-6": their unit is an inch
SET_IT = " If that is wrong, set the unit in the drawing (in AutoCAD, with the command UNITS) and upload it again."


class Unit(NamedTuple):
    """How many meters one unit is, what to call it, and what to tell the user, if it isn't what the drawing says."""

    factor: float
    name: str
    note: str = ""


def unit_of(header: Mapping, options: ParseOptions, extent: float, doors: Callable[[], list[float]]) -> Unit:
    """The unit of a drawing in which the building is `extent` units across. `doors`: finds out how wide its doors are,
    in units. That is only asked if nobody said what the unit is."""
    if options.scale:
        return Unit(options.scale, "custom scale")
    if options.units != "auto":
        return Unit(FACTORS[options.units], options.units)

    widths = [width for width in doors() if width > 0]
    many = max(SURE, len(widths) / 2)
    by_doors = next((unit for unit in PREFERENCE if _like_doors(widths, FACTORS[unit]) >= many), None)
    says = "The drawing doesn't say what its unit is"
    if declared := _declared(header):
        factor, name = declared
        across = extent * factor
        fits = PLAUSIBLE[0] <= across <= PLAUSIBLE[1]
        # Gates in meters may be as wide as doors in feet.
        if _like_doors(widths, factor) >= many or (fits and by_doors in (None, "ft")):
            return Unit(factor, name)
        wrong = f"its doors {statistics.median(widths) * factor:.2f} m wide" if fits else f"it {across:.3g} m across"
        says = f"The drawing says that its unit is {name}, which would make {wrong}"

    if by_doors:
        doors_are = f"its doors are {statistics.median(widths) * FACTORS[by_doors]:.2f} m wide"
        return _guess(by_doors, extent, f"{says}. ", f"because {doors_are} then")
    if scale := _to_scale(widths, extent):
        across = f"{extent * scale:.1f} m across"
        note = f"{says}. It was made so large that its doors are {TYPICAL_DOOR} m wide, which makes it {across}."
        return Unit(scale, "scale from the doors", note)
    if header.get("$LUNITS") in FEET_AND_INCHES and PLAUSIBLE[0] <= extent * FACTORS["in"] <= PLAUSIBLE[1]:
        return _guess("in", extent, f"{says}. ", "because it shows lengths in feet and inches", SET_IT)
    for (least, most), units in ((USUAL, ("m", "mm", "cm")), (PLAUSIBLE, PREFERENCE)):
        for unit in units:
            if least <= extent * FACTORS[unit] <= most:
                return _guess(unit, extent, f"{says}. ", "because of its size", SET_IT)
    return _guess("m", extent, f"{says}. ", "for want of anything better", SET_IT)


def _declared(header: Mapping) -> tuple[float, str] | None:
    """The unit that a drawing says it is in, if it does."""
    try:
        unit = InsertUnits(int(header.get("$INSUNITS", 0) or 0))
        return (conversion_factor(unit, InsertUnits.Meters), unit.name.lower()) if unit else None
    except (ValueError, KeyError, ZeroDivisionError):
        return None


def _like_doors(widths: list[float], factor: float) -> int:
    """How many doors have a usual width if this is the unit."""
    return sum(DOOR[0] <= width * factor <= DOOR[1] for width in widths)


def _to_scale(widths: list[float], extent: float) -> float | None:
    """The unit of a drawing that is as large as its print on paper, say 1:50, from the width that most doors have."""
    near = max(([w for w in widths if width / ALIKE <= w <= width * ALIKE] for width in widths), key=len, default=[])
    if len(near) < max(SURE, len(widths) / 2):
        return None
    scale = TYPICAL_DOOR / statistics.median(near)
    return scale if PLAUSIBLE[0] <= extent * scale <= PLAUSIBLE[1] else None


def _guess(unit: str, extent: float, says: str, why: str, then: str = "") -> Unit:
    note = f"{says}It was read in {NAMES[unit]} ({extent * FACTORS[unit]:.1f} m across), {why}.{then}"
    return Unit(FACTORS[unit], f"{unit} (guessed)", note)

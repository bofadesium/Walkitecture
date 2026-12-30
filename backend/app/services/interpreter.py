"""Turn a natural-language request into an allowlisted edit command (data, never code).

OpenAI is used when OPENAI_API_KEY is configured; otherwise (or if the call fails) a deterministic
rule-based parser handles common phrasings, so the demo never depends on the LLM being reachable.
"""

import json
import logging
import math
import re
from dataclasses import dataclass, field
from typing import Literal

from openai import AsyncOpenAI, OpenAIError
from pydantic import BaseModel, ValidationError

from app.config import Settings
from app.schemas.building import Building, Opening, Point2
from app.schemas.edits import EditCommand, EditCommandAdapter
from app.services.furniture_catalog import CATALOG
from app.services.geometry import MIN_CEILING_HEIGHT, dot, left_normal
from app.services.llm import LLMUnavailable, checked_prompt, completion_options, make_client

logger = logging.getLogger(__name__)

Source = Literal["openai", "rules"]


@dataclass
class Interpretation:
    """What a chat request maps to: an edit command, or a question back to the user when it is unclear."""

    command: EditCommand | None
    source: Source
    explanation: str
    clarification: str | None = None
    notes: list[str] = field(default_factory=list)


# --- Shared helpers ------------------------------------------------------------------------

_LENGTH_UNITS = {
    "mm": 0.001, "millimeter": 0.001, "millimeters": 0.001, "millimetre": 0.001, "millimetres": 0.001,
    "cm": 0.01, "centimeter": 0.01, "centimeters": 0.01, "centimetre": 0.01, "centimetres": 0.01,
    "m": 1.0, "meter": 1.0, "meters": 1.0, "metre": 1.0, "metres": 1.0,
    "ft": 0.3048, "foot": 0.3048, "feet": 0.3048, "'": 0.3048,
    "in": 0.0254, "inch": 0.0254, "inches": 0.0254, '"': 0.0254,
}  # fmt: skip
_NUMBER = r"-?\d+(?:[.,]\d+)?"
_LENGTH_RE = re.compile(
    rf"(?<![\d.,])({_NUMBER})\s*"
    r"(millimet(?:er|re)s?|centimet(?:er|re)s?|met(?:er|re)s?|mm|cm|m|feet|foot|ft|inch(?:es)?|in|'|\")"
    r"(?![a-z])",
    re.IGNORECASE,
)
# 8 ft 6 in, 8'6", 8' 6: one length in two parts.
_FEET_AND_INCHES_RE = re.compile(
    r"(?<![\d.,])(-?)(\d+)\s*(?:feet|foot|ft|')\s*(?:and\s+)?(\d+(?:[.,]\d+)?)"
    r"(?:\s*(?:inch(?:es)?|in|\")(?![a-z])|(?!\s*[\w%.,]))",
    re.IGNORECASE,
)
# The prime signs that the page itself writes, and the quotes that phones make of ' and ".
_MARKS = str.maketrans({"′": "'", "’": "'", "‘": "'", "″": '"', "”": '"', "“": '"'})
_PERCENT_RE = re.compile(r"(\bto\s+)?(\d+(?:[.,]\d+)?)\s*(?:%|percent)", re.IGNORECASE)
_FACTOR_WORDS = {"twice": 2.0, "double": 2.0, "doubled": 2.0, "triple": 3.0, "half": 0.5, "halve": 0.5}
_TOWARD_WORDS = ("forward", "away", "further", "farther", "ahead")
_BACK_WORDS = ("back", "backward", "backwards", "toward me", "towards me", "closer")


def _number(text: str) -> float:
    """A number as people write it: 3.5 or 3,5."""
    return float(text.replace(",", "."))


def _lengths(text: str) -> list[float]:
    """Every length written in the text ("2 m", "3,5 m", "8 ft 6 in", ...), converted to meters."""
    text = text.translate(_MARKS)
    text = re.sub(r"(\d),(\d{3})(?=\s*(?:mm|millimet))", r"\1\2", text)  # 1,200 mm is no decimal comma
    text = _FEET_AND_INCHES_RE.sub(lambda m: f"{m[1]}{int(m[2]) * 12 + _number(m[3]):g} in ", text)
    return [_number(value) * _LENGTH_UNITS[unit.lower()] for value, unit in _LENGTH_RE.findall(text)]


def _context(building: Building, selected_id: str | None) -> dict:
    """Compact model summary for the LLM: IDs and key dimensions, not full geometry."""
    walls = []
    for w in building.walls:
        walls.append(
            {
                "id": w.id,
                "length": round(w.length, 2),
                "height": w.height,
                "openings": [
                    {"id": o.id, "type": o.type, "width": o.width, "height": o.height, "sillHeight": o.sill_height}
                    for o in w.openings
                ],
            }
        )
    return {
        "ceilingHeight": building.ceiling_height,
        "selectedId": selected_id,
        "selectedKind": building.kind_of(selected_id) if selected_id else None,
        "walls": walls,
        "rooms": [{"id": r.id, "name": r.name} for r in building.rooms],
        "furniture": [{"id": f.id, "category": f.category} for f in building.furniture],
    }


def _direction_sign(building: Building, wall_id: str, camera_forward: Point2 | None, text: str) -> float | None:
    """+1/-1 to map 'forward/back' or 'left/right' onto the wall's normal by where they look; None if unknown."""
    lowered = text.lower()
    toward = any(re.search(rf"\b{re.escape(w)}\b", lowered) for w in _TOWARD_WORDS)
    back = any(re.search(rf"\b{re.escape(w)}\b", lowered) for w in _BACK_WORDS)
    side = None if toward or back else re.search(r"\b(left|right)\b(?!\s+(?:wall|partition|one)\b)", lowered)
    if not (toward or back or side):
        return 1.0
    wall = building.find_wall(wall_id)
    if wall is None or camera_forward is None or math.hypot(*camera_forward) < 1e-6:
        return None
    ahead_x, ahead_y = camera_forward
    way = (ahead_y, -ahead_x) if side else camera_forward  # to the right of where they look, or ahead
    alignment = dot(left_normal(wall.start, wall.end), way)
    if abs(alignment) < 0.2 * math.hypot(*camera_forward):
        return None  # the wall doesn't move that way: "forward" while looking along it, "left" while facing it
    sign = 1.0 if alignment > 0 else -1.0
    return sign if toward or (side and side[1] == "right") else -sign


# --- Rule-based interpreter -------------------------------------------------------------------


def interpret_with_rules(
    text: str, selected_id: str | None, building: Building, camera_forward: Point2 | None = None
) -> Interpretation:
    """Map a chat request to an edit with keyword rules, without an LLM."""
    lowered = text.lower()
    selected_kind = building.kind_of(selected_id) if selected_id else None

    def clarify(message: str) -> Interpretation:
        """An interpretation that asks the user `message` instead of editing."""
        return Interpretation(
            command=None, source="rules", explanation="Could not map the request.", clarification=message
        )

    if DELETE_WORDS.search(lowered):
        return _delete(lowered, selected_id, selected_kind, building, clarify)

    if "ceiling" in lowered:
        height = _ceiling_height(lowered, building.ceiling_height)
        if height is None:
            return clarify("What ceiling height do you want? For example: 'Set the ceiling to 3 meters.'")
        command = {"operation": "set_ceiling_height", "parameters": {"height": round(height, 4)}}
        return _finish(command, f"Set the ceiling height to {height:.2f} m.")

    moves = bool(re.search(r"\b(move|shift|push|pull|slide)\b", lowered))
    # "Move this wall away from the window" is about the wall.
    moves_wall = moves and selected_kind == "wall" and _first_named(lowered, building) != "window"
    if ("window" in lowered or selected_kind == "window") and not moves_wall:
        return _resize(lowered, selected_id, selected_kind, building, clarify)

    if moves:
        if selected_kind != "wall":
            return clarify("Click the wall you want to move first.")
        lengths = _lengths(text)
        if not lengths:
            return clarify("How far should the wall move? For example: 'Move this wall back 30 cm.'")
        sign = _direction_sign(building, selected_id, camera_forward, text)
        if sign is None:
            return clarify(
                "Which way should the wall move? Face the wall and say 'forward' or 'back', "
                "or look along it and say 'left' or 'right'."
            )
        offset = round(sign * lengths[0], 4)
        command = {"operation": "move_selected_wall", "targetId": selected_id, "parameters": {"offset": offset}}
        return _finish(command, f"Move wall {selected_id} by {offset:+.2f} m along its normal.")

    return clarify(
        "Supported edits: resize the selected window, resize all windows, set the ceiling height, "
        "move a selected free-standing wall, or delete the selected wall or piece of furniture."
    )


DELETE_WORDS = re.compile(r"\b(delete|remove|erase|demolish|tear down|get rid of|take (?:it |this |that )?out)\b")
_OPENING_WORDS = {"window": "window", "door": "door", "doorway": "door"}
# What people call furniture, where it isn't the category's own name (furniture_catalog.CATALOG).
_FURNITURE_WORDS = {
    "couch": "sofa", "settee": "sofa", "armchair": "sofa", "stool": "chair", "refrigerator": "fridge",
    "wardrobe": "closet", "cupboard": "cabinet", "bookcase": "bookshelf", "shelf": "bookshelf",
    "shelves": "bookshelf", "basin": "sink", "tub": "bathtub", "bath": "bathtub", "wc": "toilet",
    "night stand": "nightstand", "bedside table": "nightstand", "lamp": "lamp", "rug": "rug", "plant": "plant",
    "tv": "tv",
}  # fmt: skip


def _first_named(lowered: str, building: Building) -> str | None:
    """What a request names first: "wall", "window", "door" or a furniture category."""
    words = {"wall": "wall", "partition": "wall", **_OPENING_WORDS, **_FURNITURE_WORDS}
    words |= {c.replace("_", " "): c for c in {m.category for m in CATALOG} | {f.category for f in building.furniture}}
    spoken = "|".join(re.escape(word) for word in sorted(words, key=len, reverse=True))
    found = re.search(rf"\b({spoken})(?:e?s)?\b(\s+(?:wall|partition)\b)?", lowered)
    if found is None:
        return None
    return "wall" if found[2] else words[found[1]]  # "the kitchen wall"


def _delete(lowered: str, selected_id: str | None, selected_kind: str | None, building: Building, clarify):
    """'Delete this' (the selected wall or furniture), or 'remove the sofa' when there is exactly one."""
    if _lengths(lowered) or _PERCENT_RE.search(lowered):  # "remove 20 cm from this wall"
        return clarify("Only whole walls and pieces of furniture can be deleted.")
    named = _first_named(lowered, building)
    pointed = bool(re.search(r"\b(this|that|it|selected|selection)\b", lowered))
    selected = next((f for f in building.furniture if f.id == selected_id), None)

    if named in _OPENING_WORDS.values() or (named is None and selected_kind in ("window", "door")):
        return clarify("Walls and furniture can be deleted; windows and doors can only be resized for now.")
    if named == "wall":
        if selected_kind != "wall":
            return clarify("Click the wall you want to delete first.")
        return _delete_command(selected_id, "wall")
    if named is None:
        # "Delete the piano" isn't about whatever is selected; "delete", "delete this" and "delete the item" are.
        generic = re.search(r"\b(furniture|item|object|thing|piece)\b", lowered) or not re.search(
            r"\bthe\s+\w", lowered
        )
        if selected_kind not in ("wall", "furniture") or not (pointed or generic):
            return clarify("Click the wall or piece of furniture you want to delete first.")
        return _delete_command(selected_id, selected_kind)
    if selected is not None and (pointed or selected.category == named):
        return _delete_command(selected.id, "furniture")
    items = [f for f in building.furniture if f.category == named]
    if len(items) == 1:
        return _delete_command(items[0].id, "furniture")
    if items:
        return clarify(f"There are {len(items)} of those. Click the one to delete, then repeat the request.")
    return clarify("There is none of those in this plan. Click the piece of furniture you want to delete first.")


def _delete_command(target: str, kind: str) -> Interpretation:
    """The command that removes a wall or a piece of furniture."""
    operation = "delete_wall" if kind == "wall" else "delete_furniture"
    return _finish({"operation": operation, "targetId": target, "parameters": {}}, f"Delete {kind} {target}.")


def _ceiling_height(lowered: str, current: float) -> float | None:
    """The new ceiling height: "to 3 m" is one, "raise it 30 cm", "by 30 cm" and "30 cm lower" change the old one."""
    down = bool(re.search(r"\b(lower|reduce|decrease|drop)\b", lowered))
    changes = down or bool(re.search(r"\b(raise|lift|increase|higher|taller)\b", lowered))
    lengths = [v for v in _lengths(lowered) if v > 0]
    if not lengths:
        factor = _factor(lowered, down)
        return None if factor is None else current * factor
    value = lengths[0]
    to = re.search(r"\bto\b", lowered)
    # Nobody raises a ceiling by the height of a room: "raise the ceiling 3 m" is the height they want.
    if re.search(r"\bby\b", lowered) or (changes and not to and value < MIN_CEILING_HEIGHT):
        return current - value if down else current + value
    return value


def _resize(lowered: str, selected_id: str | None, selected_kind: str | None, building: Building, clarify):
    """Changes the width or the height of the selected window, or the width of all of them."""
    tall = bool(re.search(r"\b(tall|taller|height|high|higher|shorter|lower)\b", lowered))
    wide = bool(re.search(r"\b(wide|wider|width|across|narrower)\b", lowered))
    shrink = bool(re.search(r"\b(narrower|smaller|shrink|reduce|decrease|thinner|shorter|lower)\b", lowered))
    grows = bool(re.search(r"\b(wider|taller|higher|bigger|larger|increase|by)\b", lowered))
    factor = _factor(lowered, shrink)
    lengths = [v for v in _lengths(lowered) if v > 0]
    all_windows = bool(re.search(r"\b(all|every|each)\b.*\bwindows?\b|\bwindows\b", lowered))
    if all_windows and selected_kind != "window":
        if tall and not wide:
            return clarify("All windows together can only get wider or narrower. Click a window to change its height.")
        if factor is None:
            return clarify("By how much should all windows change? For example: 'Make all windows 20% wider.'")
        command = {"operation": "resize_windows", "parameters": {"factor": factor}}
        return _finish(command, f"Scale the width of every window by {factor:g}.")
    if selected_kind not in ("window", "wall"):
        return clarify("Click the window you want to change first, then repeat the request.")
    if tall and wide:
        return clarify("One change at a time, please: the width or the height.")
    params: dict[str, float] = {}
    window = _window_at(building, selected_id)
    size = None if window is None else window.height if tall else window.width
    if factor is not None and not tall:
        params["factor"] = factor
    elif factor is not None and size is not None:
        params["height"] = round(size * factor, 4)
    elif lengths and (tall or wide):
        to = re.search(r"\bto\b", lowered)
        if (shrink or grows) and not to:  # "30 cm wider"
            if size is None:
                return clarify("Click the window you want to change first, then repeat the request.")
            params["height" if tall else "width"] = round(size + (-lengths[0] if shrink else lengths[0]), 4)
        else:
            params["height" if tall else "width"] = lengths[0]
    if not params:
        return clarify("How should the window change? For example: '50% wider' or '1.5 m wide'.")
    command = {"operation": "resize_selected_window", "targetId": selected_id, "parameters": params}
    return _finish(command, f"Resize window {selected_id}: {params}.")


def _window_at(building: Building, selected_id: str) -> Opening | None:
    """The selected window, or the only one of the selected wall."""
    if found := building.find_opening(selected_id):
        return found[1]
    wall = building.find_wall(selected_id)
    windows = [o for o in wall.openings if o.type == "window"] if wall else []
    return windows[0] if len(windows) == 1 else None


def _factor(lowered: str, shrink: bool) -> float | None:
    """How many times as large: a percentage, a word like "double", or "N times"; else None."""
    if m := _PERCENT_RE.search(lowered):
        pct = _number(m[2]) / 100
        if m[1]:  # "to 80%"
            return round(pct, 4)
        return round(1 - pct if shrink else 1 + pct, 4)
    for word, factor in _FACTOR_WORDS.items():
        if re.search(rf"\b{word}\b", lowered):
            return factor
    if m := re.search(r"(\d+(?:[.,]\d+)?)\s*(?:x|times)\b", lowered):
        return _number(m[1])
    return None


def _finish(raw: dict, explanation: str) -> Interpretation:
    """Validate a raw command into an interpretation; an invalid one asks the user to clarify instead."""
    try:
        command = EditCommandAdapter.validate_python(raw)
    except ValidationError as exc:
        return Interpretation(
            command=None,
            source="rules",
            explanation="The request mapped to an invalid command.",
            clarification=exc.errors()[0]["msg"],
        )
    return Interpretation(command=command, source="rules", explanation=explanation)


# --- OpenAI interpreter -----------------------------------------------------------------------


class _LLMEdit(BaseModel):
    """Flat schema for OpenAI structured outputs (strict mode handles flat nullable fields best)."""

    operation: Literal[
        "resize_selected_window", "resize_windows", "set_ceiling_height", "move_selected_wall", "delete_wall",
        "delete_furniture", "none",
    ]  # fmt: skip
    target_id: str | None
    factor: float | None
    width: float | None
    height: float | None
    offset: float | None
    explanation: str
    clarification: str | None


SYSTEM_PROMPT = """You translate a user's request about an architectural floor plan into ONE edit command.
You never write code. You only choose from these operations (all lengths in meters):

- resize_selected_window: target_id = the selected window ID. Use `factor` for relative width changes
  ("50% wider" -> 1.5, "20% narrower" -> 0.8), or `width` for an absolute width. `height` sets the
  window height. Set unused fields to null.
- resize_windows: every window. `factor` only. target_id = null.
- set_ceiling_height: `height` = new absolute ceiling height (convert "raise by 30 cm" using the
  current ceilingHeight). target_id = null.
- move_selected_wall: target_id = the selected wall ID. `offset` = signed distance along the wall's
  left-hand normal. If the user says forward/back, use cameraForwardDotNormal from the context:
  forward means sign(cameraForwardDotNormal), back means the opposite. If that value is null or
  near 0 and a direction word is used, ask for clarification instead.
- delete_wall: target_id = the wall to remove ("delete this wall" -> the selected wall).
- delete_furniture: target_id = the furniture item to remove: the selected one for "this", or the only
  item in `furniture` matching the user's words (ask which one when several match).
- none: the request is ambiguous, unsupported, or refers to an object that is not selected. Put a
  short question or explanation for the user in `clarification`.

Rules: only use IDs that appear in the context. "This"/"the selected" refers to selectedId. Convert
cm/mm/feet/inches to meters. `explanation` is one short sentence describing the edit."""


async def interpret_with_openai(
    text: str,
    selected_id: str | None,
    building: Building,
    camera_forward: Point2 | None,
    settings: Settings,
    client: AsyncOpenAI | None = None,
) -> Interpretation:
    """Map a chat request to an edit with the OpenAI model, given the selection and the camera direction."""
    context = _context(building, selected_id)
    wall = building.find_wall(selected_id) if selected_id else None
    if wall and camera_forward:
        context["cameraForwardDotNormal"] = round(dot(left_normal(wall.start, wall.end), camera_forward), 3)
    else:
        context["cameraForwardDotNormal"] = None

    prompt = checked_prompt(f"Context:\n{json.dumps(context)}\n\nRequest: {text}")
    client = client or make_client(settings)
    completion = await client.chat.completions.parse(
        model=settings.openai_model,
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": prompt},
        ],
        response_format=_LLMEdit,
        **completion_options(settings),
    )
    message = completion.choices[0].message
    if message.refusal or message.parsed is None:
        return Interpretation(
            command=None, source="openai", explanation="The model declined the request.",
            clarification=message.refusal or "Please rephrase the request.",
        )  # fmt: skip
    return _from_llm(message.parsed)


def _from_llm(out: _LLMEdit) -> Interpretation:
    """Turn the LLM's structured answer into an interpretation, validating the command it describes."""
    if out.operation == "none":
        return Interpretation(
            command=None,
            source="openai",
            explanation=out.explanation,
            clarification=out.clarification or "Please rephrase the request.",
        )
    params: dict[str, float] = {}
    if out.operation == "resize_selected_window":
        params = {
            k: v for k, v in (("factor", out.factor), ("width", out.width), ("height", out.height)) if v is not None
        }
    elif out.operation == "resize_windows":
        params = {"factor": out.factor} if out.factor is not None else {}
    elif out.operation == "set_ceiling_height":
        params = {"height": out.height} if out.height is not None else {}
    elif out.operation == "move_selected_wall":
        params = {"offset": out.offset} if out.offset is not None else {}

    raw: dict = {"operation": out.operation, "parameters": params}
    if out.operation in ("resize_selected_window", "move_selected_wall", "delete_wall", "delete_furniture"):
        raw["targetId"] = out.target_id
    try:
        command = EditCommandAdapter.validate_python(raw)
    except ValidationError as exc:
        return Interpretation(
            command=None,
            source="openai",
            explanation=out.explanation,
            clarification=f"The model produced an invalid command: {exc.errors()[0]['msg']}",
        )
    return Interpretation(command=command, source="openai", explanation=out.explanation)


# --- Entry point ----------------------------------------------------------------------------------


async def interpret_edit(
    text: str,
    selected_id: str | None,
    building: Building,
    settings: Settings,
    camera_forward: Point2 | None = None,
) -> Interpretation:
    """Map a chat request to an edit: OpenAI when a key is set, the rules otherwise or when OpenAI fails."""
    if settings.openai_api_key:
        try:
            return await interpret_with_openai(text, selected_id, building, camera_forward, settings)
        except (LLMUnavailable, OpenAIError, ValidationError, ValueError) as exc:
            logger.warning("OpenAI interpretation failed, falling back to rules: %s", exc)
            result = interpret_with_rules(text, selected_id, building, camera_forward)
            reason = str(exc) if isinstance(exc, LLMUnavailable) else f"OpenAI unavailable ({type(exc).__name__})."
            result.notes.append(f"{reason} Used the rule-based interpreter.")
            return result
    return interpret_with_rules(text, selected_id, building, camera_forward)

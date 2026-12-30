from types import SimpleNamespace

import pytest
from openai import APIConnectionError

from app.services import interpreter
from app.services.interpreter import _LLMEdit, interpret_edit, interpret_with_openai, interpret_with_rules


def dumped(result):
    return result.command.model_dump(by_alias=True, exclude_none=True) if result.command else None


@pytest.mark.parametrize(
    ("text", "selected", "expected"),
    [
        (
            "Make the selected window 50% wider.",
            "window_1",
            {"operation": "resize_selected_window", "targetId": "window_1", "parameters": {"factor": 1.5}},
        ),
        (
            "Increase the ceiling height to 3 meters.",
            None,
            {"operation": "set_ceiling_height", "parameters": {"height": 3.0}},
        ),
        ("Raise the ceiling by 30 cm", None, {"operation": "set_ceiling_height", "parameters": {"height": 3.348}}),
        ("Make all windows 20% narrower", None, {"operation": "resize_windows", "parameters": {"factor": 0.8}}),
        (
            "make this window 1.8 m wide",
            "window_2",
            {"operation": "resize_selected_window", "targetId": "window_2", "parameters": {"width": 1.8}},
        ),
        (
            "Make it twice as wide",
            "window_3",
            {"operation": "resize_selected_window", "targetId": "window_3", "parameters": {"factor": 2.0}},
        ),
        (
            "move this wall 40 cm",
            "wall_7",
            {"operation": "move_selected_wall", "targetId": "wall_7", "parameters": {"offset": 0.4}},
        ),
    ],
)
def test_rules_map_common_phrasings(demo_building, text, selected, expected):
    result = interpret_with_rules(text, selected, demo_building)
    assert result.clarification is None
    assert dumped(result) == expected


def test_rules_use_camera_direction_for_back(demo_building):
    # wall_7 runs +x, so its left normal is +y; the camera looks along +y, so "back" is -y.
    result = interpret_with_rules("Move this partition back 30 cm", "wall_7", demo_building, camera_forward=(0, 1))
    assert result.command.parameters.offset == pytest.approx(-0.3)


@pytest.mark.parametrize(
    ("text", "selected", "camera"),
    [
        ("Move this partition back 30 cm", "wall_7", None),  # direction needs a reference frame
        ("Make this window wider", "window_1", None),  # no amount
        ("Make this 50% wider", "room_1", None),  # nothing resizable selected
        ("Paint the walls blue", None, None),  # unsupported
        ("Change it by 20%", "window_1", None),  # wider or narrower?
        ("Change the width by 20 cm", "window_1", None),
        ("Make it a third of a meter wide", "window_1", None),
        ("Make it 120 x 150 cm", "window_1", None),
        ("Make it half again as wide", "window_1", None),
        ("Make it twenty five percent wider", "window_1", None),
        ("Lower the window by 20 cm", "window_1", None),  # where it sits, not how high it is
        ("Lower the sill by 20 cm", "window_1", None),
        ("Make it 2 m narrower", "window_1", None),  # it is 1.5 m wide
        ("Add a window 2 m wide", "window_1", None),
        ("Make all windows 1.5 m wide", "window_1", None),
        ("Raise the ceiling 30 cm and make all windows 20% wider", None, None),
        ("Change the ceiling by 30 cm", None, None),
    ],
)
def test_rules_ask_for_clarification(demo_building, text, selected, camera):
    result = interpret_with_rules(text, selected, demo_building, camera)
    assert result.command is None
    assert result.clarification


class _FakeCompletions:
    def __init__(self, parsed=None, refusal=None, error=None):
        self.parsed, self.refusal, self.error, self.calls = parsed, refusal, error, []

    async def parse(self, **kwargs):
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        message = SimpleNamespace(parsed=self.parsed, refusal=self.refusal)
        return SimpleNamespace(choices=[SimpleNamespace(message=message)])


def _fake_client(completions):
    return SimpleNamespace(chat=SimpleNamespace(completions=completions))


def _llm(**fields):
    base = dict(target_id=None, factor=None, width=None, height=None, offset=None, explanation="ok", clarification=None)
    return _LLMEdit(**{**base, **fields})


async def test_openai_output_is_converted_to_typed_command(demo_building, settings):
    completions = _FakeCompletions(parsed=_llm(operation="resize_selected_window", target_id="window_1", factor=1.5))
    result = await interpret_with_openai(
        "50% wider", "window_1", demo_building, None, settings, client=_fake_client(completions)
    )
    assert result.source == "openai"
    assert dumped(result)["parameters"] == {"factor": 1.5}
    assert completions.calls[0]["response_format"] is _LLMEdit
    assert '"selectedKind": "window"' in completions.calls[0]["messages"][1]["content"]


async def test_openai_is_told_which_way_left_and_right_are(demo_building, settings):
    completions = _FakeCompletions(parsed=_llm(operation="move_selected_wall", target_id="wall_7", offset=0.3))
    # wall_7 runs along +x, so its left normal is +y. For someone who looks along -x, that is to the right.
    await interpret_with_openai(
        "30 cm to the right", "wall_7", demo_building, (-1, 0), settings, client=_fake_client(completions)
    )
    context = completions.calls[0]["messages"][1]["content"]
    assert '"cameraRightDotNormal": 1' in context and '"cameraForwardDotNormal": 0' in context.replace("-0", "0")


async def test_openai_invalid_command_becomes_clarification(demo_building, settings):
    completions = _FakeCompletions(parsed=_llm(operation="set_ceiling_height", height=None))
    result = await interpret_with_openai(
        "raise it", None, demo_building, None, settings, client=_fake_client(completions)
    )
    assert result.command is None and "invalid command" in result.clarification


async def test_openai_none_operation_passes_clarification(demo_building, settings):
    completions = _FakeCompletions(parsed=_llm(operation="none", clarification="Which window?"))
    result = await interpret_with_openai("wider", None, demo_building, None, settings, client=_fake_client(completions))
    assert result.command is None and result.clarification == "Which window?"


async def test_falls_back_to_rules_when_openai_fails(demo_building, settings, monkeypatch):
    async def boom(*args, **kwargs):
        raise APIConnectionError(request=SimpleNamespace(method="POST", url="https://api.openai.com"))

    monkeypatch.setattr(interpreter, "interpret_with_openai", boom)
    keyed = settings.model_copy(update={"openai_api_key": "sk-test"})
    result = await interpret_edit("Set the ceiling to 2.9 m", None, demo_building, keyed)
    assert result.source == "rules"
    assert result.command.parameters.height == pytest.approx(2.9)
    assert result.notes and "rule-based" in result.notes[0]


def test_rules_delete_the_selected_wall_or_the_only_named_furniture(demo_building):
    from app.schemas.building import FurnitureItem

    sofa = FurnitureItem(id="furniture_1", category="sofa", model="couch_medium_by_quaternius.glb",
                         position=(2.0, 2.0), facing=(0.0, 1.0), width=2.0, depth=0.9, height=0.85)  # fmt: skip
    building = demo_building.model_copy(update={"furniture": [sofa]})
    wall_id = building.walls[0].id
    by_selection = interpret_with_rules("Delete this", wall_id, building)
    assert by_selection.command.operation == "delete_wall" and by_selection.command.target_id == wall_id
    by_name = interpret_with_rules("remove the sofa", None, building)
    assert by_name.command.operation == "delete_furniture" and by_name.command.target_id == "furniture_1"
    assert interpret_with_rules("delete it", None, building).clarification
    assert "windows and doors" in interpret_with_rules("remove this", "window_1", building).clarification


@pytest.mark.parametrize(
    ("text", "selected", "operation", "parameters"),
    [
        ("Make the ceiling 3,5 m high", None, "set_ceiling_height", {"height": 3.5}),
        ("Set the ceiling to 9 ft 6 in", None, "set_ceiling_height", {"height": 2.8956}),
        ("Set the ceiling to 9'6\"", None, "set_ceiling_height", {"height": 2.8956}),
        ("Set the ceiling to 9′ 6″", None, "set_ceiling_height", {"height": 2.8956}),
        ("Raise the ceiling 30 cm", None, "set_ceiling_height", {"height": 3.348}),
        ("Make the ceiling 30 cm lower", None, "set_ceiling_height", {"height": 2.748}),
        ("Lower the ceiling to 2.5 m", None, "set_ceiling_height", {"height": 2.5}),
        ("Raise the ceiling 3.5 m", None, "set_ceiling_height", {"height": 3.5}),
        ("Make the ceiling 10% higher", None, "set_ceiling_height", {"height": 3.3528}),
        ("Make it 50% taller", "window_1", "resize_selected_window", {"height": 1.8288}),
        ("Make this window half as high", "window_1", "resize_selected_window", {"height": 0.6096}),
        ("Make it 30 cm wider", "window_1", "resize_selected_window", {"width": 1.8}),
        ("Make it 30 cm narrower", "window_1", "resize_selected_window", {"width": 1.2}),
        ("Increase the width to 2 m", "window_1", "resize_selected_window", {"width": 2.0}),
        ("Shrink it to 80%", "window_1", "resize_selected_window", {"factor": 0.8}),
        ("Make it 1,200 mm wide", "window_1", "resize_selected_window", {"width": 1.2}),
        ("Make it 80% as wide", "window_1", "resize_selected_window", {"factor": 0.8}),
        ("Make it 80% of its width", "window_1", "resize_selected_window", {"factor": 0.8}),
        ("Reduce it by 20% of its width", "window_1", "resize_selected_window", {"factor": 0.8}),
        ("Make it 20 percent less wide", "window_1", "resize_selected_window", {"factor": 0.8}),
        ("Narrow it by 10%", "window_1", "resize_selected_window", {"factor": 0.9}),
        ("Scale it down 20%", "window_1", "resize_selected_window", {"factor": 0.8}),
        ("Make it 2 times narrower", "window_1", "resize_selected_window", {"factor": 0.5}),
        ("Make it 2 and a half times as wide", "window_1", "resize_selected_window", {"factor": 2.5}),
        ("Cut the width in half", "window_1", "resize_selected_window", {"factor": 0.5}),
        ("Increase the width by half", "window_1", "resize_selected_window", {"factor": 1.5}),
        ("Widen it by 30 cm", "window_1", "resize_selected_window", {"width": 1.8}),
        ("Narrow it to 1 m", "window_1", "resize_selected_window", {"width": 1.0}),
        ("Add a foot to the width", "window_1", "resize_selected_window", {"width": 1.8048}),
        ("I want to make it 30 cm wider", "window_1", "resize_selected_window", {"width": 1.8}),
        ("Change the width from 1 m to 2 m", "window_1", "resize_selected_window", {"width": 2.0}),
        ("Set the width to 4 1/2 ft", "window_1", "resize_selected_window", {"width": 1.3716}),
        ("Set the width to 4½ ft", "window_1", "resize_selected_window", {"width": 1.3716}),
        ("Set the width to 4' 6 1/2\"", "window_1", "resize_selected_window", {"width": 1.3843}),
        ("Make it a meter and a half wide", "window_1", "resize_selected_window", {"width": 1.5}),
        ("Make all windows 10% wider", "window_1", "resize_windows", {"factor": 1.1}),
        ("Make the ceiling half a meter higher", None, "set_ceiling_height", {"height": 3.548}),
        ("Make the ceiling 80% as high", None, "set_ceiling_height", {"height": 2.4384}),
        ("Raise the ceiling from 2.5 m to 3 m", None, "set_ceiling_height", {"height": 3.0}),
        ("I want to raise the ceiling two feet", None, "set_ceiling_height", {"height": 3.6576}),
    ],
)
def test_rules_understand_lengths_and_what_they_are_about(demo_building, text, selected, operation, parameters):
    result = interpret_with_rules(text, selected, demo_building, camera_forward=(0, 1))
    assert result.command, result.clarification
    assert result.command.operation == operation
    assert result.command.parameters.model_dump(by_alias=True, exclude_none=True) == pytest.approx(parameters)


@pytest.mark.parametrize(
    ("text", "forward", "offset"),
    [
        # wall_7 runs along +x and moves along y.
        ("Move this wall 30 cm to the right", (1, 0), -0.3),  # looking along +x, the right is -y
        ("Move this wall 30 cm to the left", (1, 0), 0.3),
        ("Move this wall 30 cm to the left", (-1, 0), -0.3),
        ("Move this wall 30 cm to the left", (0, 1), None),  # facing it: it can't move sideways
        ("Move the left wall back 30 cm", (0, 1), -0.3),
        ("Move this wall forwards by one foot", (0, 1), 0.3048),
        ("Push this wall 10 in", (0, -1), -0.254),  # away from them
        ("Pull this wall 10 in", (0, -1), 0.254),
        ("Move it a bit further back, 30 cm", (0, 1), -0.3),
        ("Move this wall 30 cm", (0, 1), 0.3),  # no direction: along its normal, as the panel's slider does
        # A direction we can't follow isn't a reason to pick one.
        ("Move this wall 30 cm away from the window", (0, 1), None),
        ("Move this wall 30 cm toward the kitchen", (0, 1), None),
        ("Move this wall 30 cm inward", (0, 1), None),
        ("Move this wall up 30 cm", (0, 1), None),
    ],
)
def test_rules_move_walls_left_and_right_as_seen(demo_building, text, forward, offset):
    result = interpret_with_rules(text, "wall_7", demo_building, camera_forward=forward)
    if offset is None:
        assert result.command is None and "left" in result.clarification
    else:
        assert result.command.parameters.offset == pytest.approx(offset)


@pytest.mark.parametrize(
    ("text", "selected", "target"),
    [
        ("Delete the sofa", "wall_7", "furniture_1"),  # not the wall that happens to be selected
        ("Delete the couch", "wall_7", "furniture_1"),
        ("Delete the wall", "furniture_1", None),
        ("Delete the wall behind the sofa", "wall_7", "wall_7"),
        ("Delete the kitchen wall", "wall_7", "wall_7"),
        ("Delete the window", "wall_7", None),
        ("Remove the piano", "wall_7", None),
        ("Remove the bed", "wall_7", None),
        ("Remove the chair", "furniture_1", None),  # two chairs: which one?
        ("Remove the chair", "furniture_2", "furniture_2"),
        ("Remove 20 cm from this wall", "wall_7", None),
        ("Remove it", "furniture_1", "furniture_1"),
        ("Delete", "wall_7", "wall_7"),
        ("Remove the selected item", "furniture_3", "furniture_3"),
        ("Delete this armchair", "furniture_2", "furniture_2"),  # whatever they call what they clicked
    ],
)
def test_rules_delete_only_what_is_named(demo_building, text, selected, target):
    from app.schemas.building import FurnitureItem

    furniture = [
        FurnitureItem(
            id=f"furniture_{i}",
            category=category,
            model="chair.glb",
            position=(2.0, 2.0 + i),
            facing=(0.0, 1.0),
            width=0.5,
            depth=0.5,
            height=0.85,
        )  # fmt: skip
        for i, category in enumerate(("sofa", "chair", "chair"), start=1)
    ]
    result = interpret_with_rules(text, selected, demo_building.model_copy(update={"furniture": furniture}))
    assert (result.command.target_id if result.command else None) == target
    assert result.command or result.clarification

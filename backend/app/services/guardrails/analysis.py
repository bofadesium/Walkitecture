"""Finds every judgement call the 3D scene needs."""

from dataclasses import dataclass

from app.schemas.building import Building
from app.schemas.checks import CheckFinding
from app.services.guardrails.boxes import wall_boxes
from app.services.guardrails.builder import _Builder
from app.services.guardrails.furniture_findings import (
    _furniture_findings,
    _incompatible_findings,
    _misplaced_findings,
    _outside_findings,
    _room_contents,
    _with_defaults,
)
from app.services.guardrails.paths import _paths, make_walkable
from app.services.guardrails.space_findings import _narrow_findings, _space_findings, _window_findings
from app.services.guardrails.spaces import _regions, _space_graph
from app.services.guardrails.wall_findings import _bathroom_findings, _gap_findings, _missing_wall_findings

MAX_FINDINGS = 60


@dataclass
class Analysis:
    """Result of `analyze`: the findings to review and notes about checks that were skipped."""

    findings: list[CheckFinding]
    notes: list[str]


def analyze(building: Building) -> Analysis:
    """Every judgement call the scene needs, each with precomputed options and a default."""
    b = _Builder(building)
    notes: list[str] = []
    _gap_findings(b)
    _missing_wall_findings(b)
    _bathroom_findings(b)
    rooms = _room_contents(
        building, _with_defaults(building, b.findings, ("facade_gap", "missing_wall", "bathroom_open"))
    )
    if rooms is not None:
        _incompatible_findings(b, rooms)
        flagged = {i for f in b.findings if f.kind == "incompatible_furniture" for i in f.target_ids}
        _misplaced_findings(b, rooms, flagged)
    regions = _regions(building, [box for _, box in wall_boxes(building.walls)])
    if regions is None:
        if building.walls:
            notes.append("The drawing is too large for the room checks (enclosed spaces, interior windows).")
    else:
        spaces = _space_graph(building, regions)
        _space_findings(b, spaces)
        _window_findings(b, spaces)
        _, narrow, floor = _paths(building)
        if floor is not None:
            _narrow_findings(b, narrow, floor)
    _outside_findings(b)
    _, fixes = make_walkable(building)
    _furniture_findings(b, sorted(fixes, key=lambda f: (f.action != "removed", -f.shift)))
    if len(b.findings) > MAX_FINDINGS:
        notes.append(f"{len(b.findings) - MAX_FINDINGS} more findings used their defaults (too many to review).")
    return Analysis(findings=b.findings, notes=notes)

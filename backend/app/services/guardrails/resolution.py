"""Applies the decisions, then enforces the hard rules."""

from dataclasses import dataclass

from app.schemas.building import Building
from app.schemas.checks import CheckChange, CheckFinding
from app.schemas.edits import AnyCommand, AnyCommandAdapter
from app.services.edits import EditRejected, apply_edit
from app.services.guardrails.furniture import FurnitureFix, find_conflicts
from app.services.guardrails.paths import _paths, make_walkable


@dataclass
class Resolution:
    """Result of `resolve`: the corrected building, the findings, what changed, and edits that were skipped."""

    building: Building
    findings: list[CheckFinding]
    changes: list[CheckChange]
    notes: list[str]


def resolve(
    building: Building,
    findings: list[CheckFinding],
    patches: list[AnyCommand],
    decisions: dict[str, tuple[str, str]],
) -> Resolution:
    """Apply review patches, then each finding's chosen option (the AI's, else the default), then
    enforce the furniture rule. Edits that no longer apply (e.g. their wall was merged away) are skipped."""
    changes: list[CheckChange] = []
    notes: list[str] = []

    def apply(command: AnyCommand, source: str, label: str) -> None:
        """Apply one edit to the running building and log it; a rejected edit becomes a note instead."""
        nonlocal building
        try:
            result = apply_edit(building, command)
        except EditRejected as exc:
            if any(problem.code != "no_change" for problem in exc.problems):  # "already a door": done twice
                notes.append(f"{label} skipped: {exc}")
            return
        building = result.building
        changes.append(CheckChange(target_ids=result.affected_ids, summary=result.summary, source=source))

    for command in patches:
        apply(command, "ai", "AI fix")
    remove: set[str] = set()
    decided: list[CheckFinding] = []
    for finding in findings:
        choice, reason = decisions.get(finding.id, (None, None))
        option = next((o for o in finding.options if o.id == choice), None)
        by = "ai" if option is not None else "default"
        option = option or next(o for o in finding.options if o.id == finding.default)
        decided.append(finding.model_copy(update={"decision": option.id, "decided_by": by, "reason": reason}))
        remove.update(option.remove_furniture)
        for raw in option.commands:
            apply(
                AnyCommandAdapter.validate_python(raw),
                "ai" if by == "ai" else "guardrails",
                f"{finding.id} {option.id}",
            )
    building, fixes = make_walkable(building, remove)
    for fix in fixes:
        changes.append(
            CheckChange(target_ids=[fix.item_id], summary=fix.summary, source="ai" if fix.decided else "guardrails")
        )
    return Resolution(building=building, findings=decided, changes=changes, notes=notes)


def enforce(building: Building) -> tuple[Building, list[FurnitureFix]]:
    """The hard rules only (after manual edits): returns the building unchanged when nothing conflicts and
    every room's doors are connected by a clear path."""
    if not find_conflicts(building) and not _paths(building)[0]:
        return building, []
    return make_walkable(building)

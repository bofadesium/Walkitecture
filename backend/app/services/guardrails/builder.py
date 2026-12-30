"""Collects findings: problems that need a decision, each with fixes that are known to work."""

from dataclasses import dataclass, field

from app.schemas.building import Building, FurnitureItem, Wall
from app.schemas.checks import CheckFinding, CheckOption
from app.schemas.edits import AnyCommandAdapter
from app.services.edits import EditRejected, apply_edit
from app.services.furniture_catalog import kind_of


@dataclass
class _Builder:
    """Collects findings for one building, keeping only options whose edits apply and that leave a real choice."""

    building: Building
    findings: list[CheckFinding] = field(default_factory=list)
    new_walls: int = 0

    def valid(self, commands: list[dict]) -> bool:
        """Do the option's commands apply, in order (a door may go into a wall the option adds)?"""
        building = self.building
        try:
            for command in commands:
                building = apply_edit(building, AnyCommandAdapter.validate_python(command)).building
        except EditRejected:
            return False
        return True

    def wall_id(self) -> str:
        """A fresh id for a wall an option may add (unique across all findings)."""
        taken = {w.id for w in self.building.walls}
        while True:
            self.new_walls += 1
            if (candidate := f"wall_{len(self.building.walls) + self.new_walls}") not in taken:
                return candidate

    def add(self, kind, target_ids, detail, options: list[CheckOption], default: str) -> None:
        """Record a finding with its valid options.

        The finding is dropped when fewer than two options apply, or when the default is not among them.
        """
        options = [o for o in options if self.valid(o.commands)]
        if not any(o.id == default for o in options) or len(options) < 2:
            return  # nothing to decide
        self.findings.append(
            CheckFinding(id=f"F{len(self.findings) + 1}", kind=kind, target_ids=target_ids, detail=detail,
                         options=options, default=default)
        )  # fmt: skip


def _door_option(wall: Wall, offset: float, width: float, description: str) -> CheckOption:
    """An option that adds a door `width` m wide at `offset` along `wall`."""
    command = {"operation": "add_opening", "targetId": wall.id,
               "parameters": {"type": "door", "offset": round(offset, 3), "width": width}}  # fmt: skip
    return CheckOption(id=f"door:{wall.id}@{offset:.2f}", description=description, commands=[command])


CATEGORY_WORDS = {"sink": "kitchen sink", "kitchen": "kitchen unit"}


def _what(items: list[FurnitureItem]) -> str:
    """Readable list of up to four furniture items ("bed f3, sofa f7 (+2)")."""
    return ", ".join(f"{CATEGORY_WORDS.get(kind_of(i), kind_of(i))} {i.id}" for i in items[:4]) + (
        f" (+{len(items) - 4})" if len(items) > 4 else ""
    )

"""The training loop, with a stand-in for Ultralytics: which rounds it trains, resumes, scores and keeps.

Run: pip install pytest && pytest detector/tests/test_train_loop.py
"""

import csv
import os
import subprocess
import sys
import time
import types
from collections.abc import Callable
from pathlib import Path
from typing import Any, ClassVar

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import train_loop


class Fake:
    """Ultralytics' YOLO, as far as the loop uses it. A weights file holds two numbers: the epoch that its training
    got to (-1 once the training ended, as Ultralytics marks it), and the validation mAP50-95 of its model. The
    trainings to come take their scores from `scores`; the last one leaves a STOP behind. It is only loaded in a
    step of its own, which `steps` notes."""

    scores: ClassVar[list[float]] = []
    trained: ClassVar[list[tuple[Path, dict]]] = []
    steps: ClassVar[list[str]] = []
    in_step: ClassVar[bool] = False

    def __init__(self, weights: Path) -> None:
        assert Fake.in_step, "the loop loaded a model itself, outside a step of its own"
        self.weights = Path(weights)
        epoch, _ = self.weights.read_text().split()
        self.ckpt = {"epoch": int(epoch)}

    def train(self, **kw) -> None:
        Fake.trained.append((self.weights, kw))
        run = self.weights.parents[1] if kw.get("resume") else Path(kw["project"]) / kw["name"]
        (run / "weights").mkdir(parents=True, exist_ok=True)
        score = Fake.scores.pop(0)
        for name in ("best.pt", "last.pt"):
            (run / "weights" / name).write_text(f"-1 {score}")
        if not Fake.scores:
            train_loop.STOP.touch()

    def val(self, split: str, **kw) -> types.SimpleNamespace:
        score = float(self.weights.read_text().split()[1])
        score = score if split == "val" else score - 0.1
        return types.SimpleNamespace(box=types.SimpleNamespace(map=score, map50=score + 0.05))

    def export(self, format: str, **kw) -> None:
        self.weights.with_suffix(f".{format}").write_text("exported")


def in_a_step(step: Callable[..., Any], *args: Any) -> Any:
    """`train_loop.apart` without the new process, so that the steps use the stand-in. It notes each step."""
    Fake.steps.append(step.__name__)
    Fake.in_step = True
    try:
        return step(*args)
    finally:
        Fake.in_step = False


@pytest.fixture
def runs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """detector/runs/furniture in a temporary folder, with a champion that scores 0.5 on the validation split."""
    runs = tmp_path / "runs"
    for name, value in (("RUNS", runs), ("CHAMPION", runs / "champion"), ("STOP", runs / "STOP"),
                        ("LOG", runs / "loop.csv"), ("yolo", Fake), ("apart", in_a_step)):  # fmt: skip
        monkeypatch.setattr(train_loop, name, value)
    monkeypatch.setattr(train_loop.platform, "machine", lambda: "x86_64")
    Fake.scores, Fake.trained, Fake.steps = [], [], []
    (runs / "champion").mkdir(parents=True)
    (runs / "champion" / "best.pt").write_text("-1 0.5")
    return runs


def weights(runs: Path, run: str, last: str, best: str | None = None) -> None:
    """A round's weights, as Ultralytics leaves them: last.pt of the last epoch, best.pt of the best one."""
    (runs / run / "weights").mkdir(parents=True)
    (runs / run / "weights" / "last.pt").write_text(last)
    (runs / run / "weights" / "best.pt").write_text(best or last)


def logged(runs: Path) -> list[tuple[int, float, bool]]:
    """loop.csv's rows: round, validation mAP50-95 and whether the round was kept."""
    with (runs / "loop.csv").open() as f:
        return [(int(r["round"]), float(r["val_map50_95"]), r["kept"] == "True") for r in csv.DictReader(f)]


def test_resume_finishes_the_round_that_was_cut_short_and_goes_on_after_the_last_one(runs: Path) -> None:
    weights(runs, "loop001", last="14 0.40", best="12 0.45")  # stopped after epoch 15 of 20
    for older in ("loop002", "loop003"):  # rounds of an earlier run of the loop: their weights were deleted
        (runs / older / "weights").mkdir(parents=True)
        (runs / older / "results.csv").write_text(older)
    Fake.scores = [0.55, 0.52]

    train_loop.main(["data.yaml", "--resume", "--epochs", "20"])

    (resumed, how), (new, settings) = Fake.trained
    assert resumed == runs / "loop001" / "weights" / "last.pt"
    assert how == {"resume": True}
    assert new == runs / "champion" / "best.pt"
    assert settings["name"] == "loop004"
    assert settings["epochs"] == 20
    assert logged(runs) == [(0, 0.5, True), (1, 0.55, True), (4, 0.52, False)]
    assert (runs / "champion" / "best.pt").read_text() == "-1 0.55"
    assert (runs / "champion" / "best.onnx").exists()
    assert sorted(p.name for p in (runs / "loop001" / "weights").iterdir()) == ["best.pt"]
    assert list((runs / "loop004" / "weights").iterdir()) == []
    assert [(runs / older / "results.csv").read_text() for older in ("loop002", "loop003")] == ["loop002", "loop003"]


def test_a_round_whose_training_ended_is_only_scored(runs: Path) -> None:
    """The loop was killed while it scored a round, or it waited with --wait-pid for the resumed training."""
    weights(runs, "loop001", last="-1 0.40")
    Fake.scores = [0.6]

    train_loop.main(["data.yaml", "--resume"])

    [(new, settings)] = Fake.trained
    assert new == runs / "champion" / "best.pt"
    assert settings["name"] == "loop002"
    assert logged(runs) == [(0, 0.5, True), (1, 0.4, False), (2, 0.6, True)]
    assert list((runs / "loop001" / "weights").iterdir()) == []
    assert (runs / "champion" / "best.pt").read_text() == "-1 0.6"


def test_a_new_run_of_the_loop_writes_over_no_round(runs: Path) -> None:
    """Without --resume, a round that was cut short stays as it is, to be resumed later."""
    weights(runs, "loop001", last="14 0.40")
    Fake.scores = [0.3]

    train_loop.main(["data.yaml"])

    [(_, settings)] = Fake.trained
    assert settings["name"] == "loop002"
    assert "resume" not in settings
    assert logged(runs) == [(0, 0.5, True), (2, 0.3, False)]
    assert (runs / "loop001" / "weights" / "last.pt").read_text() == "14 0.40"


def test_resume_without_a_round_to_finish_starts_a_new_one(runs: Path) -> None:
    Fake.scores = [0.7]

    train_loop.main(["data.yaml", "--resume"])

    [(_, settings)] = Fake.trained
    assert settings["name"] == "loop001"
    assert logged(runs) == [(0, 0.5, True), (1, 0.7, True)]


def test_stop_ends_the_loop_after_the_resumed_round(runs: Path) -> None:
    weights(runs, "loop003", last="14 0.40", best="12 0.45")
    (runs / "STOP").touch()
    Fake.scores = [0.55, 0.9]

    train_loop.main(["data.yaml", "--resume"])

    assert [w for w, _ in Fake.trained] == [runs / "loop003" / "weights" / "last.pt"]
    assert logged(runs) == [(0, 0.5, True), (3, 0.55, True)]


def test_every_training_score_and_export_is_a_step_of_its_own(runs: Path) -> None:
    """The loop itself loads no model, so that none of the memory that a step used stays with it."""
    weights(runs, "loop001", last="14 0.40", best="12 0.45")
    Fake.scores = [0.55, 0.52]

    train_loop.main(["data.yaml", "--resume"])

    assert Fake.steps == ["score", "score", "finish", "score", "score", "crown", "train", "score", "score"]


def test_a_step_runs_in_a_new_process_and_hands_back_its_result_or_its_error() -> None:
    assert train_loop.apart(os.getpid) != os.getpid()
    assert train_loop.apart(train_loop.number, Path("loop007")) == 7
    with pytest.raises(ValueError, match="seven"):
        train_loop.apart(int, "seven")


def test_a_step_starts_processes_of_its_own_as_a_program_does(tmp_path: Path) -> None:
    """PyTorch's data loaders start as they did when the loop trained in its own process: fork on Linux."""
    loop = tmp_path / "loop.py"
    loop.write_text(
        "import multiprocessing, sys\n"
        f"sys.path.insert(0, {str(HERE.parent)!r})\n"
        "import train_loop\n\n"
        "def step():\n"
        "    return multiprocessing.get_start_method()\n\n"
        "if __name__ == '__main__':\n"
        "    print(train_loop.apart(step), multiprocessing.get_start_method())\n"
    )
    ran = subprocess.run([sys.executable, str(loop)], capture_output=True, text=True, check=True)
    in_step, in_loop = ran.stdout.split()
    assert in_step == in_loop


def alive(pid: int) -> bool:
    """Whether a process runs: it is there, and it isn't a zombie that nobody has reaped yet."""
    try:
        return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0] != "Z"
    except FileNotFoundError:
        return False


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="the kernel ends a step with its loop on Linux")
def test_a_step_ends_with_the_loop(tmp_path: Path) -> None:
    """Killing the loop, as one stops it at once, also ends the training that it runs."""
    loop = tmp_path / "loop.py"
    loop.write_text(
        "import os, sys, time\n"
        f"sys.path.insert(0, {str(HERE.parent)!r})\n"
        "import train_loop\n\n"
        "def step():\n"
        "    print(os.getpid(), flush=True)\n"
        "    time.sleep(60)\n\n"
        "if __name__ == '__main__':\n"
        "    train_loop.apart(step)\n"
    )
    # Its stderr gets the warning of multiprocessing's resource tracker, which cleans up after the killed loop.
    command = [sys.executable, str(loop)]
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as running:
        first = running.stdout.readline()
        assert first, running.stderr.read()
        step = int(first)
        assert alive(step)
        running.kill()
    deadline = time.monotonic() + 10
    while alive(step) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert not alive(step)


def test_round_numbers() -> None:
    assert [train_loop.number(Path(name)) for name in ("loop001", "loop012", "loop1000", "val_tmp", "champion")] == [
        1, 12, 1000, None, None,
    ]  # fmt: skip
